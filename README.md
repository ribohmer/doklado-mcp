# doklado-mcp

This is an unofficial community MCP connector maintained by [RBH Technology](https://www.rbh.sk) (GitHub [@ribohmer](https://github.com/ribohmer)). It is not affiliated with or endorsed by Doklado.

MCP server for the [Doklado Public API](https://docs.doklado.sk/doklado-public-api) (OpenAPI 2025.2.18), written in TypeScript (Node.js, ESM). It is built for Grok Bot / Cursor Marketplace as well as direct accounting and invoicing workflows.

Two transports are supported:

- **Remote HTTPS** (`https://doklado-mcp.rbh.sk/mcp`) — stateless Streamable HTTP, zero key storage, Marketplace-ready.
- **Local stdio** — the original process transport for desktop MCP clients.

**Default mode is read-only.** Write tools register only when writes are enabled (`DOKLADO_ALLOW_WRITE=1` / `true` / `yes` / `on` for stdio, or `X-Doklado-Allow-Write` for remote HTTPS). Destructive tools register only when writes are enabled **and** destructive access is enabled (`DOKLADO_ALLOW_DESTRUCTIVE` or `X-Doklado-Allow-Destructive`). Every destructive tool also requires `confirm: true` on the call. `doklado_invoice_send_email` also requires `confirm: true` because it emails external recipients. `doklado_invoice_issue` requires `confirm: true` when `emailRecipients` is non-empty, and requires both destructive mode and `confirm: true` for `EINVOICE_FINALIZE_AND_SEND`.

## Requirements

- Node.js >= 20

## Install and build

```bash
npm install
npm run build
npm test
npm run smoke   # builds and runs a real stdio handshake (initialize + tools/list)
```

## Obtaining a Doklado API key

Follow these steps to create the API key used by this connector. Official docs: [Doklado Public API](https://docs.doklado.sk/doklado-public-api).

1. Sign in to [Doklado](https://www.doklado.sk).
2. Open **Prehľad účtu**.
3. Open **API prepojenia**.
4. Click **+ Nové API prepojenie**.
5. Click **Vygenerovať nové prepojenie** and copy the generated key into `DOKLADO_API_KEY`.

Treat the key as a password. Bank-transaction tools require an API key that is bound to a specific organization.

## Configuration

| Variable | Required | Description |
|---|---|---|
| `DOKLADO_API_KEY` | yes, for API tools | API key generated in Doklado |
| `DOKLADO_ALLOW_WRITE` | no | Set to `1`, `true`, `yes` or `on` to register write tools. Unset by default. |
| `DOKLADO_ALLOW_DESTRUCTIVE` | no | Set to `1`, `true`, `yes` or `on` to register destructive tools. Also requires `DOKLADO_ALLOW_WRITE`. Unset by default. |
| `DOKLADO_ENV` | no | `production` (default) or `sandbox`. |
| `DOKLADO_API_BASE_URL` | no | Optional server-side API origin. Must be `https://`. Never taken from request headers. |

Production base URL: `https://api-gateway-prod-europe-west-1-7epuecvu.ew.gateway.dev`  
Sandbox base URL: `https://doklado-einvoice-sandbox-cga5r5w8.ew.gateway.dev`

Credentials are resolved lazily: the server starts and lists tools even without them, and a tool that needs them fails with a clear error when called.

### Local stdio

```bash
npm run build
npm start
```

MCP client config:

```json
{
  "mcpServers": {
    "doklado": {
      "command": "node",
      "args": ["/absolute/path/to/doklado-mcp/dist/index.js"],
      "env": {
        "DOKLADO_API_KEY": "..."
      }
    }
  }
}
```

To enable writes, add `"DOKLADO_ALLOW_WRITE": "1"`. To also enable partner delete and Peppol send, add `"DOKLADO_ALLOW_DESTRUCTIVE": "1"` as well.

### Remote HTTPS (Streamable HTTP)

The hosted Marketplace endpoint is `https://doklado-mcp.rbh.sk/mcp`. Each request is independent: credentials are read from HTTP headers and are never stored, cached, or logged.

| Header | Required | Description |
|---|---|---|
| `X-Doklado-API-Key` | for API tools | Same value as `DOKLADO_API_KEY` |
| `X-Doklado-Allow-Write` | no | `1` / `true` / `yes` / `on` enables write tools |
| `X-Doklado-Allow-Destructive` | no | together with allow-write enables destructive tools |

`initialize` and `tools/list` succeed without credentials so a client can inspect tools during setup. Authenticated tool calls without headers return a clear missing-credentials error. The API base URL is never taken from request headers.

Run the same server locally:

```bash
npm run build
HOST=0.0.0.0 PORT=8080 npm run start:http
```

`GET /health` returns `{ "status": "ok", "service": "doklado-mcp", "version": "0.1.0" }`. Request bodies may be up to 20 MiB so a 10 MB base64 file upload fits.

Marketplace / Grok Bot plugin config lives in `.cursor-plugin/plugin.json` and `mcp.json`.

## Safety

- Leave both allow flags unset on a production account unless you intend to change it.
- Destructive tools (`doklado_partners_delete`, `doklado_einvoice_send`) refuse to run unless `confirm` is `true`. The refusal happens before any HTTP request.
- `doklado_invoice_send_email` also requires `confirm: true`.
- `doklado_invoice_issue` does not default `invoiceCreationMode`. When the caller omits it, the field is left out of the Doklado request so organization defaults decide.
- `doklado_invoice_issue` with non-empty `emailRecipients` requires `confirm: true`.
- `doklado_invoice_issue` with `invoiceCreationMode: "EINVOICE_FINALIZE_AND_SEND"` requires `DOKLADO_ALLOW_DESTRUCTIVE` and `confirm: true`.
- Write and destructive calls are never retried automatically. The Doklado API has no idempotency key.
- Unit tests mock `fetch`. Do not point write or destructive tools at a live production account while developing.

## Authentication

Verified from the official OpenAPI specification (`https://api-doc.doklado.sk/swagger.json`, version 2025.2.18):

- Authentication header: `api_key: <key>` (no `Bearer` prefix, no `Authorization` header).
- Every operation is `POST` with JSON body `{ "data": { ... } }`.
- Application errors are often returned as HTTP 200 with `{ "success": false, "code": "...", "data": { "reason": "..." } }`. This client checks both HTTP status and the JSON `success` flag.
- Attachment `downloadUrl` values and signed GCS upload URLs are fetched without the `api_key` header. Downloads must be HTTPS and are capped at 20 MiB.

## organizationId

Doklado is inconsistent about `organizationId`. Each tool description states which identifier the swagger schema documents:

| Identifier | Tools |
|---|---|
| Company IČO | `doklado_documents_list`, `doklado_unprocessed_documents_list`, `doklado_unprocessed_document_upload`, `doklado_invoice_update`, `doklado_invoice_send_email`, `doklado_organization_members_list`, `doklado_organization_update`, `doklado_organization_assign_member`, `doklado_partners_upsert`, `doklado_partners_delete`, `doklado_accounting_settings_import`, `doklado_accounting_settings_sync` |
| Internal Doklado organization id | `doklado_document_approval_change`, `doklado_invoice_issue`, `doklado_invoice_attachments`, `doklado_einvoice_finalize`, `doklado_einvoice_attachment_add`, `doklado_einvoice_send` |
| Either IČO or internal id | `doklado_invoice_pdf` |
| Not used (document id or API-key-bound organization) | `doklado_document_get`, `doklado_document_changes`, `doklado_document_attachments`, `doklado_einvoice_send_status`, `doklado_documents_set_exported`, `doklado_bank_transactions_list`, `doklado_bank_balances` |

`doklado_organizations_list` is the starting point for discovering organizations. The swagger `PublicOrganization.organizationId` field is labelled IČO; v2 invoicing tools still require the internal Doklado organization id documented on those endpoints.

## Tools

Default registration is **12 read-only tools**. Enabling writes adds 14 write tools (**26** total). Enabling writes and destructive access adds 2 destructive tools (**28** total). The four deprecated endpoints (`/v1/documents`, `/v1/documents/setExported`, `/v1/organization/accounting-settings/import`, `/v1/documents/getAttachments`) are not exposed.

### Read (always registered) — 12 tools

| Tool | Endpoint |
|---|---|
| `doklado_organizations_list` | `POST /v3/organization/manage/list` |
| `doklado_organization_members_list` | `POST /v3/organization/manage/list-members` |
| `doklado_documents_list` | `POST /v2/documents` |
| `doklado_document_get` | `POST /v2/documents/get` |
| `doklado_document_changes` | `POST /v2/documents/changes` |
| `doklado_unprocessed_documents_list` | `POST /v1/unprocessed-documents` |
| `doklado_document_attachments` | `POST /v2/documents/attachments/get` (optional `includeFiles: true`) |
| `doklado_invoice_pdf` | `POST /v1/documents/get-invoice-pdf` (embedded PDF resource + short text summary) |
| `doklado_invoice_attachments` | `POST /v2/documents/invoice-attachments/get` (optional `includeFiles: true`, including Peppol BIS 3.0 XML) |
| `doklado_einvoice_send_status` | `POST /v2/documents/invoice-send-status` |
| `doklado_bank_transactions_list` | `POST /v1/organization/bank-transactions` |
| `doklado_bank_balances` | `POST /v1/organization/bank-transactions` with `limit: 0` |

Read tools are annotated `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: true`.

`doklado_invoice_pdf` returns a short text summary plus the PDF as an MCP embedded resource (`type: "resource"`, `uri: doklado://invoice/<id>.pdf`, `mimeType: application/pdf`). The base64 payload stays in the resource blob so it is not stuffed into the model text context.

### Write (`DOKLADO_ALLOW_WRITE=1`) — 14 tools

| Tool | Endpoint |
|---|---|
| `doklado_documents_set_exported` | `POST /v2/documents/setExported` |
| `doklado_document_approval_change` | `POST /v1/documents/approval/change` |
| `doklado_unprocessed_document_upload` | `POST /v3/unprocessed-documents/upload` |
| `doklado_invoice_issue` | `POST /v2/documents/invoice-issue` (omitted `invoiceCreationMode` is not sent; `emailRecipients` needs `confirm: true`; `EINVOICE_FINALIZE_AND_SEND` needs destructive mode and `confirm: true`) |
| `doklado_invoice_update` | `POST /v1/documents/issued-invoice-update` |
| `doklado_invoice_send_email` | `POST /v1/documents/send-invoice-by-email` (requires `confirm: true`) |
| `doklado_einvoice_finalize` | `POST /v2/documents/invoice-finalize` |
| `doklado_einvoice_attachment_add` | upload-url → signed PUT → add |
| `doklado_organization_create` | `POST /v3/organization/manage/create` |
| `doklado_organization_update` | `POST /v3/organization/manage/update` |
| `doklado_organization_assign_member` | `POST /v3/organization/manage/assign-member` |
| `doklado_partners_upsert` | `POST /v3/organization/manage/partner/upsert` |
| `doklado_accounting_settings_import` | `POST /v2/organization/accounting-settings/import` |
| `doklado_accounting_settings_sync` | `POST /v3/organization/manage/accounting-settings/sync` |

Write tools are annotated `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`.

### Destructive (`DOKLADO_ALLOW_WRITE=1` and `DOKLADO_ALLOW_DESTRUCTIVE=1`) — 2 tools

| Tool | Endpoint |
|---|---|
| `doklado_partners_delete` | `POST /v3/organization/manage/partner/delete` |
| `doklado_einvoice_send` | `POST /v2/documents/invoice-send` |

Destructive tools are annotated `readOnlyHint: false`, `destructiveHint: true`. Each requires `confirm: true`.

## Project layout

```
src/
  index.ts          stdio entrypoint
  http.ts           stateless Streamable HTTP entrypoint
  server.ts         MCP server, tool registration, error mapping
  client.ts         DokladoClient, api_key auth, { data } wrapper, downloads
  config.ts         base URL, env flags, size limits
  errors.ts         DokladoApiError, DokladoConfigError
  tools/
    types.ts        ToolDefinition, risk tiers, annotations
    registry.ts     tool list + tier gating policy
    common.ts       shared zod fragments, confirm gate
    organizations.ts
    documents.ts
    invoices.ts
    banking.ts
tests/              unit tests (vitest, mocked fetch, in-memory MCP transport)
scripts/            stdio smoke test
```

## Risk tiers

`selectTools()` registers a tool only when its tier is enabled, so disabled tools are invisible in `tools/list` and cannot be called. Destructive tools additionally require writes to be enabled, and every destructive handler refuses the call unless `confirm` is `true`.

## License

MIT © 2026 RBH Technology. See [LICENSE](LICENSE).
