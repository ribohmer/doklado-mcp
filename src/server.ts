import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { DokladoClient } from "./client.js";
import { DokladoApiError, DokladoConfigError } from "./errors.js";
import { policyFromEnv, selectTools, type ToolPolicy } from "./tools/registry.js";
import type { ToolDefinition } from "./tools/types.js";

export const SERVER_NAME = "doklado-mcp";
export const SERVER_VERSION = "0.1.0";

export interface CreateServerOptions {
  client?: DokladoClient;
  policy?: ToolPolicy;
  env?: Record<string, string | undefined>;
}

export function formatToolError(err: unknown): string {
  if (err instanceof DokladoApiError) {
    const extras = [
      err.code ? `code=${err.code}` : undefined,
      err.reason ? `reason=${err.reason}` : undefined,
    ].filter(Boolean);
    const body = err.body === undefined || err.body === null ? "" : `\nResponse: ${safeJson(err.body)}`;
    return `${err.message}${extras.length && !err.message.includes("code ") ? ` (${extras.join(", ")})` : ""}${body}`;
  }
  if (err instanceof DokladoConfigError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

function safeJson(value: unknown): string {
  if (typeof value === "string") return value.length > 2000 ? value.slice(0, 2000) + "…" : value;
  try {
    const s = JSON.stringify(value);
    return s.length > 2000 ? s.slice(0, 2000) + "…" : s;
  } catch {
    return String(value);
  }
}

export async function runTool(tool: ToolDefinition, args: Record<string, unknown>, client: DokladoClient): Promise<CallToolResult> {
  try {
    const result = await tool.handler(args ?? {}, client);
    if (tool.formatResult) return tool.formatResult(result, args ?? {});
    return {
      content: [{ type: "text", text: JSON.stringify(result ?? null, null, 2) }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [{ type: "text", text: formatToolError(err) }],
    };
  }
}

function serverInstructions(policy: ToolPolicy): string {
  if (!policy.allowWrite && !policy.allowDestructive) {
    return "Read-only access to the Doklado Public API. Write and destructive tools stay unregistered unless DOKLADO_ALLOW_WRITE / DOKLADO_ALLOW_DESTRUCTIVE are enabled.";
  }
  const parts = ["Access to the Doklado Public API."];
  if (policy.allowWrite) parts.push("Write tools are enabled.");
  if (policy.allowWrite && policy.allowDestructive) {
    parts.push("Destructive tools are enabled and require confirm: true.");
  }
  return parts.join(" ");
}

export function createServer(options: CreateServerOptions = {}): { server: McpServer; tools: ToolDefinition[] } {
  const env = options.env ?? process.env;
  const client = options.client ?? new DokladoClient({ env });
  const policy = options.policy ?? policyFromEnv(env);
  const tools = selectTools(policy);

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions: serverInstructions(policy),
    },
  );

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: tool.annotations,
      },
      async (args: Record<string, unknown>) => runTool(tool, args, client),
    );
  }

  return { server, tools };
}
