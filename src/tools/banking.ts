import { z } from "zod";
import { defineReadTool, type ToolDefinition } from "./types.js";
import { pickDefined } from "./common.js";

const bankFilterKeys = [
  "dateFrom",
  "dateTo",
  "dateType",
  "accountIdentification",
  "pairingStatus",
  "paymentStatus",
  "orderBy",
  "orderByDescending",
  "limit",
  "searchAfter",
] as const;

const bankFilters = {
  dateFrom: z.string().nullable().optional().describe("ISO date-time. Required together with dateType when filtering by date."),
  dateTo: z.string().nullable().optional(),
  dateType: z.enum(["booking_date", "creation_date"]).nullable().optional().describe("Required when dateFrom or dateTo is provided."),
  accountIdentification: z.string().nullable().optional().describe("Bank account IBAN filter."),
  pairingStatus: z
    .enum(["paired", "not_paired", "paired_manually", "paired_without_document_manually", "paired_without_document"])
    .nullable()
    .optional(),
  paymentStatus: z.enum(["paid", "not_paid", "partially_paid", "in_progress"]).nullable().optional(),
  orderBy: z.enum(["booking_date", "creation_date"]).nullable().optional(),
  orderByDescending: z.boolean().nullable().optional(),
  searchAfter: z.array(z.unknown()).nullable().optional(),
};

export const bankTools: ToolDefinition[] = [
  defineReadTool({
    name: "doklado_bank_transactions_list",
    title: "List bank transactions",
    description:
      "Lists bank transactions for the organization bound to the API key (POST /v1/organization/bank-transactions). The organization is derived from the API key; this endpoint does not take organizationId. Requires an organization-scoped API key. Default limit is 50 (max 50).",
    endpoint: "POST /v1/organization/bank-transactions",
    inputSchema: {
      ...bankFilters,
      limit: z.number().int().min(0).max(50).nullable().optional().describe("1–50 transactions. Defaults to 50."),
    },
    handler: (args, client) => client.post("/v1/organization/bank-transactions", pickDefined(args, bankFilterKeys)),
  }),
  defineReadTool({
    name: "doklado_bank_balances",
    title: "Get bank account balances",
    description:
      "Returns available balances of the organization's bank accounts without transactions (POST /v1/organization/bank-transactions with limit: 0). The organization is derived from the API key; this endpoint does not take organizationId. Requires an organization-scoped API key.",
    endpoint: "POST /v1/organization/bank-transactions",
    inputSchema: {
      accountIdentification: z.string().nullable().optional().describe("Optional IBAN filter."),
    },
    handler: (args, client) =>
      client.post("/v1/organization/bank-transactions", {
        ...pickDefined(args, ["accountIdentification"]),
        limit: 0,
      }),
  }),
];
