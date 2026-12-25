import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MAX_UPLOAD_BYTES } from "../config.js";
import { DokladoConfigError } from "../errors.js";
import { defineDestructiveTool, defineReadTool, defineWriteTool, type ToolDefinition } from "./types.js";
import {
  accountingSettingsSchema,
  asRecord,
  confirmFlag,
  customerSchema,
  decodeBase64File,
  includeFilesFlag,
  invoiceCreationModeEnum,
  invoiceItemSchema,
  invoiceTypeEnum,
  invoiceUpdateCustomerSchema,
  languageEnum,
  optionalConfirmFlag,
  organizationIdEither,
  organizationIdIco,
  organizationIdInternal,
  paymentTypeEnum,
  pickDefined,
  requireConfirm,
  taxCategoryEnum,
  unwrapData,
} from "./common.js";
import { formatAttachmentsResult } from "./documents.js";

const invoiceIssueKeys = [
  "organizationId",
  "type",
  "issueDate",
  "dueDate",
  "deliveryDate",
  "taxPointDate",
  "number",
  "originalNumber",
  "emailRecipients",
  "orderReference",
  "deliveryNoteNumber",
  "customerReference",
  "telephoneNumber",
  "email",
  "website",
  "reverseCharge",
  "accountingSettings",
  "taxCategoryCode",
  "customVatReverseChargeText",
  "items",
  "customer",
  "paymentInfo",
  "note",
  "noteAboveItems",
  "language",
  "currency",
  "paid",
  "ossSettings",
  "paymentType",
  "discount",
  "internalNote",
  "servesAsDeliveryNote",
  "invoiceCreationMode",
] as const;

const invoiceUpdateKeys = [
  "documentId",
  "organizationId",
  "issueDate",
  "dueDate",
  "deliveryDate",
  "number",
  "originalNumber",
  "telephoneNumber",
  "email",
  "website",
  "reverseCharge",
  "accountingSettings",
  "items",
  "customer",
  "paymentInfo",
  "note",
  "noteAboveItems",
  "language",
  "currency",
  "paid",
  "ossSettings",
  "paymentType",
  "discount",
  "internalNote",
  "servesAsDeliveryNote",
  "taxCategoryCode",
  "customVatReverseChargeText",
] as const;

function extractPdfBase64(payload: unknown): { pdf: string; contentType: string } {
  const data = unwrapData(payload);
  const rec = asRecord(data) ?? asRecord(payload);
  if (!rec) throw new DokladoConfigError("Invoice PDF response was empty or not a JSON object.");
  const nested = asRecord(rec.data);
  const candidates = [rec.data, nested?.data, rec.pdf, nested?.pdf];
  let pdf = "";
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim()) {
      pdf = candidate.replace(/\s+/g, "");
      break;
    }
  }
  if (!pdf) {
    throw new DokladoConfigError("Invoice PDF response did not include a base64 PDF payload.");
  }
  const contentType =
    (typeof rec["Content-Type"] === "string" && rec["Content-Type"]) ||
    (typeof nested?.["Content-Type"] === "string" && nested["Content-Type"]) ||
    "application/pdf";
  return { pdf, contentType };
}

export function formatInvoicePdfResult(result: unknown, args: Record<string, unknown>): CallToolResult {
  const rec = asRecord(result);
  const pdf = typeof rec?.pdf === "string" ? rec.pdf : extractPdfBase64(result).pdf;
  const documentId =
    (typeof rec?.documentId === "string" && rec.documentId) ||
    (typeof args.documentId === "string" && args.documentId) ||
    (typeof args.deliveryId === "string" && args.deliveryId) ||
    "invoice";
  const bytes = Buffer.from(pdf, "base64").byteLength;
  return {
    content: [
      {
        type: "text",
        text: `Invoice ${documentId} PDF (${bytes} bytes). The file is attached as an embedded application/pdf resource.`,
      },
      {
        type: "resource",
        resource: {
          uri: `doklado://invoice/${documentId}.pdf`,
          mimeType: "application/pdf",
          blob: pdf,
        },
      },
    ],
  };
}

