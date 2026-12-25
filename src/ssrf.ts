import { isIP } from "node:net";
import { DokladoConfigError } from "./errors.js";

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata", "metadata.google.internal", "metadata.goog"]);

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet > 255) return undefined;
    n = (n << 8) + octet;
  }
  return n >>> 0;
}

function inCidr(ip: number, base: string, bits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === undefined) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ip & mask) === (baseInt & mask);
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === undefined) return true;
  return (
    inCidr(n, "0.0.0.0", 8) ||
    inCidr(n, "10.0.0.0", 8) ||
    inCidr(n, "100.64.0.0", 10) ||
    inCidr(n, "127.0.0.0", 8) ||
    inCidr(n, "169.254.0.0", 16) ||
    inCidr(n, "172.16.0.0", 12) ||
    inCidr(n, "192.168.0.0", 16)
  );
}

function expandIpv6(ip: string): string[] | undefined {
  const lower = ip.toLowerCase();
  if (lower.includes(".")) {
    const lastColon = lower.lastIndexOf(":");
    const v4 = lower.slice(lastColon + 1);
    const mapped = ipv4ToInt(v4);
    if (mapped === undefined) return undefined;
    const hi = ((mapped >>> 16) & 0xffff).toString(16);
    const lo = (mapped & 0xffff).toString(16);
    return expandIpv6(`${lower.slice(0, lastColon)}:${hi}:${lo}`);
  }
  const halves = lower.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && head.length !== 8) return undefined;
  const fill = 8 - head.length - tail.length;
  if (fill < 0) return undefined;
  const parts = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  if (parts.length !== 8) return undefined;
  return parts.map((p) => p.padStart(4, "0"));
}

function isBlockedIpv6(ip: string): boolean {
  const parts = expandIpv6(ip);
  if (!parts) return true;
  const joined = parts.join(":");
  if (joined === "0000:0000:0000:0000:0000:0000:0000:0001") return true; // ::1
  if (joined === "0000:0000:0000:0000:0000:0000:0000:0000") return true;
  const first = Number.parseInt(parts[0]!, 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10
  if (parts[0] === "0000" && parts[1] === "0000" && parts[2] === "0000" && parts[3] === "0000" && parts[4] === "0000" && parts[5] === "ffff") {
    const hi = Number.parseInt(parts[6]!, 16);
    const lo = Number.parseInt(parts[7]!, 16);
    const v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isBlockedIpv4(v4);
  }
  return false;
}

export function isBlockedHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith(".localhost")) return true;
  const version = isIP(host);
  if (version === 4) return isBlockedIpv4(host);
  if (version === 6) return isBlockedIpv6(host);
  return false;
}

/**
 * Validates download/upload URLs against SSRF: HTTPS required (HTTP only in tests),
 * and loopback/private/link-local/metadata/reserved hosts are rejected.
 */
export function assertSafeExternalUrl(
  raw: string,
  label: string,
  options: { allowHttp?: boolean } = {},
): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new DokladoConfigError(`${label} is not a valid absolute URL.`);
  }
  if (parsed.protocol !== "https:" && !(options.allowHttp && parsed.protocol === "http:")) {
    throw new DokladoConfigError(`${label} must use https://.`);
  }
  if (parsed.username || parsed.password) {
    throw new DokladoConfigError(`${label} must not include credentials.`);
  }
  const host = hostnameOf(parsed);
  if (isBlockedHost(host)) {
    throw new DokladoConfigError(`${label} host is not allowed.`);
  }
  return parsed;
}
