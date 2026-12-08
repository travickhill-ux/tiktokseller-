import { homedir } from "node:os";
import { join } from "node:path";

export interface Config {
  appKey?: string;
  appSecret?: string;
  accessToken?: string;
  refreshToken?: string;
  shopCipher?: string;
  dataDir: string;
  apiBaseUrl: string;
  authBaseUrl: string;
}

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    appKey: blankToUndefined(env.TIKTOK_APP_KEY),
    appSecret: blankToUndefined(env.TIKTOK_APP_SECRET),
    accessToken: blankToUndefined(env.TIKTOK_ACCESS_TOKEN),
    refreshToken: blankToUndefined(env.TIKTOK_REFRESH_TOKEN),
    shopCipher: blankToUndefined(env.TIKTOK_SHOP_CIPHER),
    dataDir: blankToUndefined(env.TIKTOKSELLER_DATA_DIR) ?? join(homedir(), ".tiktokseller"),
    apiBaseUrl: blankToUndefined(env.TIKTOK_API_BASE_URL) ?? "https://open-api.tiktokglobalshop.com",
    authBaseUrl: blankToUndefined(env.TIKTOK_AUTH_BASE_URL) ?? "https://auth.tiktok-shops.com",
  };
}
