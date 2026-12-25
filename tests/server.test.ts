import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DokladoClient, PRODUCTION_BASE_URL } from "../src/client.js";
import { createServer } from "../src/server.js";
import { ALL_TOOLS, isToolAllowed, policyFromEnv, selectTools } from "../src/tools/registry.js";

const ENV = { DOKLADO_API_KEY: "key", NODE_ENV: "test" };
const WRITE_ENV = { ...ENV, DOKLADO_ALLOW_WRITE: "1" };
const ALL_ENV = { ...ENV, DOKLADO_ALLOW_WRITE: "1", DOKLADO_ALLOW_DESTRUCTIVE: "true" };
const PDF_B64 = Buffer.from("%PDF-1.4\n").toString("base64");

const READ_TOOLS = [
  "doklado_organizations_list",
  "doklado_organization_members_list",
  "doklado_documents_list",
  "doklado_document_get",
  "doklado_document_changes",
  "doklado_unprocessed_documents_list",
  "doklado_document_attachments",
  "doklado_invoice_pdf",
  "doklado_invoice_attachments",
  "doklado_einvoice_send_status",
  "doklado_bank_transactions_list",
  "doklado_bank_balances",
];

const WRITE_TOOLS = [
  "doklado_documents_set_exported",
  "doklado_document_approval_change",
  "doklado_unprocessed_document_upload",
  "doklado_invoice_issue",
  "doklado_invoice_update",
  "doklado_invoice_send_email",
  "doklado_einvoice_finalize",
  "doklado_einvoice_attachment_add",
  "doklado_organization_create",
  "doklado_organization_update",
  "doklado_organization_assign_member",
  "doklado_partners_upsert",
  "doklado_accounting_settings_import",
  "doklado_accounting_settings_sync",
];

const DESTRUCTIVE_TOOLS = ["doklado_partners_delete", "doklado_einvoice_send"];

const EXPECTED_ENDPOINTS: Record<string, string> = {
  doklado_organizations_list: "POST /v3/organization/manage/list",
  doklado_organization_members_list: "POST /v3/organization/manage/list-members",
  doklado_documents_list: "POST /v2/documents",
  doklado_document_get: "POST /v2/documents/get",
  doklado_document_changes: "POST /v2/documents/changes",
  doklado_unprocessed_documents_list: "POST /v1/unprocessed-documents",
  doklado_document_attachments: "POST /v2/documents/attachments/get",
  doklado_invoice_pdf: "POST /v1/documents/get-invoice-pdf",
  doklado_invoice_attachments: "POST /v2/documents/invoice-attachments/get",
  doklado_einvoice_send_status: "POST /v2/documents/invoice-send-status",
  doklado_bank_transactions_list: "POST /v1/organization/bank-transactions",
  doklado_bank_balances: "POST /v1/organization/bank-transactions",
  doklado_documents_set_exported: "POST /v2/documents/setExported",
  doklado_document_approval_change: "POST /v1/documents/approval/change",
  doklado_unprocessed_document_upload: "POST /v3/unprocessed-documents/upload",
  doklado_invoice_issue: "POST /v2/documents/invoice-issue",
  doklado_invoice_update: "POST /v1/documents/issued-invoice-update",
  doklado_invoice_send_email: "POST /v1/documents/send-invoice-by-email",
  doklado_einvoice_finalize: "POST /v2/documents/invoice-finalize",
  doklado_einvoice_attachment_add:
    "POST /v2/documents/invoice-attachments/upload-url + PUT uploadUrl + POST /v2/documents/invoice-attachments/add",
  doklado_organization_create: "POST /v3/organization/manage/create",
  doklado_organization_update: "POST /v3/organization/manage/update",
  doklado_organization_assign_member: "POST /v3/organization/manage/assign-member",
  doklado_partners_upsert: "POST /v3/organization/manage/partner/upsert",
  doklado_accounting_settings_import: "POST /v2/organization/accounting-settings/import",
  doklado_accounting_settings_sync: "POST /v3/organization/manage/accounting-settings/sync",
  doklado_partners_delete: "POST /v3/organization/manage/partner/delete",
  doklado_einvoice_send: "POST /v2/documents/invoice-send",
};

