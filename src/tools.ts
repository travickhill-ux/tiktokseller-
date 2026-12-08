import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { Config } from "./config.js";
import { CSV_COLUMNS, editsFromCsv } from "./drafts/csv.js";
import type { DraftService, FieldDiff } from "./drafts/service.js";
import type { Draft, DraftStore } from "./drafts/store.js";
import type { TikTokShopClient } from "./tiktok/client.js";
import type { Product } from "./tiktok/types.js";

interface Deps {
  config: Config;
  client: TikTokShopClient;
  store: DraftStore;
  drafts: DraftService;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function text(value: string): ToolResult {
  return { content: [{ type: "text", text: value }] };
}

function json(value: unknown): ToolResult {
  return text(JSON.stringify(value, null, 2));
}

/** Turns thrown errors into a tool error the model can read and act on. */
function safe<A>(handler: (args: A) => Promise<ToolResult>): (args: A) => Promise<ToolResult> {
  return async (args: A) => {
    try {
      return await handler(args);
    } catch (error) {
      return { content: [{ type: "text", text: (error as Error).message }], isError: true };
    }
  };
}

function summarizeProduct(product: Product) {
  return {
    id: product.id,
    title: product.title,
    status: product.status,
    description: product.description,
    images: (product.main_images ?? []).map((image) => ({ uri: image.uri, url: image.urls?.[0] })),
    skus: (product.skus ?? []).map((sku) => ({
      id: sku.id,
      seller_sku: sku.seller_sku,
      variant: (sku.sales_attributes ?? []).map((attr) => `${attr.name}: ${attr.value_name}`).join(", ") || undefined,
      price: sku.price ? `${sku.price.sale_price ?? sku.price.tax_exclusive_price} ${sku.price.currency}` : undefined,
      inventory: sku.inventory,
    })),
  };
}

function describeDraft(draft: Draft, diff: FieldDiff[]) {
  return {
    draft_id: draft.id,
    product_id: draft.productId,
    product_title: draft.productTitle,
    status: draft.status,
    created_at: draft.createdAt,
    updated_at: draft.updatedAt,
    submitted_at: draft.submittedAt,
    changes: diff,
    results: draft.results,
  };
}

const IMMEDIATE_WARNING =
  "Price and inventory changes take effect on the live shop as soon as they are submitted.";

export function registerTools(server: McpServer, { config, client, store, drafts }: Deps): void {
  server.registerTool(
    "get_shop_status",
    {
      title: "Check the TikTok Shop connection",
      description:
        "Checks whether the app credentials and seller authorization are set up, and lists the shops the seller authorized. Use this first if other tools fail.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safe(async () => {
      const missing = [
        !config.appKey && "TIKTOK_APP_KEY",
        !config.appSecret && "TIKTOK_APP_SECRET",
      ].filter(Boolean);
      if (missing.length) return text(`Not configured: set ${missing.join(" and ")}. See the README.`);
      const { shops = [] } = await client.getAuthorizedShops();
      return json({
        connected: true,
        data_dir: config.dataDir,
        shop_cipher_set: Boolean(config.shopCipher),
        shops: shops.map((shop) => ({ name: shop.name, region: shop.region, cipher: shop.cipher })),
      });
    }),
  );

