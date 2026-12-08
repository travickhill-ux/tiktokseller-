import type { Config } from "../config.js";
import { signRequest } from "./signer.js";
import type { TokenStore } from "./tokens.js";
import type {
  ApiEnvelope,
  AuthorizedShop,
  Product,
  ProductStatusFilter,
  SearchProductsData,
} from "./types.js";

type FetchFn = typeof fetch;

export class TikTokApiError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "TikTokApiError";
  }
}

interface RequestOptions {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  form?: FormData;
  /** Shop-level APIs need the shop cipher; authorization APIs do not. */
  needsShop?: boolean;
}

const API_VERSION = "202309";

/** A small client for the TikTok Shop Open API endpoints this server needs. */
export class TikTokShopClient {
  private shopCipher?: string;

  constructor(
    private readonly config: Config,
    private readonly tokens: TokenStore,
    private readonly fetchFn: FetchFn = fetch,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.shopCipher = config.shopCipher;
  }

  getAuthorizedShops(): Promise<{ shops?: AuthorizedShop[] }> {
    return this.request("GET", `/authorization/${API_VERSION}/shops`, { needsShop: false });
  }

  searchProducts(params: {
    status?: ProductStatusFilter;
    pageSize: number;
    pageToken?: string;
  }): Promise<SearchProductsData> {
    return this.request("POST", `/product/${API_VERSION}/products/search`, {
      query: { page_size: params.pageSize, page_token: params.pageToken },
      body: params.status && params.status !== "ALL" ? { status: params.status } : {},
    });
  }

  getProduct(productId: string): Promise<Product> {
    return this.request("GET", `/product/${API_VERSION}/products/${encodeURIComponent(productId)}`);
  }

  /** Changes only the fields sent; other product data is left as it is. */
  partialEditProduct(
    productId: string,
    fields: { title?: string; description?: string; main_images?: { uri: string }[] },
  ): Promise<unknown> {
    return this.request("POST", `/product/${API_VERSION}/products/${encodeURIComponent(productId)}/partial_edit`, {
      body: fields,
    });
  }

  updatePrices(productId: string, skus: { id: string; price: { amount: string; currency: string } }[]): Promise<unknown> {
    return this.request("POST", `/product/${API_VERSION}/products/${encodeURIComponent(productId)}/prices/update`, {
      body: { skus },
    });
  }

  updateInventory(
    productId: string,
    skus: { id: string; inventory: { warehouse_id: string; quantity: number }[] }[],
  ): Promise<unknown> {
    return this.request("POST", `/product/${API_VERSION}/products/${encodeURIComponent(productId)}/inventory/update`, {
      body: { skus },
    });
  }

  /** Downloads an image from a public URL and uploads it to TikTok Shop. Returns its uri. */
  async uploadImageFromUrl(imageUrl: string): Promise<string> {
    const download = await this.fetchFn(imageUrl);
    if (!download.ok) {
      throw new Error(`Could not download image ${imageUrl}: HTTP ${download.status}`);
    }
    const contentType = download.headers.get("content-type") ?? "image/jpeg";
    const bytes = await download.arrayBuffer();
    const form = new FormData();
    form.append("data", new Blob([bytes], { type: contentType }), "image");
    form.append("use_case", "MAIN_IMAGE");
    const data = await this.request<{ uri: string }>("POST", `/product/${API_VERSION}/images/upload`, {
      form,
      needsShop: false,
    });
    return data.uri;
  }

  private async resolveShopCipher(): Promise<string> {
    if (this.shopCipher) return this.shopCipher;
    const { shops = [] } = await this.getAuthorizedShops();
    if (shops.length === 1) {
      this.shopCipher = shops[0].cipher;
      return this.shopCipher;
    }
    if (shops.length === 0) throw new Error("The seller has not authorized any shops for this app.");
    const names = shops.map((shop) => `${shop.name} (${shop.region}): ${shop.cipher}`).join("; ");
    throw new Error(`Several shops are authorized. Set TIKTOK_SHOP_CIPHER to one of: ${names}`);
  }

  private async request<T>(method: "GET" | "POST", path: string, options: RequestOptions = {}): Promise<T> {
    const { appKey, appSecret } = this.config;
    if (!appKey || !appSecret) {
      throw new Error("TIKTOK_APP_KEY and TIKTOK_APP_SECRET must be set.");
    }
    const accessToken = await this.tokens.getAccessToken();

    const query: Record<string, string> = {
      app_key: appKey,
      timestamp: String(Math.floor(this.now() / 1000)),
    };
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== "") query[key] = String(value);
    }
    if (options.needsShop !== false) query.shop_cipher = await this.resolveShopCipher();

    const headers: Record<string, string> = { "x-tts-access-token": accessToken };
    let body: string | FormData | undefined;
    if (options.form) {
      body = options.form;
    } else if (method === "POST") {
      body = JSON.stringify(options.body ?? {});
      headers["content-type"] = "application/json";
    }

    query.sign = signRequest({
      path,
      query,
      body: typeof body === "string" ? body : undefined,
      isMultipart: Boolean(options.form),
      appSecret,
    });

    const url = new URL(path, this.config.apiBaseUrl);
    url.search = new URLSearchParams(query).toString();

    const response = await this.fetchFn(url, { method, headers, body });
    let payload: ApiEnvelope<T>;
    try {
      payload = (await response.json()) as ApiEnvelope<T>;
    } catch {
      throw new TikTokApiError(`TikTok Shop returned HTTP ${response.status} with no JSON body`, response.status);
    }
    if (payload.code !== 0) {
      throw new TikTokApiError(
        `TikTok Shop error ${payload.code}: ${payload.message}`,
        payload.code,
        payload.request_id,
      );
    }
    return (payload.data ?? {}) as T;
  }
}
