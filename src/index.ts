#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";

async function main(): Promise<void> {
  const { server, tools } = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout is reserved for JSON-RPC; diagnostics go to stderr.
  console.error(`${SERVER_NAME} ${SERVER_VERSION} running on stdio (${tools.length} tools)`);
}

main().catch((err) => {
  console.error("Fatal error starting doklado-mcp:", err);
  process.exit(1);
});
