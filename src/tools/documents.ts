import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { DokladoConfigError } from "../errors.js";
import { MAX_UPLOAD_BYTES } from "../config.js";
import { defineReadTool, defineWriteTool, type ToolDefinition } from "./types.js";
import {
  asArray,
  asRecord,
  decodeBase64File,
  includeFilesFlag,
  organizationIdIco,
  organizationIdInternal,
  pickDefined,
  unwrapData,
} from "./common.js";

const approvalStatusEnum = z.enum(["default", "rejected", "approved", "returned"]);

interface AttachmentMeta {
  documentId?: string;
  downloadUrl: string;
  fileName?: string;
  fileType?: string;
  mimeType?: string;
}

function collectAttachments(payload: unknown): AttachmentMeta[] {
  const data = unwrapData(payload);
  const rows = Array.isArray(data) ? data : asArray(asRecord(data)?.attachments ?? asRecord(data)?.documents);
  const out: AttachmentMeta[] = [];
  for (const row of rows) {
    const rec = asRecord(row);
    if (!rec) continue;
    const downloadUrl = typeof rec.downloadUrl === "string" ? rec.downloadUrl : undefined;
    if (!downloadUrl) continue;
    out.push({
      documentId: typeof rec.documentId === "string" ? rec.documentId : undefined,
      downloadUrl,
      fileName: typeof rec.fileName === "string" ? rec.fileName : undefined,
      fileType: typeof rec.fileType === "string" ? rec.fileType : undefined,
    });
  }
  return out;
}

function mimeFromName(fileName: string | undefined, fallback: string): string {
  const name = (fileName ?? "").toLowerCase();
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".xml")) return "application/xml";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".zip")) return "application/zip";
  return fallback;
}

export function formatAttachmentsResult(result: unknown, args: Record<string, unknown>): CallToolResult {
  const rec = asRecord(result);
  const payload = rec && "payload" in rec ? rec.payload : result;
  const files = rec && Array.isArray(rec.files) ? rec.files : [];
  const summary = {
    attachments: collectAttachments(payload).map(({ downloadUrl, ...rest }) => ({ ...rest, downloadUrl })),
    downloaded: files.length,
  };
  const content: CallToolResult["content"] = [
    {
      type: "text",
      text:
        files.length > 0
          ? `${files.length} attachment(s) downloaded and attached as embedded resources.\n${JSON.stringify(summary, null, 2)}`
          : JSON.stringify(payload ?? null, null, 2),
    },
  ];
  for (const file of files) {
    const f = asRecord(file);
    if (!f || typeof f.blob !== "string" || typeof f.uri !== "string") continue;
    content.push({
      type: "resource",
      resource: {
        uri: f.uri,
        mimeType: typeof f.mimeType === "string" ? f.mimeType : "application/octet-stream",
        blob: f.blob,
      },
    });
  }
  void args;
  return { content };
}

async function maybeDownload(
  client: Parameters<ToolDefinition["handler"]>[1],
  payload: unknown,
  includeFiles: unknown,
  uriPrefix: string,
): Promise<unknown> {
  if (includeFiles !== true) return payload;
  const attachments = collectAttachments(payload);
  const files = [];
  for (const [index, attachment] of attachments.entries()) {
    const downloaded = await client.download(attachment.downloadUrl, attachment.fileName);
    const fileName = attachment.fileName || `attachment-${index + 1}`;
    files.push({
      uri: `${uriPrefix}/${encodeURIComponent(fileName)}`,
      mimeType: mimeFromName(fileName, downloaded.mimeType),
      blob: downloaded.bytes.toString("base64"),
      fileName,
      bytes: downloaded.bytes.byteLength,
    });
  }
  return { payload, files };
}

