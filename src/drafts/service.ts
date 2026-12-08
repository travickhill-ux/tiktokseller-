import type { TikTokShopClient } from "../tiktok/client.js";
import type { Product, Sku } from "../tiktok/types.js";
import type {
  Draft,
  DraftChanges,
  DraftOriginal,
  DraftStore,
  InventoryChange,
  PriceChange,
  StepResult,
  SubmitStep,
} from "./store.js";

export interface EditRequest {
  productId: string;
  title?: string;
  description?: string;
  images?: string[];
  prices?: { skuId: string; amount: string }[];
  inventory?: { skuId: string; quantity: number; warehouseId?: string }[];
}

export interface FieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

export interface SubmitOutcome {
  draft: Draft;
  /**
   * Fields that changed on TikTok Shop since the draft was made. Unless the
   * caller overrides them, nothing is sent when this is not empty.
   */
  conflicts: FieldDiff[];
}

const PRICE_PATTERN = /^\d+(\.\d{1,2})?$/;

function imageRefs(product: Product): string[] {
  return (product.main_images ?? []).map((image) => image.uri);
}

function findSku(product: Product, skuId: string): Sku {
  const sku = product.skus?.find((candidate) => candidate.id === skuId || candidate.seller_sku === skuId);
  if (!sku) {
    const known = (product.skus ?? []).map((candidate) => candidate.seller_sku ?? candidate.id).join(", ");
    throw new Error(`Product ${product.id} has no SKU ${skuId}. Its SKUs are: ${known || "none"}`);
  }
  return sku;
}

function currentPrice(sku: Sku): PriceChange {
  return {
    skuId: sku.id,
    amount: sku.price?.sale_price ?? sku.price?.tax_exclusive_price ?? "",
    currency: sku.price?.currency ?? "",
  };
}

function currentQuantity(sku: Sku, warehouseId: string): number {
  return sku.inventory?.find((entry) => entry.warehouse_id === warehouseId)?.quantity ?? 0;
}

/** Replaces entries with the same key, keeps the others, so later edits win. */
function mergeByKey<T>(existing: T[] | undefined, incoming: T[], key: (item: T) => string): T[] {
  const merged = new Map((existing ?? []).map((item) => [key(item), item]));
  for (const item of incoming) merged.set(key(item), item);
  return [...merged.values()];
}

const priceKey = (change: PriceChange) => change.skuId;
const inventoryKey = (change: InventoryChange) => `${change.skuId}@${change.warehouseId}`;

/** Creates, previews and submits drafts. Nothing reaches TikTok Shop except through submit(). */
export class DraftService {
  constructor(
    private readonly store: DraftStore,
    private readonly client: TikTokShopClient,
  ) {}

  /**
   * Records an edit as a draft. Edits to a product that already has a pending
   * draft are merged into it, newest value winning.
   */
  async draftEdit(request: EditRequest): Promise<Draft> {
    const product = await this.client.getProduct(request.productId);
    const { changes, original } = this.buildChanges(product, request);
    if (Object.keys(changes).length === 0) {
      throw new Error("Nothing to change: give at least one of title, description, images, prices or inventory.");
    }

    const existing = await this.store.findPendingForProduct(product.id);
    if (!existing) {
      return this.store.create({ productId: product.id, productTitle: product.title, changes, original });
    }

    return this.store.update(existing.id, (draft) => {
      draft.productTitle = product.title;
      if (changes.title !== undefined) draft.changes.title = changes.title;
      if (changes.description !== undefined) draft.changes.description = changes.description;
      if (changes.images !== undefined) draft.changes.images = changes.images;
      if (changes.prices) draft.changes.prices = mergeByKey(draft.changes.prices, changes.prices, priceKey);
      if (changes.inventory) {
        draft.changes.inventory = mergeByKey(draft.changes.inventory, changes.inventory, inventoryKey);
      }
      // Keep the first snapshot of a field, so the diff and conflict check compare
      // against what the product held before any of this draft's edits.
      draft.original.title ??= original.title;
      draft.original.description ??= original.description;
      draft.original.images ??= original.images;
      if (original.prices) {
        draft.original.prices = mergeByKey(original.prices, draft.original.prices ?? [], priceKey);
      }
      if (original.inventory) {
        draft.original.inventory = mergeByKey(original.inventory, draft.original.inventory ?? [], inventoryKey);
      }
    });
  }

