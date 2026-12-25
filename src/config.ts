import { DokladoConfigError } from "./errors.js";

export const PRODUCTION_BASE_URL = "https://api-gateway-prod-europe-west-1-7epuecvu.ew.gateway.dev";
export const SANDBOX_BASE_URL = "https://doklado-einvoice-sandbox-cga5r5w8.ew.gateway.dev";

export const MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const truthy = (v: string | undefined) => v !== undefined && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());

export function isTruthyFlag(value: string | undefined): boolean {
  return truthy(value);
}

export function resolveDokladoEnv(env: Record<string, string | undefined> = process.env): "production" | "sandbox" {
  const raw = env.DOKLADO_ENV?.trim().toLowerCase();
  if (!raw || raw === "production" || raw === "prod") return "production";
  if (raw === "sandbox") return "sandbox";
  throw new DokladoConfigError(`DOKLADO_ENV must be "production" or "sandbox", got ${JSON.stringify(env.DOKLADO_ENV)}.`);
}

/**
 * Resolves the Doklado API origin.
 * `DOKLADO_API_BASE_URL` wins when set (https only, http allowed only in tests).
 * Otherwise `DOKLADO_ENV=sandbox` selects the sandbox gateway; production is the default.
 */
export function resolveApiBaseUrl(
  env: Record<string, string | undefined> = process.env,
  options: { allowHttpInTests?: boolean } = {},
): string {
  const override = env.DOKLADO_API_BASE_URL?.trim();
  const fallback = resolveDokladoEnv(env) === "sandbox" ? SANDBOX_BASE_URL : PRODUCTION_BASE_URL;
  const raw = override || fallback;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new DokladoConfigError("DOKLADO_API_BASE_URL must be a valid absolute URL.");
  }
  const allowHttp = options.allowHttpInTests === true && env.NODE_ENV === "test";
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    throw new DokladoConfigError("DOKLADO_API_BASE_URL must use https://.");
  }
  return raw.replace(/\/+$/, "");
}

export function assertHttpsUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new DokladoConfigError(`${label} is not a valid absolute URL.`);
  }
  if (parsed.protocol !== "https:") {
    throw new DokladoConfigError(`${label} must use https://.`);
  }
  return parsed;
}