export const documentTools: ToolDefinition[] = [
  defineReadTool({
    name: "doklado_documents_list",
    title: "List documents",
    description:
      "Lists processed documents for a date range (POST /v2/documents). organizationId expects the company identification number (IČO), not the internal Doklado organization id. Supports export/approval filters, resourceTypes, searchAfter pagination and identificationNumber of the counterparty.",
    endpoint: "POST /v2/documents",
    inputSchema: {
      organizationId: organizationIdIco(),
      isExported: z.boolean().nullable().optional(),
      dateFrom: z.string().nullable().optional().describe("ISO date-time. Export documents from this date."),
      dateTo: z.string().nullable().optional().describe("ISO date-time. Export documents until this date."),
      dateLastUpdated: z.string().nullable().optional(),
      orderBy: z.enum(["delivery_date", "issue_date", "creation_date"]).nullable().optional(),
      orderByDescending: z.boolean().nullable().optional(),
      resourceTypes: z.array(z.enum(["receipt", "invoice"])).nullable().optional(),
      resourceSubType: z.array(z.enum(["received_invoice", "issued_invoice"])).nullable().optional(),
      searchAfter: z.array(z.unknown()).nullable().optional(),
      dateType: z.enum(["create", "issue", "delivery", "due"]).nullable().optional(),
      continuationToken: z
        .string()
        .nullable()
        .optional()
        .describe("Deprecated pagination token. Prefer searchAfter."),
      approvalStatus: z.array(approvalStatusEnum).nullable().optional(),
      identificationNumber: z.string().nullable().optional().describe("Filter by counterparty IČO."),
    },
    handler: (args, client) =>
      client.post(
        "/v2/documents",
        pickDefined(args, [
          "organizationId",
          "isExported",
          "dateFrom",
          "dateTo",
          "dateLastUpdated",
          "orderBy",
          "orderByDescending",
          "resourceTypes",
          "resourceSubType",
          "searchAfter",
          "dateType",
          "continuationToken",
          "approvalStatus",
          "identificationNumber",
        ]),
      ),
  }),
  defineReadTool({
    name: "doklado_document_get",
    title: "Get document",
    description: "Returns a single processed document (receipt or invoice) by documentId (POST /v2/documents/get). This endpoint does not take organizationId.",
    endpoint: "POST /v2/documents/get",
    inputSchema: {
      documentId: z.string().min(1).describe("ID of the document to get."),
    },
    handler: (args, client) => client.post("/v2/documents/get", { documentId: args.documentId }),
  }),
  defineReadTool({
    name: "doklado_document_changes",
    title: "Get document changes",
    description: "Returns the change history for 1–10 documents (POST /v2/documents/changes). This endpoint does not take organizationId.",
    endpoint: "POST /v2/documents/changes",
    inputSchema: {
      documents: z
        .array(z.object({ documentId: z.string().min(1) }))
        .min(1)
        .max(10)
        .describe("Documents to get changes for (1–10)."),
    },
    handler: (args, client) => client.post("/v2/documents/changes", { documents: args.documents }),
  }),
  defineReadTool({
    name: "doklado_unprocessed_documents_list",
    title: "List unprocessed documents",
    description:
      "Lists unprocessed uploaded documents (POST /v1/unprocessed-documents). organizationId expects the company identification number (IČO), not the internal Doklado organization id. limit 0 returns only counts.",
    endpoint: "POST /v1/unprocessed-documents",
    inputSchema: {
      organizationId: organizationIdIco(),
      dateFrom: z.string().nullable().optional(),
      dateTo: z.string().nullable().optional(),
      dateLastUpdated: z.string().nullable().optional(),
      orderBy: z.enum(["delivery_date", "creation_date"]).nullable().optional(),
      orderByDescending: z.boolean().nullable().optional(),
      searchAfter: z.array(z.unknown()).nullable().optional(),
      dateType: z.enum(["create", "delivery"]).nullable().optional(),
      approvalStatus: z.array(approvalStatusEnum).nullable().optional(),
      limit: z.number().int().min(0).max(50).nullable().optional(),
    },
    handler: (args, client) =>
      client.post(
        "/v1/unprocessed-documents",
        pickDefined(args, [
          "organizationId",
          "dateFrom",
          "dateTo",
          "dateLastUpdated",
          "orderBy",
          "orderByDescending",
          "searchAfter",
          "dateType",
          "approvalStatus",
          "limit",
        ]),
      ),
  }),
  defineReadTool({
    name: "doklado_document_attachments",
    title: "Get document attachments",
    description:
      "Returns public download URLs for document attachments (POST /v2/documents/attachments/get). Each request item needs documentId and documentType (expense or unprocessed_document). This endpoint does not take organizationId. Set includeFiles: true to download the files (HTTPS, 20 MiB cap, no api_key) and return them as MCP embedded resources.",
    endpoint: "POST /v2/documents/attachments/get",
    inputSchema: {
      requestDocumentsAttachments: z
        .array(
          z.object({
            documentId: z.string().min(1),
            documentType: z.enum(["expense", "unprocessed_document"]),
          }),
        )
        .min(1),
      includeFiles: includeFilesFlag,
    },
    handler: async (args, client) => {
      const payload = await client.post("/v2/documents/attachments/get", {
        requestDocumentsAttachments: args.requestDocumentsAttachments,
      });
      return maybeDownload(client, payload, args.includeFiles, "doklado://attachment");
    },
    formatResult: formatAttachmentsResult,
  }),
  defineWriteTool({
    name: "doklado_documents_set_exported",
    title: "Set exported flag",
    description:
      "Marks documents as exported or records an export failure (POST /v2/documents/setExported). Each item needs documentId and status. This endpoint does not take organizationId.",
    endpoint: "POST /v2/documents/setExported",
    annotations: { idempotentHint: true },
    inputSchema: {
      documents: z
        .array(
          z.object({
            documentId: z.string().min(1),
            status: z.enum([
              "not_exported",
              "sync_with_acc_soft_failed",
              "sync_with_acc_soft_without_attachment",
              "sync_with_acc_soft_ok_attachment_failed",
              "sync_with_acc_soft",
            ]),
            accountingSoftwareInternalId: z.string().optional(),
            errors: z.array(z.string()).optional(),
          }),
        )
        .min(1),
    },
    handler: (args, client) => client.post("/v2/documents/setExported", { documents: args.documents }),
  }),
  defineWriteTool({
    name: "doklado_document_approval_change",
    title: "Change document approval status",
    description:
      "Changes single-level approval status of one document (POST /v1/documents/approval/change). organizationId expects the internal Doklado organization id (not the IČO). Identify the target with documentId (preferred) or organizationFileId. Multi-level approval organizations are rejected by the API.",
    endpoint: "POST /v1/documents/approval/change",
    inputSchema: {
      organizationId: organizationIdInternal(),
      documentId: z.string().optional().describe("Expense document id (preferred)."),
      organizationFileId: z.string().optional().describe("Organization file id, used when documentId is absent."),
      approvalStatus: approvalStatusEnum,
      comment: z.string().max(200).optional(),
    },
    handler: (args, client) => {
      if (!args.documentId && !args.organizationFileId) {
        throw new DokladoConfigError("Provide documentId or organizationFileId.");
      }
      return client.post(
        "/v1/documents/approval/change",
        pickDefined(args, ["organizationId", "documentId", "organizationFileId", "approvalStatus", "comment"]),
      );
    },
  }),
  defineWriteTool({
    name: "doklado_unprocessed_document_upload",
    title: "Upload unprocessed document",
    description:
      "Uploads one file as base64 into unprocessed documents (POST /v3/unprocessed-documents/upload). organizationId expects the organization identification number (IČO). Maximum decoded file size is 10 MB. Supported extensions: doc, docx, xls, xlsx, csv, odt, ods, txt, xml, zip, pdf, png, jpeg, jpg, heic.",
    endpoint: "POST /v3/unprocessed-documents/upload",
    inputSchema: {
      organizationId: organizationIdIco("The swagger text says: Organization identification number the file is uploaded into."),
      fileName: z.string().min(1).describe("Original file name including a supported extension."),
      fileBase64: z.string().min(1).describe("Base64-encoded file content. Maximum decoded size is 10 MB."),
      accountingSettings: z
        .object({
          numericCodeId: z.string().nullable().optional(),
          cashRegisterId: z.string().nullable().optional(),
          projectId: z.string().nullable().optional(),
          orderId: z.string().nullable().optional(),
          activityId: z.string().nullable().optional(),
          expenditureCenterId: z.string().nullable().optional(),
          accountingItemId: z.string().nullable().optional(),
          classificationVatId: z.string().nullable().optional(),
          accountingSoftwareAgendaId: z.string().nullable().optional(),
          debitAccountingAccountId: z.string().nullable().optional(),
        })
        .nullable()
        .optional(),
    },
    handler: (args, client) => {
      const bytes = decodeBase64File(String(args.fileBase64));
      if (bytes.byteLength > MAX_UPLOAD_BYTES) {
        throw new DokladoConfigError("Decoded file exceeds the 10 MB upload limit.");
      }
      return client.post(
        "/v3/unprocessed-documents/upload",
        pickDefined(args, ["organizationId", "fileName", "fileBase64", "accountingSettings"]),
      );
    },
  }),
];