  server.registerTool(
    "list_products",
    {
      title: "List TikTok Shop products",
      description:
        "Lists the shop's products a page at a time, with each SKU's price and stock. Pass next_page_token back as page_token for the next page. title_contains filters only the page returned.",
      inputSchema: {
        status: z
          .enum(["ALL", "DRAFT", "PENDING", "FAILED", "ACTIVATE", "SELLER_DEACTIVATED", "PLATFORM_DEACTIVATED", "FREEZE", "DELETED"])
          .default("ALL")
          .describe("ACTIVATE means live products."),
        page_size: z.number().int().min(1).max(100).default(20),
        page_token: z.string().optional(),
        title_contains: z.string().optional().describe("Case-insensitive filter on the returned page."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safe(async ({ status, page_size, page_token, title_contains }) => {
      const data = await client.searchProducts({ status, pageSize: page_size, pageToken: page_token });
      let products = data.products ?? [];
      if (title_contains) {
        const needle = title_contains.toLowerCase();
        products = products.filter((product) => product.title.toLowerCase().includes(needle));
      }
      return json({
        total_count: data.total_count,
        next_page_token: data.next_page_token || undefined,
        products: products.map(summarizeProduct),
      });
    }),
  );

  server.registerTool(
    "get_product",
    {
      title: "Get one TikTok Shop product",
      description: "Gets a product's title, description, images, SKUs, prices and stock per warehouse.",
      inputSchema: { product_id: z.string().min(1) },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    safe(async ({ product_id }) => json(summarizeProduct(await client.getProduct(product_id)))),
  );

  server.registerTool(
    "draft_product_edit",
    {
      title: "Draft a product edit",
      description:
        "Saves changes to a product as a draft. Nothing changes on TikTok Shop until submit_draft. Edits to a product that already has a pending draft are merged into it. Give only the fields to change.",
      inputSchema: {
        product_id: z.string().min(1),
        title: z.string().optional(),
        description: z.string().optional().describe("HTML is allowed, as TikTok Shop accepts it."),
        images: z
          .array(z.string().min(1))
          .optional()
          .describe(
            "The full list of main images in order, replacing the current ones. Each is a public https URL (uploaded on submit) or the uri of an image already on TikTok Shop, as get_product shows.",
          ),
        prices: z
          .array(z.object({ sku_id: z.string().min(1).describe("SKU id or seller SKU"), amount: z.string().describe("e.g. 19.99, in the SKU's current currency") }))
          .optional(),
        inventory: z
          .array(
            z.object({
              sku_id: z.string().min(1).describe("SKU id or seller SKU"),
              quantity: z.number().int().min(0).describe("The new stock level, not an amount to add"),
              warehouse_id: z.string().optional().describe("Needed when the SKU is stocked in more than one warehouse"),
            }),
          )
          .optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    safe(async ({ product_id, title, description, images, prices, inventory }) => {
      const draft = await drafts.draftEdit({
        productId: product_id,
        title,
        description,
        images,
        prices: prices?.map((price) => ({ skuId: price.sku_id, amount: price.amount })),
        inventory: inventory?.map((stock) => ({ skuId: stock.sku_id, quantity: stock.quantity, warehouseId: stock.warehouse_id })),
      });
      return json({
        ...describeDraft(draft, drafts.diff(draft)),
        next_step: "Review the changes, then call submit_draft with this draft_id to send them to TikTok Shop.",
      });
    }),
  );

  server.registerTool(
    "import_product_edits",
    {
      title: "Draft edits from a spreadsheet",
      description: `Reads a CSV of product edits and saves one draft per product. Nothing changes on TikTok Shop until each draft is submitted. Columns: ${CSV_COLUMNS.join(", ")}. Empty cells mean no change. Images are separated by |. Products with a bad row are skipped and reported; the rest are drafted. Give either file_path (a CSV on this computer) or csv (the text itself).`,
      inputSchema: {
        file_path: z.string().optional(),
        csv: z.string().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    safe(async ({ file_path, csv }) => {
      if (Boolean(file_path) === Boolean(csv)) throw new Error("Give exactly one of file_path or csv.");
      const text = csv ?? (await readFile(file_path!, "utf8"));
      const { requests, errors } = editsFromCsv(text);

      const drafted = [];
      const skipped: { product_id?: string; line?: number; error: string }[] = errors.map((error) => ({
        product_id: error.productId,
        line: error.line,
        error: error.error,
      }));
      for (const request of requests) {
        try {
          const draft = await drafts.draftEdit(request);
          drafted.push(describeDraft(draft, drafts.diff(draft)));
        } catch (error) {
          skipped.push({ product_id: request.productId, error: (error as Error).message });
        }
      }
      return {
        ...json({
          drafted_count: drafted.length,
          skipped_count: skipped.length,
          drafts: drafted,
          skipped,
          next_step: drafted.length
            ? "Review the drafts with the user, then submit each one with submit_draft."
            : undefined,
        }),
        isError: drafted.length === 0,
      };
    }),
  );

  server.registerTool(
    "list_drafts",
    {
      title: "List drafts",
      description: "Lists saved drafts with their changes. Defaults to pending drafts.",
      inputSchema: {
        status: z.enum(["pending", "submitted", "partially_submitted", "failed", "discarded", "all"]).default("pending"),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safe(async ({ status }) => {
      const list = await store.list(status === "all" ? undefined : status);
      return json(list.map((draft) => describeDraft(draft, drafts.diff(draft))));
    }),
  );

  server.registerTool(
    "get_draft",
    {
      title: "Show a draft",
      description: "Shows a draft's changes as before and after values, and the result of each step if it was submitted.",
      inputSchema: { draft_id: z.string().min(1) },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safe(async ({ draft_id }) => {
      const draft = await store.get(draft_id);
      if (!draft) throw new Error(`No draft with id ${draft_id}`);
      return json(describeDraft(draft, drafts.diff(draft)));
    }),
  );

  server.registerTool(
    "discard_draft",
    {
      title: "Discard a draft",
      description: "Discards a pending draft. Nothing is sent to TikTok Shop.",
      inputSchema: { draft_id: z.string().min(1) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    safe(async ({ draft_id }) => {
      const draft = await drafts.discard(draft_id);
      return text(`Discarded the draft for "${draft.productTitle}".`);
    }),
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit a draft to TikTok Shop",
      description: `Sends a pending draft to TikTok Shop. Without confirm: true it only returns a preview. Show the user that preview and call again with confirm: true only after they explicitly approve. ${IMMEDIATE_WARNING} If the product changed on TikTok Shop since the draft was made, nothing is sent and the conflicts are returned; set override_conflicts only if the user says to overwrite them.`,
      inputSchema: {
        draft_id: z.string().min(1),
        confirm: z.boolean().default(false).describe("true only after the user approved the preview"),
        override_conflicts: z.boolean().default(false),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    safe(async ({ draft_id, confirm, override_conflicts }) => {
      const draft = await store.get(draft_id);
      if (!draft) throw new Error(`No draft with id ${draft_id}`);
      if (draft.status !== "pending") throw new Error(`Draft ${draft_id} is ${draft.status}; only pending drafts can be submitted.`);

      const diff = drafts.diff(draft);
      if (!confirm) {
        const immediate = Boolean(draft.changes.prices?.length || draft.changes.inventory?.length);
        return json({
          preview: describeDraft(draft, diff),
          warning: immediate ? IMMEDIATE_WARNING : undefined,
          next_step: "Show these changes to the user. If they approve, call submit_draft again with confirm: true.",
        });
      }

      const outcome = await drafts.submit(draft_id, { overrideConflicts: override_conflicts });
      if (outcome.conflicts.length > 0 && !override_conflicts) {
        return {
          ...json({
            submitted: false,
            reason: "The product changed on TikTok Shop after this draft was made. Nothing was sent.",
            conflicts: outcome.conflicts,
            next_step:
              "Tell the user what changed. They can discard this draft and make a new one, or submit again with override_conflicts: true to overwrite.",
          }),
          isError: true,
        };
      }
      const result = describeDraft(outcome.draft, diff);
      return { ...json(result), isError: outcome.draft.status !== "submitted" };
    }),
  );
}
