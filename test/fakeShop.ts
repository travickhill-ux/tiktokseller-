import { createHmac } from "node:crypto";
import type { Product } from "../src/tiktok/types.js";

export const APP_KEY = "test-key";
export const APP_SECRET = "test-secret";
export const ACCESS_TOKEN = "seller-token";
export const SHOP_CIPHER = "cipher-1";

export interface RecordedCall {
  method: string;
  path: string;
  query: Record<string, string>;
  body?: unknown;
}

/** Recomputes the sign independently of src/tiktok/signer.ts, from the documented algorithm. */
function expectedSign(path: string, query: Record<string, string>, body: string | undefined): string {
  const keys = Object.keys(query).filter((key) => key !== "sign" && key !== "access_token").sort();
  let input = path + keys.map((key) => key + query[key]).join("");
  if (body) input += body;
  return createHmac("sha256", APP_SECRET).update(APP_SECRET + input + APP_SECRET).digest("hex");
}

export function sampleProduct(): Product {
  return {
    id: "P1",
    title: "Cotton Tee",
    description: "<p>Soft tee</p>",
    status: "ACTIVATE",
    main_images: [{ uri: "img/old-1", urls: ["https://cdn.example/old-1.jpg"] }],
    skus: [
      {
        id: "S1",
        seller_sku: "TEE-S",
        price: { currency: "USD", sale_price: "15.00" },
        inventory: [{ warehouse_id: "W1", quantity: 10 }],
        sales_attributes: [{ name: "Size", value_name: "S" }],
      },
      {
        id: "S2",
        seller_sku: "TEE-M",
        price: { currency: "USD", sale_price: "15.00" },
        inventory: [
          { warehouse_id: "W1", quantity: 4 },
          { warehouse_id: "W2", quantity: 6 },
        ],
      },
    ],
  };
}

/**
 * An in-memory stand-in for the TikTok Shop Open API. It checks every request's
 * signature, token and shop cipher, applies edits to its product, and can be
 * told to fail a given path.
 */
export class FakeShop {
  products = new Map<string, Product>([["P1", sampleProduct()]]);
  calls: RecordedCall[] = [];
  failPaths = new Set<string>();
  uploadedImages = 0;

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";

    if (url.hostname === "images.example") {
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    }

    const query = Object.fromEntries(url.searchParams);
    const rawBody = typeof init?.body === "string" ? init.body : undefined;
    const body = rawBody ? JSON.parse(rawBody) : undefined;
    this.calls.push({ method, path: url.pathname, query, body });

    const headers = new Headers(init?.headers);
    if (headers.get("x-tts-access-token") !== ACCESS_TOKEN) return this.error(105001, "invalid access token");
    if (query.app_key !== APP_KEY) return this.error(106001, "invalid app key");
    if (query.sign !== expectedSign(url.pathname, query, rawBody)) return this.error(106001, "invalid sign");
    if (this.failPaths.has(url.pathname)) return this.error(12052048, "simulated failure");

    if (url.pathname === "/authorization/202309/shops") {
      return this.ok({ shops: [{ id: "1", name: "Test Shop", region: "US", cipher: SHOP_CIPHER }] });
    }
    if (url.pathname === "/product/202309/images/upload") {
      this.uploadedImages += 1;
      return this.ok({ uri: `img/new-${this.uploadedImages}` });
    }
    if (query.shop_cipher !== SHOP_CIPHER) return this.error(106011, "missing shop cipher");

    if (url.pathname === "/product/202309/products/search") {
      return this.ok({ products: [...this.products.values()], total_count: this.products.size, next_page_token: "" });
    }
    const match = url.pathname.match(/^\/product\/202309\/products\/([^/]+)(?:\/(.+))?$/);
    if (!match) return this.error(404, "not found");
    const product = this.products.get(decodeURIComponent(match[1]));
    if (!product) return this.error(12052700, "product not found");
    const action = match[2];

    if (!action && method === "GET") return this.ok(structuredClone(product));
    if (action === "partial_edit") {
      if (body.title !== undefined) product.title = body.title;
      if (body.description !== undefined) product.description = body.description;
      if (body.main_images !== undefined) product.main_images = body.main_images;
      return this.ok({});
    }
    if (action === "prices/update") {
      for (const sku of body.skus) {
        const target = product.skus!.find((candidate) => candidate.id === sku.id)!;
        target.price = { currency: sku.price.currency, sale_price: sku.price.amount };
      }
      return this.ok({});
    }
    if (action === "inventory/update") {
      for (const sku of body.skus) {
        const target = product.skus!.find((candidate) => candidate.id === sku.id)!;
        for (const entry of sku.inventory) {
          const stock = target.inventory!.find((candidate) => candidate.warehouse_id === entry.warehouse_id)!;
          stock.quantity = entry.quantity;
        }
      }
      return this.ok({});
    }
    return this.error(404, "not found");
  };

  writes(): RecordedCall[] {
    return this.calls.filter((call) => call.method === "POST" && !call.path.endsWith("/search"));
  }

  private ok(data: unknown): Response {
    return Response.json({ code: 0, message: "Success", request_id: "req", data });
  }

  private error(code: number, message: string): Response {
    return Response.json({ code, message, request_id: "req" });
  }
}
