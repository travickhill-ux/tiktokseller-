import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createServer } from "../src/server.js";
import { ACCESS_TOKEN, APP_KEY, APP_SECRET, FakeShop } from "./fakeShop.js";

let dataDir: string;
let shop: FakeShop;
let client: Client;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tiktokseller-"));
  shop = new FakeShop();
  const server = createServer(
    loadConfig({
      TIKTOK_APP_KEY: APP_KEY,
      TIKTOK_APP_SECRET: APP_SECRET,
      TIKTOK_ACCESS_TOKEN: ACCESS_TOKEN,
      TIKTOKSELLER_DATA_DIR: dataDir,
      TIKTOK_API_BASE_URL: "https://shop.test",
    }),
    shop.fetch,
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
});

afterEach(async () => {
  await client.close();
  await rm(dataDir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text: string }[];
    isError?: boolean;
  };
  const raw = result.content[0].text;
  let data: any = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    // plain text result
  }
  return { data, isError: Boolean(result.isError) };
}

it("lists the tools", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((tool) => tool.name).sort()).toEqual([
    "discard_draft",
    "draft_product_edit",
    "get_draft",
    "get_product",
    "get_shop_status",
    "import_product_edits",
    "list_drafts",
    "list_products",
    "submit_draft",
  ]);
});

it("drafts, previews and submits an edit only once confirmed", async () => {
  const listed = await call("list_products", { status: "ACTIVATE" });
  expect(listed.data.products[0]).toMatchObject({ id: "P1", title: "Cotton Tee" });

  const drafted = await call("draft_product_edit", { product_id: "P1", title: "Organic Cotton Tee", prices: [{ sku_id: "TEE-S", amount: "18.00" }] });
  expect(drafted.isError).toBe(false);
  const draftId = drafted.data.draft_id;

  const preview = await call("submit_draft", { draft_id: draftId });
  expect(preview.data.warning).toMatch(/take effect/);
  expect(shop.writes()).toEqual([]);

  const submitted = await call("submit_draft", { draft_id: draftId, confirm: true });
  expect(submitted.isError).toBe(false);
  expect(submitted.data.status).toBe("submitted");
  expect(shop.products.get("P1")!.title).toBe("Organic Cotton Tee");

  const pending = await call("list_drafts");
  expect(pending.data).toEqual([]);
});

it("returns readable errors as tool errors", async () => {
  const result = await call("get_draft", { draft_id: "nope" });
  expect(result).toEqual({ data: "No draft with id nope", isError: true });
});

it("drafts edits from a spreadsheet without changing the shop", async () => {
  const result = await call("import_product_edits", {
    csv: "product_id,sku_id,title,price\nP1,,Spring Tee,\nP1,TEE-S,,16.00\nP404,,Ghost,",
  });
  expect(result.isError).toBe(false);
  expect(result.data.drafted_count).toBe(1);
  expect(result.data.drafts[0].changes).toEqual([
    { field: "title", before: "Cotton Tee", after: "Spring Tee" },
    { field: "price[S1]", before: "15.00 USD", after: "16.00 USD" },
  ]);
  expect(result.data.skipped).toEqual([{ product_id: "P404", error: expect.stringMatching(/12052700/) }]);
  expect(shop.writes()).toEqual([]);
});
