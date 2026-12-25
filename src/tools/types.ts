import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";
import type { DokladoClient } from "../client.js";

/**
 * Risk tier of a tool.
 * - `read`:        no side effects on the account.
 * - `write`:       creates or modifies resources.
 * - `destructive`: deletes resources or sends an e-invoice over Peppol.
 */
export type RiskTier = "read" | "write" | "destructive";

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolDefinition<Shape extends ZodRawShape = ZodRawShape> {
  name: string;
  title: string;
  description: string;
  /** HTTP method + path template, for documentation and tests. */
  endpoint: string;
  risk: RiskTier;
  inputSchema: Shape;
  annotations: ToolAnnotations;
  handler: (args: Record<string, unknown>, client: DokladoClient) => Promise<unknown>;
  /**
   * Optional custom MCP result. Default is pretty-printed JSON in a single text block.
   * Used by PDF and attachment tools to return embedded resources.
   */
  formatResult?: (result: unknown, args: Record<string, unknown>) => CallToolResult;
}

export const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export const WRITE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

export const DESTRUCTIVE_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

export function defineReadTool<Shape extends ZodRawShape>(
  def: Omit<ToolDefinition<Shape>, "risk" | "annotations"> & { annotations?: ToolAnnotations },
): ToolDefinition<Shape> {
  return {
    ...def,
    risk: "read",
    annotations: { title: def.title, ...READ_ONLY_ANNOTATIONS, ...def.annotations },
  };
}

export function defineWriteTool<Shape extends ZodRawShape>(
  def: Omit<ToolDefinition<Shape>, "risk" | "annotations"> & { annotations?: ToolAnnotations },
): ToolDefinition<Shape> {
  return {
    ...def,
    risk: "write",
    annotations: { title: def.title, ...WRITE_ANNOTATIONS, ...def.annotations },
  };
}

export function defineDestructiveTool<Shape extends ZodRawShape>(
  def: Omit<ToolDefinition<Shape>, "risk" | "annotations"> & { annotations?: ToolAnnotations },
): ToolDefinition<Shape> {
  return {
    ...def,
    risk: "destructive",
    annotations: { title: def.title, ...DESTRUCTIVE_ANNOTATIONS, ...def.annotations },
  };
}
