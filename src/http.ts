#!/usr/bin/env node
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { resolveApiBaseUrl } from "./config.js";
import { DokladoClient } from "./client.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
import { policyFromEnv } from "./tools/registry.js";

/** 20 MiB so a 10 MB file upload (base64) fits in one MCP request. */
export const MAX_REQUEST_BODY_BYTES = 20 * 1024 * 1024;
export const HTTP_CREDENTIALS_HINT = "Send it as the X-Doklado-API-Key request header.";

const HEADER_API_KEY = "x-doklado-api-key";
const HEADER_ALLOW_WRITE = "x-doklado-allow-write";
const HEADER_ALLOW_DESTRUCTIVE = "x-doklado-allow-destructive";

export interface HttpServerOptions {
  host?: string;
  port?: number;
  /** Injected fetch for the Doklado client. Tests must pass a mock. */
  fetch?: typeof fetch;
  /** Process-level config (HOST, PORT, DOKLADO_ENV, DOKLADO_API_BASE_URL, NODE_ENV). Never used as per-request credentials. */
  processEnv?: Record<string, string | undefined>;
}

export interface HttpServerHandle {
  server: http.Server;
  host: string;
  port: number;
  close: () => Promise<void>;
}

function headerValue(headers: IncomingMessage["headers"], name: string): string | undefined {
  const raw = headers[name];
  if (Array.isArray(raw)) return raw[0]?.trim() || undefined;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed ? trimmed : undefined;
  }
  return undefined;
}

/** Maps per-request HTTP headers onto the env keys the existing client and policy already understand. */
export function envFromRequestHeaders(headers: IncomingMessage["headers"]): Record<string, string | undefined> {
  return {
    DOKLADO_API_KEY: headerValue(headers, HEADER_API_KEY),
    DOKLADO_ALLOW_WRITE: headerValue(headers, HEADER_ALLOW_WRITE),
    DOKLADO_ALLOW_DESTRUCTIVE: headerValue(headers, HEADER_ALLOW_DESTRUCTIVE),
  };
}

export function resolveHttpApiBaseUrl(processEnv: Record<string, string | undefined> = process.env): string {
  return resolveApiBaseUrl(processEnv, { allowHttpInTests: true });
}

function refuseLiveFetchInTests(): typeof fetch {
  return (async () => {
    throw new Error("Refusing to call the live Doklado API in tests; inject a mocked fetch.");
  }) as typeof fetch;
}

function json(res: ServerResponse, status: number, body: unknown, extraHeaders: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

function jsonRpcError(res: ServerResponse, status: number, message: string, extraHeaders: Record<string, string> = {}): void {
  json(
    res,
    status,
    {
      jsonrpc: "2.0",
      error: { code: -32000, message },
      id: null,
    },
    extraHeaders,
  );
}

function requestPath(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    return "/";
  }
}

function readLimitedRequestBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.byteLength;
      if (total > limit) {
        req.off("data", onData);
        req.pause();
        const err = new Error("PAYLOAD_TOO_LARGE") as Error & { status?: number };
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(buf);
    };
    req.on("data", onData);
    req.on("end", () => resolve(Buffer.concat(chunks, total)));
    req.on("error", reject);
  });
}

async function handleMcpPost(
  req: IncomingMessage,
  res: ServerResponse,
  options: Required<Pick<HttpServerOptions, "fetch">> & HttpServerOptions,
  baseUrl: string,
  processEnv: Record<string, string | undefined>,
): Promise<void> {
  const contentLength = Number(req.headers["content-length"]);
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BODY_BYTES) {
    jsonRpcError(res, 413, `Payload Too Large: Request body must not exceed ${MAX_REQUEST_BODY_BYTES} bytes`);
    return;
  }

  let parsedBody: unknown;
  try {
    const raw = await readLimitedRequestBody(req, MAX_REQUEST_BODY_BYTES);
    parsedBody = raw.byteLength ? JSON.parse(raw.toString("utf8")) : undefined;
  } catch (err) {
    if ((err as { status?: number }).status === 413 || (err instanceof Error && err.message === "PAYLOAD_TOO_LARGE")) {
      jsonRpcError(res, 413, `Payload Too Large: Request body must not exceed ${MAX_REQUEST_BODY_BYTES} bytes`);
      req.resume();
      req.on("error", () => undefined);
      return;
    }
    jsonRpcError(res, 400, "Invalid JSON body.");
    return;
  }

  const headerEnv = envFromRequestHeaders(req.headers);
  const env = {
    ...headerEnv,
    DOKLADO_ENV: processEnv.DOKLADO_ENV,
    DOKLADO_API_BASE_URL: processEnv.DOKLADO_API_BASE_URL,
    NODE_ENV: processEnv.NODE_ENV,
  };
  const client = new DokladoClient({
    env,
    baseUrl,
    fetch: options.fetch,
    missingCredentialsHint: HTTP_CREDENTIALS_HINT,
  });
  const { server } = createServer({ client, env, policy: policyFromEnv(env) });
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
  });

  const cleanup = () => {
    void transport.close();
    void server.close();
  };
  res.on("close", cleanup);

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, parsedBody);
  } catch (err) {
    console.error("Error handling MCP request");
    if (!res.headersSent) {
      jsonRpcError(res, 500, "Internal server error");
    }
    cleanup();
    void err;
  }
}

export function createHttpRequestListener(options: HttpServerOptions = {}): http.RequestListener {
  const processEnv = options.processEnv ?? process.env;
  const baseUrl = resolveHttpApiBaseUrl(processEnv);
  const fetchImpl =
    options.fetch ?? (processEnv.NODE_ENV === "test" ? refuseLiveFetchInTests() : globalThis.fetch);

  return (req, res) => {
    const pathname = requestPath(req);
    const method = (req.method ?? "GET").toUpperCase();

    if (pathname === "/health") {
      if (method !== "GET") {
        json(res, 405, { error: "Method Not Allowed" }, { Allow: "GET" });
        return;
      }
      json(res, 200, { status: "ok", service: SERVER_NAME, version: SERVER_VERSION });
      return;
    }

    if (pathname === "/mcp") {
      if (method === "POST") {
        void handleMcpPost(req, res, { ...options, fetch: fetchImpl }, baseUrl, processEnv);
        return;
      }
      jsonRpcError(res, 405, "Method not allowed.", { Allow: "POST" });
      return;
    }

    json(res, 404, { error: "Not Found" });
  };
}

export function startHttpServer(options: HttpServerOptions = {}): Promise<HttpServerHandle> {
  const processEnv = options.processEnv ?? process.env;
  const host = options.host ?? processEnv.HOST ?? "0.0.0.0";
  const port = options.port ?? Number(processEnv.PORT ?? 8080);
  const server = http.createServer(createHttpRequestListener(options));

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      const address = server.address();
      const boundPort = typeof address === "object" && address ? address.port : port;
      resolve({
        server,
        host,
        port: boundPort,
        close: () =>
          new Promise((closeResolve, closeReject) => {
            server.close((err) => (err ? closeReject(err) : closeResolve()));
          }),
      });
    });
  });
}

async function main(): Promise<void> {
  const handle = await startHttpServer();
  console.error(`${SERVER_NAME} ${SERVER_VERSION} listening on http://${handle.host}:${handle.port} (MCP POST /mcp)`);

  const shutdown = (signal: string) => {
    console.error(`Received ${signal}, shutting down`);
    handle
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entry && fileURLToPath(import.meta.url) === entry) {
  main().catch((err) => {
    console.error("Fatal error starting doklado-mcp HTTP server:", err instanceof Error ? err.message : "unknown error");
    process.exit(1);
  });
}
