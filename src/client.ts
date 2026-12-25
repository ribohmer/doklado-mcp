import { MAX_DOWNLOAD_BYTES, isTruthyFlag, resolveApiBaseUrl } from "./config.js";
import { DokladoApiError, DokladoConfigError, extractDokladoError } from "./errors.js";
import { assertSafeExternalUrl } from "./ssrf.js";

export { PRODUCTION_BASE_URL, SANDBOX_BASE_URL } from "./config.js";

export interface DokladoClientOptions {
  /** Defaults to `process.env`. Read lazily, on the first authenticated request. */
  env?: Record<string, string | undefined>;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  userAgent?: string;
  /** Appended to the missing-credentials error. Defaults to the stdio/env wording. */
  missingCredentialsHint?: string;
}

export interface DownloadedFile {
  url: string;
  mimeType: string;
  bytes: Buffer;
  fileName?: string;
}

function refuseLiveFetchInTests(): typeof fetch {
  return (async () => {
    throw new Error("Refusing to call the live Doklado API in tests; inject a mocked fetch.");
  }) as typeof fetch;
}

function defaultFetch(): typeof fetch {
  return process.env.NODE_ENV === "test" ? refuseLiveFetchInTests() : globalThis.fetch;
}

export class DokladoClient {
  private readonly env: Record<string, string | undefined>;
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  private readonly missingCredentialsHint: string;

  constructor(options: DokladoClientOptions = {}) {
    this.env = options.env ?? process.env;
    this.baseUrl = (options.baseUrl ?? resolveApiBaseUrl(this.env, { allowHttpInTests: true })).replace(/\/+$/, "");
    this.fetchImpl = options.fetch ?? defaultFetch();
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.userAgent = options.userAgent ?? "doklado-mcp/0.1.0";
    this.missingCredentialsHint = options.missingCredentialsHint ?? "Set DOKLADO_API_KEY in the MCP server environment.";
  }

  /** Resolves the API key from env. Throws a clear error only when a request actually needs it. */
  getApiKey(): string {
    const apiKey = this.env.DOKLADO_API_KEY?.trim();
    if (!apiKey) {
      throw new DokladoConfigError(`Missing Doklado credentials: DOKLADO_API_KEY. ${this.missingCredentialsHint}`);
    }
    return apiKey;
  }

  /** True when both write and destructive flags are enabled on this client env. */
  isDestructiveAllowed(): boolean {
    return isTruthyFlag(this.env.DOKLADO_ALLOW_WRITE) && isTruthyFlag(this.env.DOKLADO_ALLOW_DESTRUCTIVE);
  }

  /**
   * POSTs `{ data }` to a Doklado path. Never retries: the API has no idempotency key.
   * Checks both HTTP status and the JSON `success` flag.
   */
  async post<T = unknown>(path: string, data: Record<string, unknown> = {}): Promise<T> {
    if (!path.startsWith("/v1/") && !path.startsWith("/v2/") && !path.startsWith("/v3/")) {
      throw new DokladoConfigError(`Unsupported API path (must start with /v1/, /v2/ or /v3/): ${path}`);
    }
    const apiKey = this.getApiKey();
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": this.userAgent,
      api_key: apiKey,
    };

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({ data }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new DokladoApiError(`Network error calling POST ${path}: ${reason}`, {
        status: 0,
        method: "POST",
        path,
      });
    }

    const text = await response.text();
    let body: unknown = null;
    if (text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }

    const details = extractDokladoError(body);
    if (!response.ok) {
      throw new DokladoApiError(this.errorMessage("POST", path, response.status, details, false), {
        status: response.status,
        method: "POST",
        path,
        code: details.code,
        reason: details.reason,
        body,
      });
    }

    if (body && typeof body === "object" && (body as { success?: unknown }).success === false) {
      throw new DokladoApiError(this.errorMessage("POST", path, response.status, details, true), {
        status: response.status,
        method: "POST",
        path,
        code: details.code,
        reason: details.reason,
        body,
      });
    }

