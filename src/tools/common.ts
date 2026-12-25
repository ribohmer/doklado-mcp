import { z } from "zod";
import { DokladoConfigError } from "../errors.js";

export const confirmFlag = z
  .literal(true)
  .describe("Must be true to execute this action. The call is refused otherwise.");

export const optionalConfirmFlag = z
  .literal(true)
  .optional()
  .describe("Must be true when this call emails recipients or sends an e-invoice over Peppol.");

/** Refuses a gated call unless `confirm` is exactly `true`. Does not perform I/O. */
export function requireConfirm(args: Record<string, unknown>, action: string): void {
  if (args.confirm !== true) {
    throw new DokladoConfigError(`Refusing ${action}: pass confirm: true to execute this operation.`);
  }
}

export function pickDefined(args: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (args[k] !== undefined) out[k] = args[k];
  return out;
}

export const includeFilesFlag = z
  .boolean()
  .optional()
  .describe("When true, download each attachment and return it as an MCP embedded resource.");

export const organizationIdIco = (extra = "") =>
  z
    .string()
    .min(1)
    .describe(
      `organizationId expects the company identification number (IČO), not the internal Doklado organization id.${extra ? ` ${extra}` : ""}`,
    );

export const organizationIdInternal = (extra = "") =>
  z
    .string()
    .min(1)
    .describe(
      `organizationId expects the internal Doklado organization id (not the IČO). Obtain it from doklado_organizations_list.${extra ? ` ${extra}` : ""}`,
    );

export const organizationIdEither = () =>
  z
    .string()
    .min(1)
    .describe(
      "organizationId accepts either the company identification number (IČO) or the internal Doklado organization id. An all-digit value is resolved as an IČO first; a value containing letters as an internal id first; each mode falls back to the other.",
    );

export const invoiceTypeEnum = z.enum([
  "issued_invoice",
  "issued_credit",
  "issued_debit",
  "issued_advance",
  "issued_tax_document",
]);

export const languageEnum = z.enum(["english", "slovak", "czech", "german", "hungarian", "polish", "vietnamese"]);

export const paymentTypeEnum = z.enum([
  "transfer",
  "card",
  "cash",
  "payment_slip",
  "direct_debit",
  "cash_on_delivery",
  "promissory_note",
  "check",
  "document_balance_offset",
  "advance",
  "undefined",
]);

export const taxCategoryEnum = z.enum(["S", "AE", "E", "K", "Z", "G", "O"]);

export const invoiceCreationModeEnum = z.enum(["PDF", "EINVOICE_DRAFT", "EINVOICE_FINALIZE_AND_SEND"]);

export const vatRegistrationTypeEnum = z.enum(["§4", "§4b", "§5", "§7", "§7a"]);

export const accountingSettingsSchema = z
  .object({
    numericCodeId: z.string().nullable().optional(),
    expenditureCenterId: z.string().nullable().optional(),
    accountingItemId: z.string().nullable().optional(),
    cashRegisterId: z.string().nullable().optional(),
    projectId: z.string().nullable().optional(),
    activityId: z.string().nullable().optional(),
    approvalProcessId: z.string().nullable().optional(),
    orderId: z.string().nullable().optional(),
    classificationVatId: z.string().nullable().optional(),
    classificationKvVatId: z.string().nullable().optional(),
    accountingSoftwareAgendaId: z.string().nullable().optional(),
    debitAccountingAccountId: z.string().nullable().optional(),
  })
  .optional();

const customerFields = {
    ico: z.string().nullable().optional(),
    icDph: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    taxIdentificationNumber: z.string().nullable().optional(),
    vatPayer: z.boolean().nullable().optional(),
    streetName: z.string().nullable().optional(),
    propertyRegistrationNumber: z.string().nullable().optional(),
    postalCode: z.string().nullable().optional(),
    buildingNumber: z.string().nullable().optional(),
    municipality: z.string().nullable().optional(),
    country: z.string().nullable().optional(),
    countryCode: z.string().nullable().optional(),
    contactEmail: z.string().nullable().optional(),
    nonCorporateEntity: z.boolean().nullable().optional(),
    registerNumberText: z.string().nullable().optional(),
    vatRegistrationType: vatRegistrationTypeEnum.nullable().optional(),
    paymentIban: z.string().nullable().optional(),
    deliveryAddress: z.record(z.string(), z.unknown()).nullable().optional(),
};

