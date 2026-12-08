import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../config.js";

export interface StoredTokens {
  accessToken: string;
  /** Unix seconds; 0 when unknown. */
  accessTokenExpiresAt: number;
  refreshToken?: string;
  refreshTokenExpiresAt?: number;
  sellerName?: string;
  savedAt: string;
}

type FetchFn = typeof fetch;

interface TokenResponse {
  code: number;
  message: string;
  data?: {
    access_token: string;
    access_token_expire_in: number;
    refresh_token: string;
    refresh_token_expire_in: number;
    seller_name?: string;
  };
}

/** Refresh this many seconds before the access token actually expires. */
const EXPIRY_MARGIN_SECONDS = 300;

/**
 * Keeps the seller's access token. Tokens come from the environment, or from
 * tokens.json in the data directory, written by `tiktokseller auth`. An expired
 * access token is refreshed with the refresh token and saved again.
 */
export class TokenStore {
  private cached?: StoredTokens;
  private readonly file: string;

  constructor(
    private readonly config: Config,
    private readonly fetchFn: FetchFn = fetch,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.file = join(config.dataDir, "tokens.json");
  }

  async getAccessToken(): Promise<string> {
    const tokens = await this.load();
    if (!tokens) {
      throw new Error(
        "No seller access token. Set TIKTOK_ACCESS_TOKEN, or run `npx tiktokseller auth --code <auth_code>` once.",
      );
    }
    const nowSeconds = Math.floor(this.now() / 1000);
    const expired =
      tokens.accessTokenExpiresAt > 0 &&
      tokens.accessTokenExpiresAt - EXPIRY_MARGIN_SECONDS <= nowSeconds;
    if (expired && tokens.refreshToken) {
      return (await this.refresh(tokens.refreshToken)).accessToken;
    }
    return tokens.accessToken;
  }

  /** Swap a seller's one-time authorization code for tokens and save them. */
  async exchangeAuthCode(authCode: string): Promise<StoredTokens> {
    return this.requestTokens("/api/v2/token/get", {
      auth_code: authCode,
      grant_type: "authorized_code",
    });
  }

  async refresh(refreshToken: string): Promise<StoredTokens> {
    return this.requestTokens("/api/v2/token/refresh", {
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    });
  }

  private async load(): Promise<StoredTokens | undefined> {
    if (this.cached) return this.cached;
    try {
      this.cached = JSON.parse(await readFile(this.file, "utf8")) as StoredTokens;
      return this.cached;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (this.config.accessToken) {
      this.cached = {
        accessToken: this.config.accessToken,
        accessTokenExpiresAt: 0,
        refreshToken: this.config.refreshToken,
        savedAt: new Date(this.now()).toISOString(),
      };
      return this.cached;
    }
    if (this.config.refreshToken) return this.refresh(this.config.refreshToken);
    return undefined;
  }

  private async requestTokens(path: string, params: Record<string, string>): Promise<StoredTokens> {
    const { appKey, appSecret } = this.config;
    if (!appKey || !appSecret) {
      throw new Error("TIKTOK_APP_KEY and TIKTOK_APP_SECRET must be set to get tokens.");
    }
    const url = new URL(path, this.config.authBaseUrl);
    url.search = new URLSearchParams({ app_key: appKey, app_secret: appSecret, ...params }).toString();

    const response = await this.fetchFn(url, { method: "GET" });
    const payload = (await response.json()) as TokenResponse;
    if (!response.ok || payload.code !== 0 || !payload.data) {
      throw new Error(`TikTok Shop token request failed: ${payload.message ?? response.statusText} (code ${payload.code})`);
    }

    const tokens: StoredTokens = {
      accessToken: payload.data.access_token,
      accessTokenExpiresAt: payload.data.access_token_expire_in,
      refreshToken: payload.data.refresh_token,
      refreshTokenExpiresAt: payload.data.refresh_token_expire_in,
      sellerName: payload.data.seller_name,
      savedAt: new Date(this.now()).toISOString(),
    };
    await this.save(tokens);
    return tokens;
  }

  private async save(tokens: StoredTokens): Promise<void> {
    await mkdir(this.config.dataDir, { recursive: true, mode: 0o700 });
    const temp = `${this.file}.tmp`;
    await writeFile(temp, JSON.stringify(tokens, null, 2), { mode: 0o600 });
    await rename(temp, this.file);
    this.cached = tokens;
  }
}