async function downloadInvoiceAttachments(
  client: Parameters<ToolDefinition["handler"]>[1],
  payload: unknown,
  includeFiles: unknown,
  documentId: string,
): Promise<unknown> {
  if (includeFiles !== true) return payload;
  const data = unwrapData(payload);
  const rows = Array.isArray(data) ? data : [];
  const files = [];
  for (const [index, row] of rows.entries()) {
    const rec = asRecord(row);
    const downloadUrl = typeof rec?.downloadUrl === "string" ? rec.downloadUrl : undefined;
    if (!downloadUrl) continue;
    const downloaded = await client.download(downloadUrl, typeof rec?.fileName === "string" ? rec.fileName : undefined);
    const fileName = (typeof rec?.fileName === "string" && rec.fileName) || `invoice-attachment-${index + 1}`;
    const lower = fileName.toLowerCase();
    const mimeType = lower.endsWith(".xml")
      ? "application/xml"
      : lower.endsWith(".pdf")
        ? "application/pdf"
        : downloaded.mimeType;
    files.push({
      uri: `doklado://invoice/${documentId}/${encodeURIComponent(fileName)}`,
      mimeType,
      blob: downloaded.bytes.toString("base64"),
      fileName,
    });
  }
  return { payload, files };
}

const invoiceWriteFields = {
  issueDate: z.string().nullable().optional(),
  dueDate: z.string().nullable().optional(),
  deliveryDate: z.string().nullable().optional(),
  taxPointDate: z.string().nullable().optional(),
  number: z.string().nullable().optional(),
  originalNumber: z.string().nullable().optional(),
  emailRecipients: z.array(z.string()).optional(),
  orderReference: z.string().nullable().optional(),
  deliveryNoteNumber: z.string().nullable().optional(),
  customerReference: z.string().nullable().optional(),
  telephoneNumber: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  website: z.string().nullable().optional(),
  reverseCharge: z.boolean().nullable().optional(),
  accountingSettings: accountingSettingsSchema,
  taxCategoryCode: taxCategoryEnum.nullable().optional(),
  customVatReverseChargeText: z.string().max(200).nullable().optional(),
  paymentInfo: z
    .object({
      iban: z.string().nullable().optional(),
      variableSymbol: z.string().nullable().optional(),
    })
    .optional(),
  note: z.string().nullable().optional(),
  noteAboveItems: z.string().nullable().optional(),
  language: languageEnum.nullable().optional(),
  currency: z.string().nullable().optional(),
  paid: z.boolean().nullable().optional(),
  ossSettings: z.record(z.string(), z.unknown()).nullable().optional(),
  paymentType: paymentTypeEnum.nullable().optional(),
  discount: z.object({ discountPercent: z.number() }).nullable().optional(),
  internalNote: z.string().max(200).nullable().optional(),
  servesAsDeliveryNote: z.boolean().nullable().optional(),
};