async function connect(client: DokladoClient, env: Record<string, string | undefined> = ENV) {
  const { server } = createServer({ client, env });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(st), mcp.connect(ct)]);
  return mcp;
}

function recordingClient(
  env: Record<string, string | undefined> = ENV,
  responder?: (url: string, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (responder) return responder(String(url), init ?? {});
    return new Response(JSON.stringify({ success: true, data: { ok: true } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof globalThis.fetch;
  return { client: new DokladoClient({ env, fetch }), calls };
}

describe("tool registry", () => {
  it("contains exactly the 28 active tools mapped to documented endpoints", () => {
    const actual = Object.fromEntries(ALL_TOOLS.map((t) => [t.name, t.endpoint]));
    expect(actual).toEqual(EXPECTED_ENDPOINTS);
    expect(ALL_TOOLS).toHaveLength(28);
  });

  it("marks every read tool with read-only annotations", () => {
    const readTools = ALL_TOOLS.filter((t) => t.risk === "read");
    expect(readTools).toHaveLength(12);
    for (const t of readTools) {
      expect(t.annotations.readOnlyHint).toBe(true);
      expect(t.annotations.destructiveHint).toBe(false);
      expect(t.annotations.idempotentHint).toBe(true);
      expect(t.annotations.openWorldHint).toBe(true);
    }
  });

  it("gates write and destructive tiers behind policy flags", () => {
    expect(policyFromEnv({})).toEqual({ allowWrite: false, allowDestructive: false });
    expect(policyFromEnv({ DOKLADO_ALLOW_WRITE: "yes", DOKLADO_ALLOW_DESTRUCTIVE: "on" })).toEqual({
      allowWrite: true,
      allowDestructive: true,
    });
    expect(isToolAllowed({ risk: "write" }, { allowWrite: false, allowDestructive: true })).toBe(false);
    expect(isToolAllowed({ risk: "write" }, { allowWrite: true, allowDestructive: false })).toBe(true);
    expect(isToolAllowed({ risk: "destructive" }, { allowWrite: true, allowDestructive: false })).toBe(false);
    expect(isToolAllowed({ risk: "destructive" }, { allowWrite: true, allowDestructive: true })).toBe(true);
    expect(selectTools({ allowWrite: false, allowDestructive: false })).toHaveLength(12);
    expect(selectTools({ allowWrite: true, allowDestructive: false })).toHaveLength(26);
    expect(selectTools({ allowWrite: true, allowDestructive: true })).toHaveLength(28);
  });

  it("documents organizationId identifier type on tools that take it", () => {
    for (const tool of ALL_TOOLS) {
      if (!("organizationId" in tool.inputSchema)) continue;
      expect(tool.description).toMatch(/IČO|ICO|internal Doklado organization id/i);
    }
  });
});

describe("MCP server", () => {
  it("lists 12 read-only tools by default, even without credentials", async () => {
    const mcp = await connect(new DokladoClient({ env: { NODE_ENV: "test" } }), { NODE_ENV: "test" });
    const { tools } = await mcp.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...READ_TOOLS].sort());
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint).toBe(true);
    }
    expect(tools.map((t) => t.name)).not.toContain("doklado_invoice_issue");
    expect(tools.map((t) => t.name)).not.toContain("doklado_einvoice_send");
  });

  it("registers write tools only when ALLOW_WRITE is set", async () => {
    const mcp = await connect(new DokladoClient({ env: WRITE_ENV }), WRITE_ENV);
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(26);
    expect(names).toEqual(expect.arrayContaining(WRITE_TOOLS));
    expect(names).not.toContain("doklado_partners_delete");
    expect(names).not.toContain("doklado_einvoice_send");
  });

  it("registers destructive tools only when write and destructive are both set", async () => {
    const mcp = await connect(new DokladoClient({ env: ALL_ENV }), ALL_ENV);
    const names = (await mcp.listTools()).tools.map((t) => t.name);
    expect(names).toHaveLength(28);
    expect(names).toEqual(expect.arrayContaining(DESTRUCTIVE_TOOLS));
  });

  it("returns a clear error when a credentialed tool is called without env vars", async () => {
    const mcp = await connect(new DokladoClient({ env: { NODE_ENV: "test" } }), { NODE_ENV: "test" });
    const res = await mcp.callTool({ name: "doklado_organizations_list", arguments: {} });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]!.text).toMatch(/Missing Doklado credentials/);
  });

  it("calls the production list endpoint with { data } and api_key", async () => {
    const { client, calls } = recordingClient();
    const mcp = await connect(client);
    const res = await mcp.callTool({ name: "doklado_organizations_list", arguments: { identificationNumber: "123" } });
    expect(res.isError).toBeFalsy();
    expect(calls[0]!.url).toBe(`${PRODUCTION_BASE_URL}/v3/organization/manage/list`);
    expect((calls[0]!.init.headers as Record<string, string>).api_key).toBe("key");
    expect(calls[0]!.init.body).toBe('{"data":{"identificationNumber":"123"}}');
  });

  it("forces limit 0 for bank balances", async () => {
    const { client, calls } = recordingClient();
    const mcp = await connect(client);
    await mcp.callTool({ name: "doklado_bank_balances", arguments: {} });
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ data: { limit: 0 } });
  });

  it("omits invoiceCreationMode when the caller does not provide it", async () => {
    const { client, calls } = recordingClient(WRITE_ENV);
    const mcp = await connect(client, WRITE_ENV);
    const res = await mcp.callTool({
      name: "doklado_invoice_issue",
      arguments: {
        organizationId: "org-internal",
        type: "issued_invoice",
        items: [{ name: "Consulting", unitPriceWithoutVat: 100, quantity: 1 }],
        customer: { name: "Acme" },
      },
    });
    expect(res.isError).toBeFalsy();
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.data.invoiceCreationMode).toBeUndefined();
    expect(calls[0]!.url).toBe(`${PRODUCTION_BASE_URL}/v2/documents/invoice-issue`);
  });

  it("surfaces HTTP 200 success:false as a tool error", async () => {
    const { client } = recordingClient(ENV, () =>
      new Response(JSON.stringify({ success: false, code: "APP_INCORRECT_INPUT_DATA", data: { reason: "SAVE_DATA_ERROR_CODE" } }), {
        status: 200,
      }),
    );
    const mcp = await connect(client);
    const res = await mcp.callTool({ name: "doklado_document_get", arguments: { documentId: "x" } });
    expect(res.isError).toBe(true);
    expect((res.content as { text: string }[])[0]!.text).toMatch(/success: false/);
  });
});

