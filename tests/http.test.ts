import { describe, expect, it, vi } from "vitest";
import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PRODUCTION_BASE_URL } from "../src/client.js";
import { MAX_REQUEST_BODY_BYTES, startHttpServer, type HttpServerHandle } from "../src/http.js";

const API_KEY = "http-doklado-key";

type RecordedCall = { url: string; init: RequestInit };

function mockDokladoFetch(response: unknown = { success: true, data: { ok: true } }) {
  const calls: RecordedCall[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(response), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

async function withServer(fetchImpl: typeof fetch, fn: (handle: HttpServerHandle) => Promise<void>): Promise<void> {
  const handle = await startHttpServer({
    host: "127.0.0.1",
    port: 0,
    fetch: fetchImpl,
    processEnv: { NODE_ENV: "test" },
  });
  try {
    await fn(handle);
  } finally {
    await handle.close();
  }
}

async function connectMcp(port: number, headers: Record<string, string> = {}) {
  const client = new Client({ name: "http-test", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
    requestInit: { headers },
  });
  await client.connect(transport);
  return { client, transport };
}

describe("HTTP transport", () => {
  it("GET /health returns 200 with service metadata", async () => {
    const { fetchImpl } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const res = await fetch(`http://127.0.0.1:${handle.port}/health`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ status: "ok", service: "doklado-mcp", version: "0.1.0" });
    });
  });

  it("returns 405 for GET and DELETE on /mcp and 404 elsewhere", async () => {
    const { fetchImpl } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const get = await fetch(`http://127.0.0.1:${handle.port}/mcp`, { headers: { Accept: "text/event-stream" } });
      expect(get.status).toBe(405);
      const del = await fetch(`http://127.0.0.1:${handle.port}/mcp`, { method: "DELETE" });
      expect(del.status).toBe(405);
      const missing = await fetch(`http://127.0.0.1:${handle.port}/nope`);
      expect(missing.status).toBe(404);
    });
  });

  it("initialize and tools/list return 12 read-only tools by default, even without credentials", async () => {
    const { fetchImpl, calls } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const { client, transport } = await connectMcp(handle.port);
      try {
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(12);
        for (const tool of tools) {
          expect(tool.annotations?.readOnlyHint).toBe(true);
        }
        expect(calls).toHaveLength(0);
      } finally {
        await transport.close();
        await client.close();
      }
    });
  });

  it("lists 26 tools when X-Doklado-Allow-Write is 1", async () => {
    const { fetchImpl } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const { client, transport } = await connectMcp(handle.port, { "X-Doklado-Allow-Write": "1" });
      try {
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(26);
        expect(tools.map((t) => t.name)).toContain("doklado_invoice_issue");
        expect(tools.map((t) => t.name)).not.toContain("doklado_einvoice_send");
      } finally {
        await transport.close();
        await client.close();
      }
    });
  });

  it("keeps only 12 read-only tools when destructive is set without write", async () => {
    const { fetchImpl } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const { client, transport } = await connectMcp(handle.port, { "X-Doklado-Allow-Destructive": "1" });
      try {
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(12);
        for (const tool of tools) {
          expect(tool.annotations?.readOnlyHint).toBe(true);
        }
        expect(tools.map((t) => t.name)).not.toContain("doklado_invoice_issue");
        expect(tools.map((t) => t.name)).not.toContain("doklado_einvoice_send");
      } finally {
        await transport.close();
        await client.close();
      }
    });
  });

  it("lists 28 tools when write and destructive headers are both enabled", async () => {
    const { fetchImpl } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const { client, transport } = await connectMcp(handle.port, {
        "X-Doklado-Allow-Write": "true",
        "X-Doklado-Allow-Destructive": "1",
      });
      try {
        const { tools } = await client.listTools();
        expect(tools).toHaveLength(28);
        expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["doklado_partners_delete", "doklado_einvoice_send"]));
      } finally {
        await transport.close();
        await client.close();
      }
    });
  });

  it("passes the per-request API key to the mocked Doklado API and ignores a base URL header", async () => {
    const { fetchImpl, calls } = mockDokladoFetch({ success: true, data: { documents: [] } });
    await withServer(fetchImpl, async (handle) => {
      const { client, transport } = await connectMcp(handle.port, {
        "X-Doklado-API-Key": API_KEY,
        "X-Doklado-API-Base-Url": "https://evil.example",
      });
      try {
        const result = await client.callTool({ name: "doklado_organizations_list", arguments: {} });
        expect(result.isError).toBeFalsy();
        expect(calls).toHaveLength(1);
        expect(calls[0]!.url).toBe(`${PRODUCTION_BASE_URL}/v3/organization/manage/list`);
        const headers = calls[0]!.init.headers as Record<string, string>;
        expect(headers.api_key).toBe(API_KEY);
        expect(headers.Authorization).toBeUndefined();
        expect(JSON.stringify(result)).not.toContain(API_KEY);
      } finally {
        await transport.close();
        await client.close();
      }
    });
  });

  it("does not use process environment credentials for HTTP requests", async () => {
    const { fetchImpl, calls } = mockDokladoFetch();
    const previous = process.env.DOKLADO_API_KEY;
    process.env.DOKLADO_API_KEY = "env-key-should-not-be-used";
    try {
      await withServer(fetchImpl, async (handle) => {
        const { client, transport } = await connectMcp(handle.port);
        try {
          const result = await client.callTool({ name: "doklado_organizations_list", arguments: {} });
          expect(result.isError).toBe(true);
          expect((result.content as { text: string }[])[0]!.text).toMatch(/Missing Doklado credentials/);
          expect(calls).toHaveLength(0);
        } finally {
          await transport.close();
          await client.close();
        }
      });
    } finally {
      if (previous === undefined) delete process.env.DOKLADO_API_KEY;
      else process.env.DOKLADO_API_KEY = previous;
    }
  });

  it("rejects oversized POST bodies", async () => {
    const { fetchImpl } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const body = "x".repeat(MAX_REQUEST_BODY_BYTES + 1);
      const res = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body,
      });
      expect(res.status).toBe(413);
    });
  });

  it("rejects a chunked POST body over 20 MiB without Content-Length", async () => {
    const { fetchImpl } = mockDokladoFetch();
    await withServer(fetchImpl, async (handle) => {
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: handle.port,
            path: "/mcp",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        const chunk = Buffer.alloc(1024 * 1024, 120);
        let sent = 0;
        const writeMore = () => {
          while (sent <= MAX_REQUEST_BODY_BYTES) {
            sent += chunk.byteLength;
            if (!req.write(chunk)) {
              req.once("drain", writeMore);
              return;
            }
          }
          req.end();
        };
        writeMore();
      });
      expect(status).toBe(413);
    });
  });

  it("allows a body larger than 1 MiB so 10 MB base64 uploads can pass", () => {
    expect(MAX_REQUEST_BODY_BYTES).toBe(20 * 1024 * 1024);
    expect(MAX_REQUEST_BODY_BYTES).toBeGreaterThan(1_048_576);
  });
});