  diff(draft: Draft): FieldDiff[] {
    const diffs: FieldDiff[] = [];
    const { changes, original } = draft;
    if (changes.title !== undefined) diffs.push({ field: "title", before: original.title, after: changes.title });
    if (changes.description !== undefined) {
      diffs.push({ field: "description", before: original.description, after: changes.description });
    }
    if (changes.images !== undefined) diffs.push({ field: "images", before: original.images, after: changes.images });
    for (const price of changes.prices ?? []) {
      const before = original.prices?.find((entry) => entry.skuId === price.skuId);
      diffs.push({
        field: `price[${price.skuId}]`,
        before: before ? `${before.amount} ${before.currency}` : undefined,
        after: `${price.amount} ${price.currency}`,
      });
    }
    for (const stock of changes.inventory ?? []) {
      const before = original.inventory?.find((entry) => inventoryKey(entry) === inventoryKey(stock));
      diffs.push({
        field: `inventory[${stock.skuId} @ warehouse ${stock.warehouseId}]`,
        before: before?.quantity,
        after: stock.quantity,
      });
    }
    return diffs;
  }

  async discard(draftId: string): Promise<Draft> {
    return this.store.update(draftId, (draft) => {
      if (draft.status !== "pending") throw new Error(`Draft ${draftId} is ${draft.status}; only pending drafts can be discarded.`);
      draft.status = "discarded";
    });
  }

  /**
   * Sends a pending draft to TikTok Shop: details (title, description, images)
   * first, then prices, then inventory. Each step is recorded. When a step
   * fails, later steps are not sent and the draft is marked so it can be checked.
   */
  async submit(draftId: string, options: { overrideConflicts?: boolean } = {}): Promise<SubmitOutcome> {
    const draft = await this.store.get(draftId);
    if (!draft) throw new Error(`No draft with id ${draftId}`);
    if (draft.status !== "pending") throw new Error(`Draft ${draftId} is ${draft.status}; only pending drafts can be submitted.`);

    const live = await this.client.getProduct(draft.productId);
    const conflicts = this.findConflicts(draft, live);
    if (conflicts.length > 0 && !options.overrideConflicts) return { draft, conflicts };

    const results: StepResult[] = [];
    const run = async (step: SubmitStep, action: () => Promise<unknown>): Promise<boolean> => {
      try {
        await action();
        results.push({ step, ok: true, at: new Date().toISOString() });
        return true;
      } catch (error) {
        results.push({ step, ok: false, error: (error as Error).message, at: new Date().toISOString() });
        return false;
      }
    };

    const { changes } = draft;
    let ok = true;
    if (changes.title !== undefined || changes.description !== undefined || changes.images !== undefined) {
      ok = await run("details", async () => {
        const mainImages = changes.images ? await this.resolveImages(changes.images) : undefined;
        await this.client.partialEditProduct(draft.productId, {
          title: changes.title,
          description: changes.description,
          main_images: mainImages?.map((uri) => ({ uri })),
        });
      });
    }
    if (ok && changes.prices?.length) {
      ok = await run("prices", () =>
        this.client.updatePrices(
          draft.productId,
          changes.prices!.map((price) => ({ id: price.skuId, price: { amount: price.amount, currency: price.currency } })),
        ),
      );
    }
    if (ok && changes.inventory?.length) {
      ok = await run("inventory", () => {
        const bySku = new Map<string, { warehouse_id: string; quantity: number }[]>();
        for (const stock of changes.inventory!) {
          const entries = bySku.get(stock.skuId) ?? [];
          entries.push({ warehouse_id: stock.warehouseId, quantity: stock.quantity });
          bySku.set(stock.skuId, entries);
        }
        return this.client.updateInventory(
          draft.productId,
          [...bySku].map(([id, inventory]) => ({ id, inventory })),
        );
      });
    }

    const anySucceeded = results.some((result) => result.ok);
    const updated = await this.store.update(draft.id, (stored) => {
      stored.results = results;
      stored.submittedAt = new Date().toISOString();
      stored.status = ok ? "submitted" : anySucceeded ? "partially_submitted" : "failed";
    });
    return { draft: updated, conflicts };
  }