export const invoiceTools: ToolDefinition[] = [
  defineReadTool({
    name: "doklado_invoice_pdf",
    title: "Get invoice PDF",
    description:
      "Returns an issued invoice PDF (POST /v1/documents/get-invoice-pdf). organizationId accepts either the company identification number (IČO) or the internal Doklado organization id. Provide documentId or deliveryId. The tool returns a short text summary plus the PDF as an MCP embedded resource (uri doklado://invoice/<id>.pdf, mimeType application/pdf).",
    endpoint: "POST /v1/documents/get-invoice-pdf",
    inputSchema: {
      organizationId: organizationIdEither(),
      documentId: z.string().nullable().optional().describe("Invoice document id."),
      deliveryId: z.string().nullable().optional().describe("Delivery id from invoice-send, alternative to documentId."),
    },
    handler: async (args, client) => {
      if (!args.documentId && !args.deliveryId) {
        throw new DokladoConfigError("Provide documentId or deliveryId.");
      }
      const payload = await client.post(
        "/v1/documents/get-invoice-pdf",
        pickDefined(args, ["organizationId", "documentId", "deliveryId"]),
      );
      const { pdf } = extractPdfBase64(payload);
      return {
        documentId: args.documentId ?? args.deliveryId,
        pdf,
        payload,
      };
    },
    formatResult: formatInvoicePdfResult,
  }),
  defineReadTool({
    name: "doklado_invoice_attachments",
    title: "Get invoice attachments",
    description:
      "Lists downloadable attachments of an issued invoice (POST /v2/documents/invoice-attachments/get). organizationId expects the internal Doklado organization id (not the IČO). attachmentType peppol_document returns only the stored Peppol BIS 3.0 XML. Set includeFiles: true to download attachments / Peppol XML (HTTPS, 20 MiB cap, no api_key) as MCP embedded resources.",
    endpoint: "POST /v2/documents/invoice-attachments/get",
    inputSchema: {
      organizationId: organizationIdInternal(),
      documentId: z.string().min(1).describe("Expense document id of the invoice."),
      attachmentType: z
        .enum(["received_invoice_payment", "issued_invoice_payment", "peppol_document", "peppol_business_response"])
        .nullable()
        .optional(),
      includeFiles: includeFilesFlag,
    },
    handler: async (args, client) => {
      const payload = await client.post(
        "/v2/documents/invoice-attachments/get",
        pickDefined(args, ["organizationId", "documentId", "attachmentType"]),
      );
      return downloadInvoiceAttachments(client, payload, args.includeFiles, String(args.documentId));
    },
    formatResult: formatAttachmentsResult,
  }),
  defineReadTool({
    name: "doklado_einvoice_send_status",
    title: "Get Peppol delivery status",
    description:
      "Returns Peppol delivery status for a send (POST /v2/documents/invoice-send-status). deliveryId is the identifier returned by invoice-issue (EINVOICE_FINALIZE_AND_SEND) or invoice-send. This endpoint does not take organizationId.",
    endpoint: "POST /v2/documents/invoice-send-status",
    inputSchema: {
      deliveryId: z.string().min(1).describe("Delivery id returned by invoice-issue or invoice-send."),
    },
    handler: (args, client) => client.post("/v2/documents/invoice-send-status", { deliveryId: args.deliveryId }),
  }),
  defineWriteTool({
    name: "doklado_invoice_issue",
    title: "Issue invoice",
    description:
      "Issues a new invoice (POST /v2/documents/invoice-issue). organizationId expects the internal Doklado organization id (not the IČO). When invoiceCreationMode is omitted, it is left out of the request so Doklado organization defaults decide. EINVOICE_DRAFT creates a Peppol draft. EINVOICE_FINALIZE_AND_SEND drafts, finalizes and sends over Peppol and requires ALLOW_DESTRUCTIVE plus confirm: true. Non-empty emailRecipients also require confirm: true. Required: type, items, customer.",
    endpoint: "POST /v2/documents/invoice-issue",
    inputSchema: {
      organizationId: organizationIdInternal(),
      type: invoiceTypeEnum,
      items: z.array(invoiceItemSchema).min(1),
      customer: customerSchema,
      invoiceCreationMode: invoiceCreationModeEnum
        .optional()
        .describe("Optional. When omitted, Doklado organization defaults decide. PDF, EINVOICE_DRAFT or EINVOICE_FINALIZE_AND_SEND."),
      confirm: optionalConfirmFlag,
      ...invoiceWriteFields,
    },
    handler: (args, client) => {
      if (args.invoiceCreationMode === "EINVOICE_FINALIZE_AND_SEND") {
        if (!client.isDestructiveAllowed()) {
          throw new DokladoConfigError(
            "Refusing doklado_invoice_issue with EINVOICE_FINALIZE_AND_SEND: destructive mode is not enabled. Set DOKLADO_ALLOW_DESTRUCTIVE together with DOKLADO_ALLOW_WRITE.",
          );
        }
        requireConfirm(args, "doklado_invoice_issue (EINVOICE_FINALIZE_AND_SEND)");
      }
      if (Array.isArray(args.emailRecipients) && args.emailRecipients.length > 0) {
        requireConfirm(args, "doklado_invoice_issue (emailRecipients)");
      }
      return client.post("/v2/documents/invoice-issue", pickDefined(args, invoiceIssueKeys));
    },
  }),
  defineWriteTool({
    name: "doklado_invoice_update",
    title: "Update issued invoice",
    description:
      "Updates an issued invoice created through the public API (POST /v1/documents/issued-invoice-update). organizationId expects the company identification number (IČO) according to the swagger schema (Ico of organization). A Peppol invoice that already reached sent_to_receiver_ap is immutable except accountingSettings.",
    endpoint: "POST /v1/documents/issued-invoice-update",
    annotations: { idempotentHint: true },
    inputSchema: {
      documentId: z.string().min(1),
      organizationId: organizationIdIco("Swagger: Ico of organization."),
      items: z.array(invoiceItemSchema).nullable().optional(),
      customer: invoiceUpdateCustomerSchema.nullable().optional(),
      ...invoiceWriteFields,
    },
    handler: (args, client) => client.post("/v1/documents/issued-invoice-update", pickDefined(args, invoiceUpdateKeys)),
  }),
  defineWriteTool({
    name: "doklado_invoice_send_email",
    title: "Send invoice by email",
    description:
      "Generates a PDF and emails the invoice to external recipients (POST /v1/documents/send-invoice-by-email). organizationId expects the company identification number (IČO). Requires confirm: true because this sends email outside the organization.",
    endpoint: "POST /v1/documents/send-invoice-by-email",
    inputSchema: {
      organizationId: organizationIdIco("Swagger: Ico of organization."),
      documentId: z.string().min(1),
      recipients: z
        .array(z.object({ email: z.string().email(), name: z.string().nullable().optional() }))
        .min(1),
      subject: z.string().nullable().optional(),
      message: z.string().nullable().optional(),
      cc: z.array(z.object({ email: z.string().email(), name: z.string().nullable().optional() })).optional(),
      bcc: z.array(z.object({ email: z.string().email(), name: z.string().nullable().optional() })).optional(),
      template: z.string().nullable().optional(),
      confirm: confirmFlag,
    },
    handler: (args, client) => {
      requireConfirm(args, "doklado_invoice_send_email");
      return client.post(
        "/v1/documents/send-invoice-by-email",
        pickDefined(args, ["organizationId", "documentId", "recipients", "subject", "message", "cc", "bcc", "template"]),
      );
    },
  }),
  defineWriteTool({
    name: "doklado_einvoice_finalize",
    title: "Finalize e-invoice draft",
    description:
      "Finalizes a Peppol e-invoice draft: assigns the invoice number, stores Peppol BIS 3.0 XML and makes the invoice exportable (POST /v2/documents/invoice-finalize). organizationId expects the internal Doklado organization id (not the IČO).",
    endpoint: "POST /v2/documents/invoice-finalize",
    inputSchema: {
      organizationId: organizationIdInternal(),
      documentId: z.string().min(1).describe("Expense document id of the Peppol DRAFT."),
      invoiceNumber: z.string().nullable().optional(),
      variableSymbol: z.string().nullable().optional(),
      includeAllAttachments: z.boolean().nullable().optional(),
    },
    handler: (args, client) =>
      client.post(
        "/v2/documents/invoice-finalize",
        pickDefined(args, ["organizationId", "documentId", "invoiceNumber", "variableSymbol", "includeAllAttachments"]),
      ),
  }),
  defineWriteTool({
    name: "doklado_einvoice_attachment_add",
    title: "Add e-invoice attachment",
    description:
      "Adds one attachment to an e-invoice draft or finalized invoice. Orchestrates POST /v2/documents/invoice-attachments/upload-url, HTTP PUT of the file to the signed GCS URL without api_key, then POST /v2/documents/invoice-attachments/add. organizationId expects the internal Doklado organization id (not the IČO). Maximum decoded file size is 10 MB. Provide documentId (preferred) or organizationFileId.",
    endpoint: "POST /v2/documents/invoice-attachments/upload-url + PUT uploadUrl + POST /v2/documents/invoice-attachments/add",
    inputSchema: {
      organizationId: organizationIdInternal(),
      documentId: z.string().optional().describe("Expense document id (preferred)."),
      organizationFileId: z.string().optional().describe("Used when documentId is absent."),
      fileName: z.string().min(1).describe("Original file name including extension."),
      fileBase64: z.string().min(1).describe("Base64-encoded file content. Maximum decoded size is 10 MB."),
      contentType: z.string().optional().describe("MIME type for the signed PUT. Defaults to application/octet-stream."),
    },
    handler: async (args, client) => {
      if (!args.documentId && !args.organizationFileId) {
        throw new DokladoConfigError("Provide documentId or organizationFileId.");
      }
      const bytes = decodeBase64File(String(args.fileBase64));
      if (bytes.byteLength > MAX_UPLOAD_BYTES) {
        throw new DokladoConfigError("Decoded file exceeds the 10 MB attachment limit.");
      }

      const uploadMeta = await client.post<Record<string, unknown>>(
        "/v2/documents/invoice-attachments/upload-url",
        pickDefined(args, ["organizationId", "documentId", "organizationFileId", "fileName"]),
      );
      const data = asRecord(unwrapData(uploadMeta)) ?? {};
      const uploadUrl = typeof data.uploadUrl === "string" ? data.uploadUrl : "";
      const uploadPath = typeof data.uploadPath === "string" ? data.uploadPath : "";
      const bucket = typeof data.bucket === "string" ? data.bucket : undefined;
      if (!uploadUrl || !uploadPath) {
        throw new DokladoConfigError("Upload-url response did not include uploadUrl and uploadPath.");
      }

      await client.putSignedUpload(uploadUrl, bytes, typeof args.contentType === "string" ? args.contentType : "application/octet-stream");

      const added = await client.post("/v2/documents/invoice-attachments/add", {
        organizationId: args.organizationId,
        ...pickDefined(args, ["documentId", "organizationFileId"]),
        ...(bucket ? { bucket } : {}),
        fileNames: [uploadPath],
      });

      return {
        upload: { uploadPath, bucket, expiresAt: data.expiresAt, maxSizeBytes: data.maxSizeBytes },
        added,
      };
    },
  }),
  defineDestructiveTool({
    name: "doklado_einvoice_send",
    title: "Send e-invoice over Peppol",
    description:
      "Sends a finalized e-invoice over the Peppol network (POST /v2/documents/invoice-send). organizationId expects the internal Doklado organization id (not the IČO). This is irreversible delivery to an external recipient, so it is destructive and requires confirm: true. On success the response contains deliveryId for doklado_einvoice_send_status.",
    endpoint: "POST /v2/documents/invoice-send",
    inputSchema: {
      organizationId: organizationIdInternal(),
      documentId: z.string().min(1).describe("Expense document id of the invoice to send over Peppol."),
      confirm: confirmFlag,
    },
    handler: (args, client) => {
      requireConfirm(args, "doklado_einvoice_send");
      return client.post("/v2/documents/invoice-send", {
        organizationId: args.organizationId,
        documentId: args.documentId,
      });
    },
  }),
];
