import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { TikTokShopClient } from "../src/tiktok/client.js";
import { signRequest } from "../src/tiktok/signer.js";
import { TokenStore } from "../src/tiktok/tokens.js";
import { ACCESS_TOKEN, APP_KEY, APP_SECRET, FakeShop, SHOP_CIPHER } from "./fakeShop.js";

let dataDir: string;

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "tiktokseller-"));
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("signRequest", () => {
  it("ignores sign and access_token, sorts the rest and appends a JSON body", () => {
    const a = signRequest({ path: "/p", query: { b: "2", a: "1", sign: "x", access_token: "y" }, body: "{}", appSecret: "s" });
    const b = signRequest({ path: "/p", query: { a: "1", b: "2" }, body: "{}", appSecret: "s" });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(signRequest({ path: "/p", query: { a: "1" }, body: "{}", isMultipart: true, appSecret: "s" })).toBe(
      signRequest({ path: "/p", query: { a: "1" }, appSecret: "s" }),
    );
  });
});

describe("TikTokShopClient", () => {
  function makeClient(shop: FakeShop, extra: Record<string, string> = {}) {
    const config = loadConfig({
      TIKTOK_APP_KEY: APP_KEY,
      TIKTOK_APP_SECRET: APP_SECRET,
      TIKTOK_ACCESS_TOKEN: ACCESS_TOKEN,
      TIKTOKSELLER_DATA_DIR: dataDir,
      TIKTOK_API_BASE_URL: "https://shop.test",
      ...extra,
    });
    return new TikTokShopClient(config, new TokenStore(config, shop.fetch), shop.fetch);
  }

  it("finds the shop cipher when one shop is authorized, then reuses it", async () => {
    const shop = new FakeShop();
    const client = makeClient(shop);

    expect((await client.getProduct("P1")).title).toBe("Cotton Tee");
    await client.getProduct("P1");

    expect(shop.calls.filter((call) => call.path === "/authorization/202309/shops")).toHaveLength(1);
    expect(shop.calls.at(-1)?.query.shop_cipher).toBe(SHOP_CIPHER);
  });

  it("surfaces API errors with the TikTok code", async () => {
    const shop = new FakeShop();
    await expect(makeClient(shop, { TIKTOK_SHOP_CIPHER: SHOP_CIPHER }).getProduct("missing")).rejects.toThrow(
      /TikTok Shop error 12052700/,
    );
  });

  it("refreshes an expired saved token and saves the new one", async () => {
    const shop = new FakeShop();
    await writeFile(
      join(dataDir, "tokens.json"),
      JSON.stringify({ accessToken: "old", accessTokenExpiresAt: 1000, refreshToken: "refresh-1", savedAt: "" }),
    );
    let refreshUrl: URL | undefined;
    const fetchFn: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.hostname === "auth.test") {
        refreshUrl = url;
        return Response.json({
          code: 0,
          message: "success",
          data: { access_token: ACCESS_TOKEN, access_token_expire_in: 9_999_999_999, refresh_token: "refresh-2", refresh_token_expire_in: 9_999_999_999 },
        });
      }
      return shop.fetch(input, init);
    };
    const config = loadConfig({
      TIKTOK_APP_KEY: APP_KEY,
      TIKTOK_APP_SECRET: APP_SECRET,
      TIKTOKSELLER_DATA_DIR: dataDir,
      TIKTOK_API_BASE_URL: "https://shop.test",
      TIKTOK_AUTH_BASE_URL: "https://auth.test",
    });
    const client = new TikTokShopClient(config, new TokenStore(config, fetchFn), fetchFn);

    expect((await client.getProduct("P1")).id).toBe("P1");
    expect(refreshUrl?.pathname).toBe("/api/v2/token/refresh");
    expect(refreshUrl?.searchParams.get("refresh_token")).toBe("refresh-1");
    const saved = JSON.parse(await readFile(join(dataDir, "tokens.json"), "utf8"));
    expect(saved.refreshToken).toBe("refresh-2");
  });
});