  private buildChanges(product: Product, request: EditRequest): { changes: DraftChanges; original: DraftOriginal } {
    const changes: DraftChanges = {};
    const original: DraftOriginal = {};

    if (request.title !== undefined) {
      const title = request.title.trim();
      if (!title) throw new Error("The title cannot be empty.");
      changes.title = title;
      original.title = product.title;
    }
    if (request.description !== undefined) {
      if (!request.description.trim()) throw new Error("The description cannot be empty.");
      changes.description = request.description;
      original.description = product.description ?? "";
    }
    if (request.images !== undefined) {
      if (request.images.length === 0) throw new Error("A product needs at least one image.");
      changes.images = request.images;
      original.images = imageRefs(product);
    }
    if (request.prices?.length) {
      changes.prices = [];
      original.prices = [];
      for (const price of request.prices) {
        if (!PRICE_PATTERN.test(price.amount) || Number(price.amount) <= 0) {
          throw new Error(`Price ${price.amount} is not valid: use a positive number with at most two decimals, like 19.99.`);
        }
        const sku = findSku(product, price.skuId);
        const before = currentPrice(sku);
        if (!before.currency) throw new Error(`SKU ${price.skuId} has no current price, so its currency is unknown.`);
        changes.prices.push({ skuId: sku.id, amount: price.amount, currency: before.currency });
        original.prices.push(before);
      }
    }
    if (request.inventory?.length) {
      changes.inventory = [];
      original.inventory = [];
      for (const stock of request.inventory) {
        if (!Number.isInteger(stock.quantity) || stock.quantity < 0) {
          throw new Error(`Quantity ${stock.quantity} is not valid: use a whole number of 0 or more.`);
        }
        const sku = findSku(product, stock.skuId);
        const warehouses = (sku.inventory ?? []).map((entry) => entry.warehouse_id);
        let warehouseId = stock.warehouseId;
        if (!warehouseId) {
          if (warehouses.length !== 1) {
            throw new Error(
              `SKU ${stock.skuId} is stocked in ${warehouses.length} warehouses (${warehouses.join(", ") || "none"}); say which one with warehouse_id.`,
            );
          }
          warehouseId = warehouses[0];
        }
        changes.inventory.push({ skuId: sku.id, warehouseId, quantity: stock.quantity });
        original.inventory.push({ skuId: sku.id, warehouseId, quantity: currentQuantity(sku, warehouseId) });
      }
    }
    return { changes, original };
  }

  private findConflicts(draft: Draft, live: Product): FieldDiff[] {
    const conflicts: FieldDiff[] = [];
    const { original } = draft;
    if (original.title !== undefined && live.title !== original.title) {
      conflicts.push({ field: "title", before: original.title, after: live.title });
    }
    if (original.description !== undefined && (live.description ?? "") !== original.description) {
      conflicts.push({ field: "description", before: "(as drafted against)", after: "(changed on TikTok Shop)" });
    }
    if (original.images !== undefined && JSON.stringify(imageRefs(live)) !== JSON.stringify(original.images)) {
      conflicts.push({ field: "images", before: original.images, after: imageRefs(live) });
    }
    for (const price of original.prices ?? []) {
      const sku = live.skus?.find((candidate) => candidate.id === price.skuId);
      const now = sku ? currentPrice(sku).amount : undefined;
      if (now !== price.amount) conflicts.push({ field: `price[${price.skuId}]`, before: price.amount, after: now });
    }
    for (const stock of original.inventory ?? []) {
      const sku = live.skus?.find((candidate) => candidate.id === stock.skuId);
      const now = sku ? currentQuantity(sku, stock.warehouseId) : undefined;
      if (now !== stock.quantity) {
        conflicts.push({ field: `inventory[${stock.skuId} @ warehouse ${stock.warehouseId}]`, before: stock.quantity, after: now });
      }
    }
    return conflicts;
  }

  private async resolveImages(images: string[]): Promise<string[]> {
    const uris: string[] = [];
    for (const image of images) {
      uris.push(/^https?:\/\//i.test(image) ? await this.client.uploadImageFromUrl(image) : image);
    }
    return uris;
  }
}
