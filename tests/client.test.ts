import { describe, expect, it, vi } from "vitest";
import { DokladoClient, PRODUCTION_BASE_URL, SANDBOX_BASE_URL } from "../src/client.js";
import { MAX_DOWNLOAD_BYTES, resolveApiBaseUrl } from "../src/config.js";
import { DokladoApiError, DokladoConfigError } from "../src/errors.js";
import { assertSafeExternalUrl } from "../src/ssrf.js";

const ENV = { DOKLADO_API_KEY: "test-doklado-key", NODE_ENV: "test" };

type Call = { url: string; init: RequestInit };

function mockFetch(status: number, body: string, headers: Record<string, string> = {}) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status, headers });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const headersOf = (init: RequestInit) => init.headers as Record<string, string>;

describe("DokladoClient credentials", () => {
  it("can be constructed without credentials", () => {
    expect(() => new DokladoClient({ env: { NODE_ENV: "test" } })).not.toThrow();
  });

  it("fails clearly only when an authenticated request is built", async () => {
    const { fn } = mockFetch(200, '{"success":true}');
    const c = new DokladoClient({ env: { NODE_ENV: "test" }, fetch: fn });
    await expect(c.post("/v3/organization/manage/list")).rejects.toBeInstanceOf(DokladoConfigError);
    await expect(c.post("/v3/organization/manage/list")).rejects.toThrow(/DOKLADO_API_KEY/);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("DokladoClient request construction", () => {
  it("sends api_key header without Bearer or Authorization and wraps the body in { data }", async () => {
    const { fn, calls } = mockFetch(200, '{"success":true,"data":{"ok":true}}');
    const c = new DokladoClient({ env: ENV, fetch: fn });
    const res = await c.post("/v2/documents/get", { documentId: "abc" });
    expect(res).toEqual({ success: true, data: { ok: true } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${PRODUCTION_BASE_URL}/v2/documents/get`);
    expect(calls[0]!.init.method).toBe("POST");
    const h = headersOf(calls[0]!.init);
    expect(h.api_key).toBe(ENV.DOKLADO_API_KEY);
    expect(h.Authorization).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(calls[0]!.init.body).toBe('{"data":{"documentId":"abc"}}');
  });

  it("switches to the sandbox base URL when DOKLADO_ENV=sandbox", async () => {
    const { fn, calls } = mockFetch(200, '{"success":true}');
    const c = new DokladoClient({ env: { ...ENV, DOKLADO_ENV: "sandbox" }, fetch: fn });
    await c.post("/v3/organization/manage/list", {});
    expect(calls[0]!.url).toBe(`${SANDBOX_BASE_URL}/v3/organization/manage/list`);
    expect(resolveApiBaseUrl({ DOKLADO_ENV: "sandbox" })).toBe(SANDBOX_BASE_URL);
  });

  it("rejects a non-https DOKLADO_API_BASE_URL outside tests", () => {
    expect(() => resolveApiBaseUrl({ DOKLADO_API_BASE_URL: "http://evil.example" })).toThrow(/https/);
  });
});

describe("DokladoClient response handling", () => {
  it("treats HTTP 200 with success:false as an error and surfaces code and reason", async () => {
    const { fn } = mockFetch(
      200,
      JSON.stringify({
        success: false,
        code: "APP_INCORRECT_INPUT_DATA",
        data: { reason: "INVOICE_NOT_APPROVED", message: "Invoice is not approved" },
      }),
    );
    const c = new DokladoClient({ env: ENV, fetch: fn });
    const err: unknown = await c.post("/v2/documents/invoice-issue", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DokladoApiError);
    const apiErr = err as DokladoApiError;
    expect(apiErr.status).toBe(200);
    expect(apiErr.code).toBe("APP_INCORRECT_INPUT_DATA");
    expect(apiErr.reason).toBe("INVOICE_NOT_APPROVED");
    expect(apiErr.message).toMatch(/success: false/);
    expect(apiErr.message).toMatch(/INVOICE_NOT_APPROVED/);
  });

  it("maps HTTP error statuses to DokladoApiError", async () => {
    const { fn } = mockFetch(403, '{"success":false,"code":"APP_UNAUTHENTICATED"}');
    const c = new DokladoClient({ env: ENV, fetch: fn });
    await expect(c.post("/v3/organization/manage/list")).rejects.toThrow(/HTTP 403/);
  });

  it("does not retry a failed write", async () => {
    const { fn } = mockFetch(500, '{"success":false}');
    const c = new DokladoClient({ env: ENV, fetch: fn });
    await expect(c.post("/v2/documents/invoice-issue", { type: "issued_invoice" })).rejects.toBeInstanceOf(DokladoApiError);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("DokladoClient downloads and signed uploads", () => {
  it("downloads without api_key and rejects oversized files", async () => {
    const calls: Call[] = [];
    const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(Buffer.alloc(16, 1), {
        status: 200,
        headers: { "content-type": "application/pdf", "content-length": String(21 * 1024 * 1024) },
      });
    }) as unknown as typeof fetch;
    const c = new DokladoClient({ env: ENV, fetch: fn });
    await expect(c.download("https://storage.example/file.pdf")).rejects.toThrow(/download limit/);
    expect(headersOf(calls[0]!.init).api_key).toBeUndefined();
  });

  it("rejects non-http(s) download URLs", async () => {
    const c = new DokladoClient({ env: ENV, fetch: mockFetch(200, "").fn });
    await expect(c.download("ftp://example.com/a.pdf")).rejects.toBeInstanceOf(DokladoConfigError);
    await expect(c.download("file:///tmp/a.pdf")).rejects.toBeInstanceOf(DokladoConfigError);
  });

  it("PUTs to a signed URL without api_key", async () => {
    const { fn, calls } = mockFetch(200, "");
    const c = new DokladoClient({ env: ENV, fetch: fn });
    await c.putSignedUpload("https://storage.googleapis.com/tmp/file.pdf", Buffer.from("abc"), "application/pdf");
    expect(calls[0]!.init.method).toBe("PUT");
    expect(headersOf(calls[0]!.init).api_key).toBeUndefined();
    expect(headersOf(calls[0]!.init)["Content-Type"]).toBe("application/pdf");
    expect(calls[0]!.init.redirect).toBe("manual");
  });
});

describe("SSRF protection", () => {
  const blocked = [
    "https://localhost/file.pdf",
    "https://foo.localhost/file.pdf",
    "https://127.0.0.1/file.pdf",
    "https://10.0.0.8/file.pdf",
    "https://172.16.1.1/file.pdf",
    "https://192.168.1.10/file.pdf",
    "https://169.254.169.254/latest/meta-data",
    "https://0.0.0.0/file.pdf",
    "https://100.64.0.1/file.pdf",
    "https://[::1]/file.pdf",
    "https://[fc00::1]/file.pdf",
    "https://[fe80::1]/file.pdf",
    "https://[::ffff:127.0.0.1]/file.pdf",
    "https://[::ffff:192.168.0.1]/file.pdf",
  ];

  it.each(blocked)("rejects blocked download URL %s", async (url) => {
    const { fn } = mockFetch(200, "nope");
    const c = new DokladoClient({ env: ENV, fetch: fn });
    await expect(c.download(url)).rejects.toBeInstanceOf(DokladoConfigError);
    expect(fn).not.toHaveBeenCalled();
  });

  it("rejects a redirect to a disallowed URL", async () => {
    const fn = vi.fn(async () => {
      return new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/secret" } });
    }) as unknown as typeof fetch;
    const c = new DokladoClient({ env: ENV, fetch: fn });
    await expect(c.download("https://cdn.example/a.pdf")).rejects.toThrow(/not allowed/);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("allows a public HTTPS host", () => {
    expect(assertSafeExternalUrl("https://storage.googleapis.com/tmp/a.pdf", "Download URL").hostname).toBe(
      "storage.googleapis.com",
    );
  });
});

describe("streaming download size cap", () => {
  it("aborts a chunked download over 20 MiB when Content-Length is missing", async () => {
    const chunk = Buffer.alloc(1024 * 1024, 1);
    let reads = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads += 1;
        if (reads > 25) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const fn = vi.fn(async () => new Response(stream, { status: 200, headers: { "content-type": "application/pdf" } })) as unknown as typeof fetch;
    const c = new DokladoClient({ env: ENV, fetch: fn });
    await expect(c.download("https://cdn.example/huge.pdf")).rejects.toThrow(/download limit/);
    expect(reads).toBeLessThan(25);
    expect(MAX_DOWNLOAD_BYTES).toBe(20 * 1024 * 1024);
  });
});