describe("confirm gates", () => {
  it("refuses email send unless confirm is true", async () => {
    const { client, calls } = recordingClient(WRITE_ENV);
    const mcp = await connect(client, WRITE_ENV);
    const denied = await mcp.callTool({
      name: "doklado_invoice_send_email",
      arguments: {
        organizationId: "12345678",
        documentId: "doc1",
        recipients: [{ email: "a@example.com" }],
      },
    });
    expect(denied.isError).toBe(true);
    expect(calls).toHaveLength(0);

    const allowed = await mcp.callTool({
      name: "doklado_invoice_send_email",
      arguments: {
        organizationId: "12345678",
        documentId: "doc1",
        recipients: [{ email: "a@example.com" }],
        confirm: true,
      },
    });
    expect(allowed.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
  });

  it("rejects confirm: false on destructive tools", async () => {
    const { client, calls } = recordingClient(ALL_ENV);
    const mcp = await connect(client, ALL_ENV);
    const denied = await mcp.callTool({
      name: "doklado_einvoice_send",
      arguments: { organizationId: "org-internal", documentId: "doc1", confirm: false },
    });
    expect(denied.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("requires confirm: true when invoice issue includes emailRecipients", async () => {
    const { client, calls } = recordingClient(WRITE_ENV);
    const mcp = await connect(client, WRITE_ENV);
    const denied = await mcp.callTool({
      name: "doklado_invoice_issue",
      arguments: {
        organizationId: "org-internal",
        type: "issued_invoice",
        items: [{ name: "Consulting", unitPriceWithoutVat: 100, quantity: 1 }],
        customer: { name: "Acme" },
        emailRecipients: ["billing@example.com"],
      },
    });
    expect(denied.isError).toBe(true);
    expect(calls).toHaveLength(0);

    const allowed = await mcp.callTool({
      name: "doklado_invoice_issue",
      arguments: {
        organizationId: "org-internal",
        type: "issued_invoice",
        items: [{ name: "Consulting", unitPriceWithoutVat: 100, quantity: 1 }],
        customer: { name: "Acme" },
        emailRecipients: ["billing@example.com"],
        confirm: true,
      },
    });
    expect(allowed.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]!.init.body)).data.confirm).toBeUndefined();
  });

  it("requires ALLOW_DESTRUCTIVE and confirm: true for EINVOICE_FINALIZE_AND_SEND", async () => {
    const writeOnly = recordingClient(WRITE_ENV);
    const writeMcp = await connect(writeOnly.client, WRITE_ENV);
    const blocked = await writeMcp.callTool({
      name: "doklado_invoice_issue",
      arguments: {
        organizationId: "org-internal",
        type: "issued_invoice",
        items: [{ name: "Consulting", unitPriceWithoutVat: 100, quantity: 1 }],
        customer: { name: "Acme" },
        invoiceCreationMode: "EINVOICE_FINALIZE_AND_SEND",
        confirm: true,
      },
    });
    expect(blocked.isError).toBe(true);
    expect((blocked.content as { text: string }[])[0]!.text).toMatch(/destructive mode is not enabled/);
    expect(writeOnly.calls).toHaveLength(0);

    const all = recordingClient(ALL_ENV);
    const allMcp = await connect(all.client, ALL_ENV);
    const missingConfirm = await allMcp.callTool({
      name: "doklado_invoice_issue",
      arguments: {
        organizationId: "org-internal",
        type: "issued_invoice",
        items: [{ name: "Consulting", unitPriceWithoutVat: 100, quantity: 1 }],
        customer: { name: "Acme" },
        invoiceCreationMode: "EINVOICE_FINALIZE_AND_SEND",
      },
    });
    expect(missingConfirm.isError).toBe(true);
    expect(all.calls).toHaveLength(0);

    const allowed = await allMcp.callTool({
      name: "doklado_invoice_issue",
      arguments: {
        organizationId: "org-internal",
        type: "issued_invoice",
        items: [{ name: "Consulting", unitPriceWithoutVat: 100, quantity: 1 }],
        customer: { name: "Acme" },
        invoiceCreationMode: "EINVOICE_FINALIZE_AND_SEND",
        confirm: true,
      },
    });
    expect(allowed.isError).toBeFalsy();
    expect(all.calls).toHaveLength(1);
  });

  it("refuses destructive tools unless confirm is true", async () => {
    const { client, calls } = recordingClient(ALL_ENV);
    const mcp = await connect(client, ALL_ENV);
    const denied = await mcp.callTool({
      name: "doklado_einvoice_send",
      arguments: { organizationId: "org-internal", documentId: "doc1" },
    });
    expect(denied.isError).toBe(true);
    expect(calls).toHaveLength(0);

    const allowed = await mcp.callTool({
      name: "doklado_partners_delete",
      arguments: { organizationId: "12345678", accountingSoftwareInternalIds: ["p1"], confirm: true },
    });
    expect(allowed.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
  });
});

describe("embedded resources", () => {
  it("returns invoice PDF as an embedded resource without putting base64 in text", async () => {
    const { client } = recordingClient(ENV, () =>
      new Response(
        JSON.stringify({
          success: true,
          data: { "Content-Type": "application/pdf", encoding: "base64", data: PDF_B64 },
        }),
        { status: 200 },
      ),
    );
    const mcp = await connect(client);
    const res = await mcp.callTool({
      name: "doklado_invoice_pdf",
      arguments: { organizationId: "12345678", documentId: "inv-1" },
    });
    expect(res.isError).toBeFalsy();
    const content = res.content as Array<{ type: string; text?: string; resource?: { uri: string; mimeType?: string; blob?: string } }>;
    expect(content[0]?.text).toMatch(/Invoice inv-1 PDF/);
    expect(content[0]?.text).not.toContain(PDF_B64);
    expect(content[1]).toMatchObject({
      type: "resource",
      resource: { uri: "doklado://invoice/inv-1.pdf", mimeType: "application/pdf", blob: PDF_B64 },
    });
  });

  it("downloads document attachments as embedded resources when includeFiles is true", async () => {
    const fileBytes = Buffer.from("hello-pdf");
    const { client, calls } = recordingClient(ENV, (url) => {
      if (url.includes("/v2/documents/attachments/get")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [{ documentId: "d1", downloadUrl: "https://cdn.example/a.pdf", fileName: "a.pdf", fileType: "primary" }],
          }),
          { status: 200 },
        );
      }
      return new Response(fileBytes, { status: 200, headers: { "content-type": "application/pdf" } });
    });
    const mcp = await connect(client);
    const res = await mcp.callTool({
      name: "doklado_document_attachments",
      arguments: {
        requestDocumentsAttachments: [{ documentId: "d1", documentType: "expense" }],
        includeFiles: true,
      },
    });
    expect(res.isError).toBeFalsy();
    expect(calls).toHaveLength(2);
    expect((calls[1]!.init.headers as Record<string, string>).api_key).toBeUndefined();
    const content = res.content as Array<{ type: string; resource?: { blob?: string; mimeType?: string } }>;
    expect(content[1]?.type).toBe("resource");
    expect(content[1]?.resource?.mimeType).toBe("application/pdf");
    expect(content[1]?.resource?.blob).toBe(fileBytes.toString("base64"));
  });

  it("downloads invoice attachments including Peppol XML when includeFiles is true", async () => {
    const xml = Buffer.from("<Invoice>peppol</Invoice>");
    const { client, calls } = recordingClient(ENV, (url) => {
      if (url.includes("/v2/documents/invoice-attachments/get")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                documentId: "inv-1",
                downloadUrl: "https://cdn.example/invoice.xml",
                fileName: "invoice.xml",
                fileType: "primary",
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(xml, { status: 200, headers: { "content-type": "application/xml" } });
    });
    const mcp = await connect(client);
    const res = await mcp.callTool({
      name: "doklado_invoice_attachments",
      arguments: {
        organizationId: "org-internal",
        documentId: "inv-1",
        attachmentType: "peppol_document",
        includeFiles: true,
      },
    });
    expect(res.isError).toBeFalsy();
    expect(calls).toHaveLength(2);
    expect((calls[1]!.init.headers as Record<string, string>).api_key).toBeUndefined();
    const content = res.content as Array<{ type: string; resource?: { blob?: string; mimeType?: string; uri?: string } }>;
    expect(content[1]?.type).toBe("resource");
    expect(content[1]?.resource?.mimeType).toBe("application/xml");
    expect(content[1]?.resource?.blob).toBe(xml.toString("base64"));
    expect(content[1]?.resource?.uri).toContain("doklado://invoice/inv-1/");
  });
});

