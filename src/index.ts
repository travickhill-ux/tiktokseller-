#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { TokenStore } from "./tiktok/tokens.js";

const USAGE = `Usage:
  tiktokseller                     Start the MCP server on stdio
  tiktokseller auth --code <code>  Swap a seller authorization code for tokens and save them`;

async function auth(args: string[]): Promise<void> {
  const index = args.indexOf("--code");
  const code = index >= 0 ? args[index + 1] : undefined;
  if (!code) throw new Error(`Missing --code.\n${USAGE}`);
  const config = loadConfig();
  const tokens = await new TokenStore(config).exchangeAuthCode(code);
  const expires = tokens.accessTokenExpiresAt
    ? new Date(tokens.accessTokenExpiresAt * 1000).toISOString()
    : "unknown";
  // Logs go to stderr so they never mix with MCP traffic on stdout.
  console.error(
    `Saved tokens for ${tokens.sellerName ?? "the seller"} in ${config.dataDir}. Access token expires ${expires}; it is refreshed automatically.`,
  );
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "auth") return auth(rest);
  if (command === "--help" || command === "-h") {
    console.error(USAGE);
    return;
  }
  if (command) throw new Error(`Unknown command: ${command}\n${USAGE}`);

  const server = createServer(loadConfig());
  await server.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error((error as Error).message);
  process.exit(1);
});
