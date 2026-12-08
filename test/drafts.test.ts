import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, type Config } from "../src/config.js";
import { DraftService } from "../src/drafts/service.js";
import { DraftStore } from "../src/drafts/store.js";
import { TikTokShopClient } from "../src/tiktok/client.js";
import { TokenStore } from "../src/tiktok/tokens.js";
import { ACCESS_TOKEN, APP_KEY, APP_SECRET, FakeShop } from "./fakeShop.js";

let dataDir: string;
let shop: FakeShop;
let store: DraftStore;
let service: DraftService;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tiktokseller-"));
  shop = new FakeShop();
  const config: Config = loadConfig({
    TIKTOK_APP_KEY: APP_KEY,
    TIKTOK_APP_SECRET: APP_SECRET,
    TIKTOK_ACCESS_TOKEN: ACCESS_TOKEN,
    TIKTOKSELLER_DATA_DIR: dataDir,
    TIKTOK_API_BASE_URL: "https://shop.test",
  });
  const client = new TikTokShopClient(config, new TokenStore(config, shop.fetch), shop.fetch);
  store = new DraftStore(dataDir);
  service = new DraftService(store, client);
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("drafting", () => {
  it("saves a draft without sending anything to TikTok Shop", async () => {
    const draft = await service.draftEdit({ productId: "P1", title: "Organic Cotton Tee", prices: [{ skuId: "TEE-S", amount: "17.50" }] });

    expect(draft.status).toBe("pending");
    expect(shop.writes()).toEqual([]);
    expect(service.diff(draft)).toEqual([
      { field: "title", before: "Cotton Tee", after: "Organic Cotton Tee" },
      { field: "price[S1]", before: "15.00 USD", after: "17.50 USD" },
    ]);
  });

  it("merges a second edit into the product's pending draft", async () => {
    const first = await service.draftEdit({ productId: "P1", title: "First" });
    const second = await service.draftEdit({ productId: "P1", title: "Second", inventory: [{ skuId: "S1", quantity: 3 }] });

    expect(second.id).toBe(first.id);
    expect(second.changes).toMatchObject({ title: "Second", inventory: [{ skuId: "S1", warehouseId: "W1", quantity: 3 }] });
    expect(second.original.title).toBe("Cotton Tee");
    expect(await store.list("pending")).toHaveLength(1);
  });

  it("rejects bad input before saving", async () => {
    await expect(service.draftEdit({ productId: "P1" })).rejects.toThrow(/Nothing to change/);
    await expect(service.draftEdit({ productId: "P1", prices: [{ skuId: "S1", amount: "-2" }] })).rejects.toThrow(/not valid/);
    await expect(service.draftEdit({ productId: "P1", prices: [{ skuId: "NOPE", amount: "2.00" }] })).rejects.toThrow(/no SKU NOPE/);
    await expect(service.draftEdit({ productId: "P1", inventory: [{ skuId: "S2", quantity: 1 }] })).rejects.toThrow(/2 warehouses/);
    expect(await store.list()).toEqual([]);
  });
});

describe("submitting", () => {
  it("sends details, then prices, then inventory, and marks the draft submitted", async () => {
    const draft = await service.draftEdit({
      productId: "P1",
      title: "Organic Cotton Tee",
      images: ["https://images.example/front.png", "img/old-1"],
      prices: [{ skuId: "S1", amount: "17.50" }],
      inventory: [{ skuId: "S2", warehouseId: "W2", quantity: 20 }],
    });

    const { draft: done, conflicts } = await service.submit(draft.id);

    expect(conflicts).toEqual([]);
    expect(done.status).toBe("submitted");
    expect(done.results?.map((result) => [result.step, result.ok])).toEqual([
      ["details", true],
      ["prices", true],
      ["inventory", true],
    ]);
    const product = shop.products.get("P1")!;
    expect(product.title).toBe("Organic Cotton Tee");
    expect(product.main_images).toEqual([{ uri: "img/new-1" }, { uri: "img/old-1" }]);
    expect(product.skus![0].price!.sale_price).toBe("17.50");
    expect(product.skus![1].inventory).toEqual([
      { warehouse_id: "W1", quantity: 4 },
      { warehouse_id: "W2", quantity: 20 },
    ]);
  });

  it("sends nothing when the product changed after the draft was made", async () => {
    const draft = await service.draftEdit({ productId: "P1", prices: [{ skuId: "S1", amount: "17.50" }] });
    shop.products.get("P1")!.skus![0].price!.sale_price = "12.00";

    const { draft: after, conflicts } = await service.submit(draft.id);

    expect(conflicts).toEqual([{ field: "price[S1]", before: "15.00", after: "12.00" }]);
    expect(after.status).toBe("pending");
    expect(shop.writes()).toEqual([]);
  });

  it("overwrites a conflict when told to", async () => {
    const draft = await service.draftEdit({ productId: "P1", prices: [{ skuId: "S1", amount: "17.50" }] });
    shop.products.get("P1")!.skus![0].price!.sale_price = "12.00";

    const { draft: after } = await service.submit(draft.id, { overrideConflicts: true });

    expect(after.status).toBe("submitted");
    expect(shop.products.get("P1")!.skus![0].price!.sale_price).toBe("17.50");
  });

  it("stops at a failed step and records what went through", async () => {
    const draft = await service.draftEdit({
      productId: "P1",
      title: "New",
      prices: [{ skuId: "S1", amount: "17.50" }],
      inventory: [{ skuId: "S1", quantity: 1 }],
    });
    shop.failPaths.add("/product/202309/products/P1/prices/update");

    const { draft: after } = await service.submit(draft.id);

    expect(after.status).toBe("partially_submitted");
    expect(after.results?.map((result) => [result.step, result.ok])).toEqual([
      ["details", true],
      ["prices", false],
    ]);
    expect(after.results?.[1].error).toMatch(/simulated failure/);
    expect(shop.calls.some((call) => call.path.endsWith("/inventory/update"))).toBe(false);
    await expect(service.submit(draft.id)).rejects.toThrow(/partially_submitted/);
  });

  it("does not submit a discarded draft", async () => {
    const draft = await service.draftEdit({ productId: "P1", title: "New" });
    await service.discard(draft.id);
    await expect(service.submit(draft.id)).rejects.toThrow(/discarded/);
    expect(shop.writes()).toEqual([]);
  });
});
