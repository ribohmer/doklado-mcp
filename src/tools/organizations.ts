import { z } from "zod";
import { defineDestructiveTool, defineReadTool, defineWriteTool, type ToolDefinition } from "./types.js";
import {
  confirmFlag,
  organizationIdIco,
  pickDefined,
  requireConfirm,
} from "./common.js";

const accountingSoftwareEnum = z.enum([
  "omega",
  "pohoda",
  "helios",
  "moneys3",
  "garis",
  "mrp",
  "mrpks",
  "abra",
  "schmidhuber",
  "undefined",
  "mksoft",
  "tangram",
  "vema",
  "karat",
  "metrostav",
  "business_central",
  "ht_eso",
]);

const partnerSchema = z.object({
  name: z.string().min(1).describe("Partner name."),
  accountingSoftwareInternalId: z.string().min(1).describe("Unique identifier used as upsert key inside the organization."),
  partnerCountryCode: z.string().min(1).describe("ISO 3166-2 country code (e.g. sk, cz) or other."),
  partnerType: z.enum(["customer", "supplier"]),
  ico: z.string().nullable().optional(),
  dic: z.string().nullable().optional(),
  icDph: z.string().nullable().optional(),
  vatPayer: z.boolean().nullable().optional(),
  streetName: z.string().nullable().optional(),
  propertyRegistrationNumber: z.string().nullable().optional(),
  postalCode: z.string().nullable().optional(),
  buildingNumber: z.string().nullable().optional(),
  municipality: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
  nonCorporateEntity: z.boolean().nullable().optional(),
  orderNumberMandatory: z.boolean().nullable().optional(),
  emails: z.array(z.string()).nullable().optional(),
});