/** V2 invoice-issue customer. Swagger uses taxIdentificationNumber, not dic. */
export const customerSchema = z
  .object(customerFields)
  .describe("Customer identification; matching uses ico, then icDph, then name.");

/** V1 issued-invoice-update customer. Swagger still documents dic. */
export const invoiceUpdateCustomerSchema = z
  .object({
    ...customerFields,
    dic: z.string().nullable().optional(),
  })
  .describe("Customer identification; matching uses ico, then icDph, then name.");

export const invoiceItemSchema = z
  .object({
    name: z.string().min(1).describe("Line item name."),
    unitPriceWithoutVat: z.number().nullable().optional().describe("Net unit price (legacy)."),
    unitPriceWithVat: z.number().nullable().optional().describe("Gross unit price. Requires vatRate."),
    totalPriceWithVat: z.number().nullable().optional().describe("Gross line total. Requires vatRate."),
    vatRate: z.number().nullable().optional(),
    quantity: z.number().nullable().optional().describe("Quantity, defaults to 1 on issue."),
    unit: z.string().nullable().optional(),
    note: z.string().max(200).nullable().optional(),
    skuCode: z.string().max(64).nullable().optional(),
    taxCategoryCode: taxCategoryEnum.nullable().optional(),
    taxRuleReason: z.string().max(100).nullable().optional(),
    vatexCode: z
      .enum([
        "VATEX-EU-AE",
        "VATEX-EU-IC",
        "VATEX-EU-G",
        "VATEX-EU-O",
        "VATEX-EU-79-C",
        "VATEX-EU-132",
        "VATEX-EU-135-1",
        "VATEX-EU-132-1C",
        "VATEX-EU-132-1M",
        "VATEX-EU-132-1N",
      ])
      .nullable()
      .optional(),
    additionalProperties: z.record(z.string(), z.string()).nullable().optional(),
    isTaxExempt: z.boolean().nullable().optional(),
    isReverseCharge: z.boolean().nullable().optional(),
    discount: z.object({ discountPercent: z.number() }).nullable().optional(),
    itemType: z.string().nullable().optional(),
    ossServiceType: z
      .enum([
        "BA",
        "BB",
        "GD",
        "OS",
        "OT",
        "SA",
        "SB",
        "SD",
        "SE",
        "TA",
        "TB",
        "TC",
        "TD",
        "TE",
        "TF",
        "TG",
        "TH",
        "TI",
        "TJ",
        "TK",
        "TX",
      ])
      .nullable()
      .optional(),
    debitAccountingAccountId: z.string().nullable().optional(),
    accountingItemId: z.string().nullable().optional(),
    expenditureCenterId: z.string().nullable().optional(),
    orderId: z.string().nullable().optional(),
    activityId: z.string().nullable().optional(),
  })
  .describe(
    "Invoice line. Exactly one price input is required: unitPriceWithoutVat, unitPriceWithVat or totalPriceWithVat. Precedence: totalPriceWithVat > unitPriceWithVat > unitPriceWithoutVat.",
  );

export function decodeBase64File(fileBase64: string, label = "fileBase64"): Buffer {
  const cleaned = fileBase64.replace(/\s+/g, "");
  if (!cleaned) throw new DokladoConfigError(`${label} must not be empty.`);
  const bytes = Buffer.from(cleaned, "base64");
  if (!bytes.byteLength) throw new DokladoConfigError(`${label} did not decode to any bytes.`);
  return bytes;
}

export function unwrapData(result: unknown): unknown {
  if (result && typeof result === "object" && "data" in result) {
    return (result as { data: unknown }).data;
  }
  return result;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return undefined;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
