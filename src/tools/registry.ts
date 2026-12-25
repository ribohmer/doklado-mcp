import type { ToolDefinition, RiskTier } from "./types.js";
import { organizationTools } from "./organizations.js";
import { documentTools } from "./documents.js";
import { invoiceTools } from "./invoices.js";
import { bankTools } from "./banking.js";
import { isTruthyFlag } from "../config.js";

/** Every tool the server knows about, regardless of policy. */
export const ALL_TOOLS: readonly ToolDefinition[] = [
  ...organizationTools,
  ...documentTools,
  ...invoiceTools,
  ...bankTools,
];

export interface ToolPolicy {
  /** Register write tools. Env: DOKLADO_ALLOW_WRITE=1/true/yes/on. */
  allowWrite: boolean;
  /** Register destructive tools. Also requires allowWrite. */
  allowDestructive: boolean;
}

export function policyFromEnv(env: Record<string, string | undefined> = process.env): ToolPolicy {
  return {
    allowWrite: isTruthyFlag(env.DOKLADO_ALLOW_WRITE),
    allowDestructive: isTruthyFlag(env.DOKLADO_ALLOW_DESTRUCTIVE),
  };
}

export const READ_ONLY_POLICY: ToolPolicy = { allowWrite: false, allowDestructive: false };

/**
 * Gating happens at registration time: a tool whose tier is not enabled is never registered,
 * so it does not appear in tools/list and cannot be called.
 * Destructive tools additionally require writes to be enabled.
 */
export function isToolAllowed(tool: Pick<ToolDefinition, "risk">, policy: ToolPolicy): boolean {
  const tier: RiskTier = tool.risk;
  if (tier === "read") return true;
  if (tier === "write") return policy.allowWrite;
  return policy.allowWrite && policy.allowDestructive;
}

export function selectTools(policy: ToolPolicy, tools: readonly ToolDefinition[] = ALL_TOOLS): ToolDefinition[] {
  const seen = new Set<string>();
  for (const t of tools) {
    if (seen.has(t.name)) throw new Error(`Duplicate tool name: ${t.name}`);
    seen.add(t.name);
  }
  return tools.filter((t) => isToolAllowed(t, policy));
}
