import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Config } from "./config.js";
import { DraftService } from "./drafts/service.js";
import { DraftStore } from "./drafts/store.js";
import { TikTokShopClient } from "./tiktok/client.js";
import { TokenStore } from "./tiktok/tokens.js";
import { registerTools } from "./tools.js";

export const SERVER_INSTRUCTIONS = `Manages a TikTok Shop's products. Every edit is saved as a draft first:
list_products / get_product to look, draft_product_edit to prepare changes, get_draft or list_drafts to review,
then submit_draft. Always show the user submit_draft's preview and get their explicit approval before calling it
with confirm: true. Price and inventory changes go live as soon as they are submitted. Orders and deleting
products are not supported.`;

export function createServer(config: Config, fetchFn: typeof fetch = fetch): McpServer {
  const tokens = new TokenStore(config, fetchFn);
  const client = new TikTokShopClient(config, tokens, fetchFn);
  const store = new DraftStore(config.dataDir);
  const drafts = new DraftService(store, client);

  const server = new McpServer(
    { name: "tiktokseller", version: "0.1.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );
  registerTools(server, { config, client, store, drafts });
  return server;
}