    return body as T;
  }

  /**
   * Downloads a public `downloadUrl` without sending `api_key`.
   * Enforces HTTPS, SSRF host checks, manual redirect validation, and a 20 MiB size cap.
   */
  async download(url: string, fileName?: string): Promise<DownloadedFile> {
    let current = this.assertSafeExternalUrl(url, "Download URL");
    let response: Response | undefined;
    for (let hop = 0; hop <= 3; hop++) {
      try {
        response = await this.fetchImpl(current.toString(), {
          method: "GET",
          headers: { "User-Agent": this.userAgent, Accept: "*/*" },
          signal: AbortSignal.timeout(this.timeoutMs),
          redirect: "manual",
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new DokladoApiError(`Network error downloading attachment: ${reason}`, {
          status: 0,
          method: "GET",
          path: current.pathname,
        });
      }

      if (response.status >= 300 && response.status < 400) {
        if (hop === 3) {
          throw new DokladoConfigError("Attachment download exceeded the maximum of 3 redirects.");
        }
        const location = response.headers.get("location");
        if (!location) {
          throw new DokladoConfigError("Attachment download redirect was missing a Location header.");
        }
        current = this.assertSafeExternalUrl(new URL(location, current).toString(), "Download redirect URL");
        continue;
      }
      break;
    }

    if (!response) {
      throw new DokladoApiError("Attachment download failed", { status: 0, method: "GET", path: current.pathname });
    }

    if (!response.ok) {
      throw new DokladoApiError(`Attachment download failed with HTTP ${response.status}`, {
        status: response.status,
        method: "GET",
        path: current.pathname,
      });
    }

    const bytes = await this.readLimitedBody(response, MAX_DOWNLOAD_BYTES);
    const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
    return { url: current.toString(), mimeType, bytes, fileName };
  }

  /**
   * Uploads bytes to a signed GCS URL with HTTP PUT. Does not send `api_key`.
   * Redirects are refused. Never retries.
   */
  async putSignedUpload(uploadUrl: string, bytes: Buffer, contentType = "application/octet-stream"): Promise<void> {
    const parsed = this.assertSafeExternalUrl(uploadUrl, "Signed upload URL");
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new DokladoConfigError(`Upload exceeds the ${MAX_DOWNLOAD_BYTES} byte limit.`);
    }
    let response: Response;
    try {
      response = await this.fetchImpl(parsed.toString(), {
        method: "PUT",
        headers: {
          "User-Agent": this.userAgent,
          "Content-Type": contentType,
          "Content-Length": String(bytes.byteLength),
        },
        body: bytes,
        signal: AbortSignal.timeout(this.timeoutMs),
        redirect: "manual",
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new DokladoApiError(`Network error uploading attachment: ${reason}`, {
        status: 0,
        method: "PUT",
        path: parsed.pathname,
      });
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location) {
        this.assertSafeExternalUrl(new URL(location, parsed).toString(), "Signed upload redirect URL");
      }
      throw new DokladoConfigError("Signed upload refused an HTTP redirect.");
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new DokladoApiError(`Signed upload failed with HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ""}`, {
        status: response.status,
        method: "PUT",
        path: parsed.pathname,
        body: text || undefined,
      });
    }
  }

  private assertSafeExternalUrl(raw: string, label: string): URL {
    const allowHttp = this.env.NODE_ENV === "test" || process.env.NODE_ENV === "test";
    return assertSafeExternalUrl(raw, label, { allowHttp });
  }

  private async readLimitedBody(response: Response, limit: number): Promise<Buffer> {
    const declared = Number(response.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limit) {
      throw new DokladoConfigError(`Attachment exceeds the ${limit} byte download limit.`);
    }
    if (!response.body) {
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength > limit) {
        throw new DokladoConfigError(`Attachment exceeds the ${limit} byte download limit.`);
      }
      return bytes;
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > limit) {
          await reader.cancel();
          throw new DokladoConfigError(`Attachment exceeds the ${limit} byte download limit.`);
        }
        chunks.push(Buffer.from(value));
      }
    } catch (err) {
      if (err instanceof DokladoConfigError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      throw new DokladoApiError(`Network error reading attachment: ${reason}`, {
        status: 0,
        method: "GET",
        path: "",
      });
    }
    return Buffer.concat(chunks, total);
  }

  private errorMessage(
    method: string,
    path: string,
    status: number,
    details: { code?: string; reason?: string; message?: string },
    applicationFailure: boolean,
  ): string {
    const bits = [
      applicationFailure
        ? `Doklado API ${method} ${path} returned an application error (HTTP ${status}, success: false)`
        : `Doklado API ${method} ${path} failed with HTTP ${status}`,
    ];
    if (details.code) bits.push(`code ${details.code}`);
    if (details.reason) bits.push(`reason ${details.reason}`);
    if (details.message) bits.push(details.message);
    return bits.join("; ");
  }
}