export const organizationTools: ToolDefinition[] = [
  defineReadTool({
    name: "doklado_organizations_list",
    title: "List organizations",
    description:
      "Lists organizations available to the API key (POST /v3/organization/manage/list). Optional filters: identificationNumber (IČO) and taxIdentificationNumber (DIČ). " +
      "The swagger schema labels the returned organizationId as IČO; v2 invoicing tools need the internal Doklado organization id. Prefer identificationNumber for IČO-based tools and inspect the list payload for the identifier each later tool documents.",
    endpoint: "POST /v3/organization/manage/list",
    inputSchema: {
      identificationNumber: z.string().optional().describe("Company identification number (IČO)."),
      taxIdentificationNumber: z.string().optional().describe("Tax identification number (DIČ)."),
    },
    handler: (args, client) => client.post("/v3/organization/manage/list", pickDefined(args, ["identificationNumber", "taxIdentificationNumber"])),
  }),
  defineReadTool({
    name: "doklado_organization_members_list",
    title: "List organization members",
    description:
      "Lists members of one organization (POST /v3/organization/manage/list-members). organizationId expects the company identification number (IČO), not the internal Doklado organization id.",
    endpoint: "POST /v3/organization/manage/list-members",
    inputSchema: {
      organizationId: organizationIdIco(),
    },
    handler: (args, client) => client.post("/v3/organization/manage/list-members", { organizationId: args.organizationId }),
  }),
  defineWriteTool({
    name: "doklado_organization_create",
    title: "Create organization",
    description:
      "Creates an organization (POST /v3/organization/manage/create). identificationNumber is the company IČO. countryCode is sk or cz. accountingSoftware selects the accounting export target.",
    endpoint: "POST /v3/organization/manage/create",
    inputSchema: {
      identificationNumber: z.string().min(1).describe("Company identification number (IČO)."),
      accountingSoftware: accountingSoftwareEnum.describe("Accounting software used by the organization."),
      countryCode: z.enum(["sk", "cz"]).describe("Country of the organization: sk or cz."),
    },
    handler: (args, client) =>
      client.post("/v3/organization/manage/create", {
        identificationNumber: args.identificationNumber,
        accountingSoftware: args.accountingSoftware,
        countryCode: args.countryCode,
      }),
  }),
  defineWriteTool({
    name: "doklado_organization_update",
    title: "Update organization",
    description:
      "Updates an organization (POST /v3/organization/manage/update). organizationId expects the company identification number (IČO), not the internal Doklado organization id. Optional accountingSoftwareCredentials are forwarded as provided.",
    endpoint: "POST /v3/organization/manage/update",
    annotations: { idempotentHint: true },
    inputSchema: {
      organizationId: organizationIdIco(),
      accountingSoftwareCredentials: z
        .object({
          username: z.string().optional(),
          password: z.string().optional(),
          hostUrl: z.string().optional(),
          organization: z.string().optional(),
        })
        .nullable()
        .optional()
        .describe("Optional accounting-software credentials. Treat password as a secret."),
    },
    handler: (args, client) =>
      client.post("/v3/organization/manage/update", pickDefined(args, ["organizationId", "accountingSoftwareCredentials"])),
  }),
  defineWriteTool({
    name: "doklado_organization_assign_member",
    title: "Assign organization members",
    description:
      "Assigns users to an organization (POST /v3/organization/manage/assign-member). organizationId expects the company identification number (IČO), not the internal Doklado organization id. Each user needs organizationRole (accountant, owner or employee), userEmail, name and surname.",
    endpoint: "POST /v3/organization/manage/assign-member",
    inputSchema: {
      organizationId: organizationIdIco(),
      users: z
        .array(
          z.object({
            organizationRole: z.enum(["accountant", "owner", "employee"]),
            userEmail: z.string().email(),
            name: z.string().min(1),
            surname: z.string().min(1),
            telephoneNumber: z.string().nullable().optional(),
            employeeNumber: z.string().nullable().optional(),
          }),
        )
        .min(1)
        .max(20),
    },
    handler: (args, client) =>
      client.post("/v3/organization/manage/assign-member", {
        organizationId: args.organizationId,
        users: args.users,
      }),
  }),
  defineWriteTool({
    name: "doklado_partners_upsert",
    title: "Upsert organization partners",
    description:
      "Creates or updates partners (POST /v3/organization/manage/partner/upsert). organizationId expects the company identification number (IČO), not the internal Doklado organization id. accountingSoftwareInternalId is the upsert key.",
    endpoint: "POST /v3/organization/manage/partner/upsert",
    annotations: { idempotentHint: true },
    inputSchema: {
      organizationId: organizationIdIco(),
      partners: z.array(partnerSchema).min(1).max(100),
    },
    handler: (args, client) =>
      client.post("/v3/organization/manage/partner/upsert", {
        organizationId: args.organizationId,
        partners: args.partners,
      }),
  }),
  defineDestructiveTool({
    name: "doklado_partners_delete",
    title: "Delete organization partners",
    description:
      "Deletes partners by accountingSoftwareInternalId (POST /v3/organization/manage/partner/delete). organizationId expects the company identification number (IČO), not the internal Doklado organization id. Requires confirm: true.",
    endpoint: "POST /v3/organization/manage/partner/delete",
    annotations: { idempotentHint: true },
    inputSchema: {
      organizationId: organizationIdIco(),
      accountingSoftwareInternalIds: z.array(z.string().min(1)).min(1).max(100),
      confirm: confirmFlag,
    },
    handler: (args, client) => {
      requireConfirm(args, "doklado_partners_delete");
      return client.post("/v3/organization/manage/partner/delete", {
        organizationId: args.organizationId,
        accountingSoftwareInternalIds: args.accountingSoftwareInternalIds,
      });
    },
  }),
  defineWriteTool({
    name: "doklado_accounting_settings_import",
    title: "Import accounting software settings",
    description:
      "Imports accounting settings (POST /v2/organization/accounting-settings/import). organizationId expects the company identification number (IČO), not the internal Doklado organization id. Pass the setting arrays documented by the Doklado API (accountingItems, numericCodes, cashRegisters, projects, orders, activities, expenditureCenters, and the other V2 collections).",
    endpoint: "POST /v2/organization/accounting-settings/import",
    inputSchema: {
      organizationId: organizationIdIco(),
      accountingItems: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      numericCodes: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      cashRegisters: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      projects: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      orders: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      activities: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      expenditureCenters: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      generalDocumentAgendas: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      predefinedNotes: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      classificationVat: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      bankAccountInfo: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      classificationKVVat: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      purchasingRepresentatives: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      approvalProcesses: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      paymentMethods: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
      economicObjects: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
    },
    handler: (args, client) =>
      client.post(
        "/v2/organization/accounting-settings/import",
        pickDefined(args, [
          "organizationId",
          "accountingItems",
          "numericCodes",
          "cashRegisters",
          "projects",
          "orders",
          "activities",
          "expenditureCenters",
          "generalDocumentAgendas",
          "predefinedNotes",
          "classificationVat",
          "bankAccountInfo",
          "classificationKVVat",
          "purchasingRepresentatives",
          "approvalProcesses",
          "paymentMethods",
          "economicObjects",
        ]),
      ),
  }),
  defineWriteTool({
    name: "doklado_accounting_settings_sync",
    title: "Sync accounting settings",
    description:
      "Triggers an accounting-settings sync (POST /v3/organization/manage/accounting-settings/sync). organizationId expects the company identification number (IČO), not the internal Doklado organization id.",
    endpoint: "POST /v3/organization/manage/accounting-settings/sync",
    inputSchema: {
      organizationId: organizationIdIco(),
      accountingSettingType: z.enum([
        "accounting_items",
        "expenditure_center",
        "cash_registers",
        "activities",
        "bank_accounts",
        "orders",
        "accounting_account",
        "classification_vat",
        "classification_kv_dph",
        "organization_codes",
        "all_accounting_settings",
        "automatic_accountings",
        "partners",
        "dimension_zero",
        "dimension_one",
        "dimension_two",
      ]),
    },
    handler: (args, client) =>
      client.post("/v3/organization/manage/accounting-settings/sync", {
        organizationId: args.organizationId,
        accountingSettingType: args.accountingSettingType,
      }),
  }),
];