describe("e-invoice attachment upload", () => {
  it("runs the 3-step upload flow without sending api_key to the signed URL", async () => {
    const { client, calls } = recordingClient(WRITE_ENV, (url, init) => {
      if (url.endsWith("/upload-url")) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              uploadUrl: "https://storage.googleapis.com/tmp/priloha.pdf",
              uploadPath: "uploads/priloha.pdf",
              bucket: "temporary-bucket",
            },
          }),
          { status: 200 },
        );
      }
      if (init.method === "PUT") return new Response("", { status: 200 });
      return new Response(JSON.stringify({ success: true, data: { attached: true } }), { status: 200 });
    });
    const mcp = await connect(client, WRITE_ENV);
    const res = await mcp.callTool({
      name: "doklado_einvoice_attachment_add",
      arguments: {
        organizationId: "org-internal",
        documentId: "draft-1",
        fileName: "priloha.pdf",
        fileBase64: Buffer.from("%PDF").toString("base64"),
        contentType: "application/pdf",
      },
    });
    expect(res.isError).toBeFalsy();
    expect(calls.map((c) => c.init.method)).toEqual(["POST", "PUT", "POST"]);
    expect(calls[0]!.url).toContain("/v2/documents/invoice-attachments/upload-url");
    expect(calls[1]!.url).toBe("https://storage.googleapis.com/tmp/priloha.pdf");
    expect((calls[1]!.init.headers as Record<string, string>).api_key).toBeUndefined();
    expect(calls[2]!.url).toContain("/v2/documents/invoice-attachments/add");
    expect(JSON.parse(String(calls[2]!.init.body))).toEqual({
      data: {
        organizationId: "org-internal",
        documentId: "draft-1",
        bucket: "temporary-bucket",
        fileNames: ["uploads/priloha.pdf"],
      },
    });
  });
});
