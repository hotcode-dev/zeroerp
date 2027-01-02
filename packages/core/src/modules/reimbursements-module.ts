import {
  CurrencyCodeSchema,
  DecimalStringSchema,
  FiscalDateSchema,
  newUuidV7,
  type Tier1TableBlock,
  type UUIDv7,
  UuidSchema,
} from "@zeroerp/contracts";
import type { ModuleRecord } from "@zeroerp/contracts/server";
import {
  createModuleRouter,
  defineModule,
  defineTier1Screen,
  jsonResponse,
} from "@zeroerp/module-sdk";
import Decimal from "decimal.js";
import { z } from "zod";
import { MAX_ATTACHMENT_BYTES } from "../attachments.service.ts";
import type { PeopleModuleService } from "./people-module.ts";
import { CURRENCY_FIELD } from "./shared-fields.ts";

export const REIMBURSEMENT_CLAIM_RECORD_TYPE = "reimbursement_claim";

const emptyToNull = (val: unknown) =>
  val === null || (typeof val === "string" && val.trim() === "") ? null : val;

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/i, "Expected 64-character hex SHA-256");

export const ReimbursementClaimSchema = z.object({
  claimantUserId: UuidSchema,
  claimantName: z.string().trim().min(1).max(160),
  expenseDate: FiscalDateSchema,
  category: z.string().trim().min(1).max(120),
  currency: CurrencyCodeSchema.default("THB"),
  amountTx: DecimalStringSchema,
  description: z.string().trim().min(1).max(500),
  attachmentSha256: z.preprocess(emptyToNull, Sha256Schema.nullable().default(null)),
  status: z.enum(["submitted", "drafted", "rejected"]).default("submitted"),
  draftId: z.preprocess(emptyToNull, UuidSchema.nullable().default(null)),
  reviewedByUserId: z.preprocess(emptyToNull, UuidSchema.nullable().default(null)),
  reviewedAt: z.string().nullable().default(null),
  rejectionReason: z.string().max(500).nullable().default(null),
});

export type ReimbursementClaimData = z.infer<typeof ReimbursementClaimSchema>;

const SubmitClaimInputSchema = z.object({
  expenseDate: FiscalDateSchema,
  category: z.string().trim().min(1).max(120),
  currency: CurrencyCodeSchema.default("THB"),
  amountTx: DecimalStringSchema,
  description: z.string().trim().min(1).max(500),
  attachmentSha256: z.preprocess(emptyToNull, Sha256Schema.nullable().optional()),
});

const RejectClaimInputSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

function toClaimResponse(row: {
  id: UUIDv7;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}) {
  const parsed = ReimbursementClaimSchema.parse(row.data);
  return {
    id: row.id,
    ...parsed,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// Shared claim-table columns, reused by the my-claims and
// reimbursements-queue tables. The queue table additionally shows the
// claimantName column (queue-only, defined inline there).
type ClaimTableColumn = Tier1TableBlock["columns"][number];

const CLAIM_DATE_COLUMN: ClaimTableColumn = {
  key: "expenseDate",
  labelEn: "Date",
  labelLocal: "วันที่",
  format: "date",
};
const CLAIM_CATEGORY_COLUMN: ClaimTableColumn = {
  key: "category",
  labelEn: "Category",
  labelLocal: "หมวดหมู่",
  format: "text",
};
const CLAIM_DESCRIPTION_COLUMN: ClaimTableColumn = {
  key: "description",
  labelEn: "Description",
  labelLocal: "รายละเอียด",
  format: "text",
};
const CLAIM_AMOUNT_COLUMN: ClaimTableColumn = {
  key: "amountTx",
  labelEn: "Amount",
  labelLocal: "จำนวนเงิน",
  format: "currency",
  currencyKey: "currency",
  align: "right",
};
const CLAIM_STATUS_COLUMN: ClaimTableColumn = {
  key: "status",
  labelEn: "Status",
  labelLocal: "สถานะ",
  format: "badge",
};

const myClaimsScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "my-claims",
  titleEn: "My Reimbursements",
  titleLocal: "เบิกค่าใช้จ่ายของฉัน",
  descriptionEn: "Submit out-of-pocket expense claims with receipt attachments and track status.",
  descriptionLocal: "ส่งคำขอเบิกค่าใช้จ่ายพร้อมแนบใบเสร็จและติดตามสถานะการอนุมัติ",
  permission: "ext.reimbursements:read:own",
  blocks: [
    {
      type: "summary_cards",
      id: "my-claims-summary",
      sourcePath: "/my-summary",
      cards: [
        {
          key: "totalClaims",
          labelEn: "Total Claims",
          labelLocal: "คำขอทั้งหมด",
          format: "integer",
        },
        {
          key: "pendingCount",
          labelEn: "Awaiting Review",
          labelLocal: "รอตรวจสอบ",
          format: "integer",
        },
        {
          key: "totalAmount",
          labelEn: "Total Claimed",
          labelLocal: "ยอดเบิกรวม",
          format: "currency",
          currencyKey: "primaryCurrency",
        },
      ],
    },
    {
      type: "table",
      id: "my-claims-table",
      titleEn: "My Expense Claims",
      titleLocal: "รายการเบิกค่าใช้จ่ายของฉัน",
      sourcePath: "/my-claims",
      idKey: "id",
      emptyMessageEn: "No reimbursement claims yet. Submit your first expense claim.",
      emptyMessageLocal: "ยังไม่มีรายการเบิกค่าใช้จ่าย เริ่มส่งคำขอแรกของคุณ",
      columns: [
        CLAIM_DATE_COLUMN,
        CLAIM_CATEGORY_COLUMN,
        CLAIM_DESCRIPTION_COLUMN,
        CLAIM_AMOUNT_COLUMN,
        CLAIM_STATUS_COLUMN,
      ],
      createForm: {
        buttonLabelEn: "New Claim",
        buttonLabelLocal: "สร้างคำขอเบิก",
        titleEn: "Submit Reimbursement Claim",
        titleLocal: "ส่งคำขอเบิกค่าใช้จ่าย",
        submitPath: "/my-claims",
        permission: "ext.reimbursements:submit:own",
        fields: [
          {
            name: "expenseDate",
            labelEn: "Expense Date",
            labelLocal: "วันที่เกิดค่าใช้จ่าย",
            type: "date",
            required: true,
          },
          {
            name: "category",
            labelEn: "Category",
            labelLocal: "หมวดหมู่",
            type: "select",
            required: true,
            defaultValue: "Travel",
            options: [
              { value: "Travel", labelEn: "Travel & Transport", labelLocal: "ค่าเดินทาง" },
              {
                value: "Meals",
                labelEn: "Meals & Client Entertainment",
                labelLocal: "ค่าอาหารและรับรอง",
              },
              { value: "Supplies", labelEn: "Office Supplies", labelLocal: "อุปกรณ์สำนักงาน" },
              {
                value: "Software",
                labelEn: "Software & Subscriptions",
                labelLocal: "ซอฟต์แวร์และบริการ",
              },
              { value: "Other", labelEn: "Other", labelLocal: "อื่นๆ" },
            ],
          },
          CURRENCY_FIELD,
          {
            name: "amountTx",
            labelEn: "Amount",
            labelLocal: "จำนวนเงิน",
            type: "decimal",
            required: true,
            placeholder: "1250.00",
          },
          {
            name: "description",
            labelEn: "Description",
            labelLocal: "รายละเอียด",
            type: "textarea",
            required: true,
            placeholder: "Taxi to client site",
          },
          {
            name: "attachmentSha256",
            labelEn: "Receipt Attachment",
            labelLocal: "แนบใบเสร็จ",
            type: "file_attachment",
            uploadPath: "/receipts",
            accept: "image/*,application/pdf",
          },
        ],
      },
    },
  ],
});

const reimbursementQueueScreen = defineTier1Screen({
  schemaVersion: 1,
  id: "queue",
  titleEn: "Reimbursement Queue",
  titleLocal: "คิวอนุมัติเบิกค่าใช้จ่าย",
  descriptionEn:
    "Review employee expense claims and stage approved claims as pending expense drafts.",
  descriptionLocal: "ตรวจสอบคำขอเบิกค่าใช้จ่ายของพนักงานและส่งรายการที่อนุมัติไปยังร่างค่าใช้จ่าย",
  permission: "ext.reimbursements:read:all",
  blocks: [
    {
      type: "summary_cards",
      id: "reimbursements-summary",
      sourcePath: "/summary",
      cards: [
        {
          key: "pendingCount",
          labelEn: "Pending Review",
          labelLocal: "รอตรวจสอบ",
          format: "integer",
        },
        {
          key: "draftedCount",
          labelEn: "Staged to Drafts",
          labelLocal: "ส่งไปร่างแล้ว",
          format: "integer",
        },
        {
          key: "pendingAmount",
          labelEn: "Pending Amount",
          labelLocal: "ยอดรอตรวจสอบ",
          format: "currency",
          currencyKey: "primaryCurrency",
        },
      ],
    },
    {
      type: "table",
      id: "reimbursements-queue-table",
      titleEn: "Submitted Claims",
      titleLocal: "รายการคำขอเบิกค่าใช้จ่าย",
      sourcePath: "/claims",
      idKey: "id",
      emptyMessageEn: "No reimbursement claims submitted yet.",
      emptyMessageLocal: "ยังไม่มีคำขอเบิกค่าใช้จ่าย",
      columns: [
        CLAIM_DATE_COLUMN,
        { key: "claimantName", labelEn: "Employee", labelLocal: "พนักงาน", format: "text" },
        CLAIM_CATEGORY_COLUMN,
        CLAIM_DESCRIPTION_COLUMN,
        CLAIM_AMOUNT_COLUMN,
        CLAIM_STATUS_COLUMN,
      ],
      rowActions: [
        {
          id: "approve",
          labelEn: "Approve",
          labelLocal: "อนุมัติ",
          method: "POST",
          pathTemplate: "/claims/:id/approve",
          permission: "ext.reimbursements:approve:all",
          variant: "default",
          visibleWhen: { field: "status", equals: "submitted" },
        },
        {
          id: "reject",
          labelEn: "Reject",
          labelLocal: "ไม่อนุมัติ",
          method: "POST",
          pathTemplate: "/claims/:id/reject",
          permission: "ext.reimbursements:approve:all",
          variant: "destructive",
          visibleWhen: { field: "status", equals: "submitted" },
          promptField: {
            name: "reason",
            labelEn: "Rejection Reason",
            labelLocal: "เหตุผลที่ไม่อนุมัติ",
            placeholder: "Missing tax invoice or out of policy",
            required: false,
          },
        },
      ],
    },
  ],
});

export const reimbursementsModule = defineModule({
  moduleApiVersion: 1,
  id: "ext.reimbursements",
  description:
    "Employee out-of-pocket expense claims, receipt uploads, approvals, and AP draft staging.",
  translations: {
    th: {
      "module.description":
        "คำขอเบิกค่าใช้จ่ายพนักงาน อัปโหลดใบเสร็จ ขั้นตอนอนุมัติ และสร้างร่างบันทึกค่าใช้จ่ายอัตโนมัติ",
    },
  },
  packageName: "@zeroerp/core",
  version: "0.1.0",
  kind: "feature",
  builtin: false,
  requires: { "ext.people": "^0.1.0" },
  permissions: [
    {
      key: "ext.reimbursements:read:own",
      labelEn: "Read Own Reimbursements",
      labelLocal: "ดูรายการเบิกของตนเอง",
      descriptionEn: "View your own submitted reimbursement claims and receipts.",
      scope: "own",
    },
    {
      key: "ext.reimbursements:submit:own",
      labelEn: "Submit Reimbursements",
      labelLocal: "ส่งคำขอเบิกค่าใช้จ่าย",
      descriptionEn: "Upload receipts and submit out-of-pocket reimbursement claims.",
      scope: "own",
    },
    {
      key: "ext.reimbursements:read:all",
      labelEn: "Read All Reimbursements",
      labelLocal: "ดูรายการเบิกทั้งหมด",
      descriptionEn: "View all employee reimbursement claims and receipts.",
      scope: "entity",
    },
    {
      key: "ext.reimbursements:approve:all",
      labelEn: "Approve Reimbursements",
      labelLocal: "อนุมัติรายการเบิกค่าใช้จ่าย",
      descriptionEn: "Approve or reject employee reimbursement claims and stage expense drafts.",
      scope: "entity",
    },
  ],
  defaultRoleGrants: {
    employee: ["ext.reimbursements:read:own", "ext.reimbursements:submit:own"],
    accountant: ["ext.reimbursements:read:all", "ext.reimbursements:approve:all"],
    admin: ["ext.reimbursements:read:all", "ext.reimbursements:approve:all"],
  },
  recordSchemas: {
    [REIMBURSEMENT_CLAIM_RECORD_TYPE]: {
      currentVersion: 1,
      schema: ReimbursementClaimSchema,
    },
  },
  ui: {
    navItems: [
      {
        id: "my-claims",
        labelEn: "My Reimbursements",
        labelLocal: "เบิกค่าใช้จ่ายของฉัน",
        href: "/modules/ext.reimbursements/my-claims",
        permission: "ext.reimbursements:read:own",
        surface: "employee",
      },
      {
        id: "queue",
        labelEn: "Reimbursements",
        labelLocal: "อนุมัติเบิกค่าใช้จ่าย",
        href: "/modules/ext.reimbursements/queue",
        permission: "ext.reimbursements:read:all",
        surface: "erp",
      },
    ],
    tier1Schemas: [myClaimsScreen, reimbursementQueueScreen],
  },
  registerRoutes(ctx) {
    // Shared fetch-or-404 guard for every /claims/:id handler: returns the stored
    // reimbursement claim record, or the 404 JSON response when it does not exist.
    const loadClaimOrNotFound = async (id: string): Promise<ModuleRecord | Response> => {
      const row = await ctx.storage.get(REIMBURSEMENT_CLAIM_RECORD_TYPE, id);
      if (!row) {
        return jsonResponse(
          { code: "CLAIM_NOT_FOUND", message: "Reimbursement claim not found." },
          404,
        );
      }
      return row;
    };

    // Shared claim-update writer for the approve/reject handlers: persists the
    // mutated claim onto the same record, preserving recordId, schemaVersion,
    // and the existing sortKey when present.
    const putClaimUpdate = (existingRow: ModuleRecord, nextData: ReimbursementClaimData) =>
      ctx.storage.put({
        recordType: REIMBURSEMENT_CLAIM_RECORD_TYPE,
        recordId: existingRow.id,
        schemaVersion: 1,
        ...(existingRow.sortKey ? { sortKey: existingRow.sortKey } : {}),
        data: nextData,
      });

    return createModuleRouter(ctx, [
      {
        method: "POST",
        path: "/receipts",
        permission: "ext.reimbursements:submit:own",
        async handler({ request }) {
          if (!ctx.attachments) {
            return jsonResponse(
              { code: "ATTACHMENTS_UNAVAILABLE", message: "Attachment storage is not configured." },
              503,
            );
          }
          const form = await request.formData();
          const file = form.get("file");
          if (!(file instanceof File)) {
            return jsonResponse(
              { code: "FILE_REQUIRED", message: "Multipart field 'file' is required." },
              400,
            );
          }
          if (file.size <= 0 || file.size > MAX_ATTACHMENT_BYTES) {
            return jsonResponse(
              {
                code: "FILE_SIZE_INVALID",
                message: `Receipt size must be between 1 byte and ${MAX_ATTACHMENT_BYTES} bytes.`,
              },
              413,
            );
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          const stored = await ctx.attachments.upload({
            bytes,
            mimeType: file.type || "application/octet-stream",
            originalFilename: file.name,
          });
          return jsonResponse(stored, 201);
        },
      },
      {
        method: "GET",
        path: "/receipts/:sha256",
        async handler({ params }) {
          const canReadAll = ctx.principal.hasPermission("ext.reimbursements:read:all");
          const canReadOwn = ctx.principal.hasPermission("ext.reimbursements:read:own");
          if (!canReadAll && !canReadOwn) {
            return jsonResponse(
              {
                code: "FORBIDDEN_PERMISSION",
                message: "Permission 'ext.reimbursements:read:own' or ':read:all' is required.",
              },
              403,
            );
          }
          if (!ctx.attachments) {
            return jsonResponse(
              { code: "ATTACHMENTS_UNAVAILABLE", message: "Attachment storage is not configured." },
              503,
            );
          }
          const sha256 = (params.sha256 ?? "").toLowerCase();
          if (!Sha256Schema.safeParse(sha256).success) {
            return jsonResponse({ code: "INVALID_SHA256", message: "Invalid receipt hash." }, 400);
          }

          if (!canReadAll) {
            const claims = await ctx.storage.list({
              recordType: REIMBURSEMENT_CLAIM_RECORD_TYPE,
              limit: 500,
            });
            const ownsReceipt = claims.some(
              (r) =>
                r.data.claimantUserId === ctx.principal.userId &&
                typeof r.data.attachmentSha256 === "string" &&
                r.data.attachmentSha256.toLowerCase() === sha256,
            );
            if (!ownsReceipt) {
              return jsonResponse(
                {
                  code: "FORBIDDEN_OWNERSHIP",
                  message: "You may only download receipts attached to your own claims.",
                },
                403,
              );
            }
          }

          const file = await ctx.attachments.download(sha256);
          if (!file) {
            return jsonResponse(
              { code: "ATTACHMENT_NOT_FOUND", message: "Receipt attachment not found." },
              404,
            );
          }
          const filename = (file.originalFilename ?? sha256).replace(/"/g, "");
          return new Response(file.stream, {
            status: 200,
            headers: {
              "content-type": file.mimeType,
              "content-disposition": `inline; filename="${filename}"`,
              "cache-control": "private, max-age=3600",
              "x-content-type-options": "nosniff",
            },
          });
        },
      },
      {
        method: "GET",
        path: "/my-summary",
        permission: "ext.reimbursements:read:own",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: REIMBURSEMENT_CLAIM_RECORD_TYPE,
            limit: 500,
          });
          const own = rows.filter((r) => r.data.claimantUserId === ctx.principal.userId);
          let total = new Decimal(0);
          let pendingCount = 0;
          let primaryCurrency = "THB";
          for (const r of own) {
            if (r.data.status === "submitted") pendingCount += 1;
            const amt = typeof r.data.amountTx === "string" ? r.data.amountTx : "0";
            total = total.plus(amt);
            if (typeof r.data.currency === "string" && primaryCurrency === "THB") {
              primaryCurrency = r.data.currency;
            }
          }
          return jsonResponse({
            totalClaims: own.length,
            pendingCount,
            totalAmount: total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            primaryCurrency,
          });
        },
      },
      {
        method: "GET",
        path: "/my-claims",
        permission: "ext.reimbursements:read:own",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: REIMBURSEMENT_CLAIM_RECORD_TYPE,
            limit: 500,
          });
          const own = rows.filter((r) => r.data.claimantUserId === ctx.principal.userId);
          return jsonResponse({
            items: own.map((r) => toClaimResponse(r)),
          });
        },
      },
      {
        method: "POST",
        path: "/my-claims",
        permission: "ext.reimbursements:submit:own",
        async handler({ request }) {
          const peopleService = ctx.modules.getService<PeopleModuleService>("ext.people");
          const profile = await peopleService.getProfileByUserId(ctx.principal.userId);
          if (profile?.status !== "active") {
            return jsonResponse(
              {
                code: "EMPLOYEE_PROFILE_REQUIRED",
                message: "An active employee profile is required to submit reimbursement claims.",
              },
              403,
            );
          }

          const parsed = SubmitClaimInputSchema.parse(await request.json());
          const amount = new Decimal(parsed.amountTx);
          if (!amount.gt(0)) {
            return jsonResponse(
              { code: "INVALID_AMOUNT", message: "Claim amount must be greater than zero." },
              400,
            );
          }
          const normalizedAmount = amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
          const recordId = newUuidV7();
          const data: ReimbursementClaimData = {
            claimantUserId: ctx.principal.userId,
            claimantName: profile.displayName,
            expenseDate: parsed.expenseDate,
            category: parsed.category,
            currency: parsed.currency,
            amountTx: normalizedAmount,
            description: parsed.description,
            attachmentSha256: parsed.attachmentSha256 ?? null,
            status: "submitted",
            draftId: null,
            reviewedByUserId: null,
            reviewedAt: null,
            rejectionReason: null,
          };
          const rec = await ctx.storage.put({
            recordType: REIMBURSEMENT_CLAIM_RECORD_TYPE,
            recordId,
            schemaVersion: 1,
            sortKey: `${parsed.expenseDate}:${recordId}`,
            data,
          });
          return jsonResponse(toClaimResponse(rec), 201);
        },
      },
      {
        method: "GET",
        path: "/summary",
        permission: "ext.reimbursements:read:all",
        async handler() {
          const rows = await ctx.storage.list({
            recordType: REIMBURSEMENT_CLAIM_RECORD_TYPE,
            limit: 500,
          });
          let pendingCount = 0;
          let draftedCount = 0;
          let pendingAmount = new Decimal(0);
          let primaryCurrency = "THB";
          for (const r of rows) {
            if (r.data.status === "submitted") {
              pendingCount += 1;
              const amt = typeof r.data.amountTx === "string" ? r.data.amountTx : "0";
              pendingAmount = pendingAmount.plus(amt);
            } else if (r.data.status === "drafted") {
              draftedCount += 1;
            }
            if (typeof r.data.currency === "string" && primaryCurrency === "THB") {
              primaryCurrency = r.data.currency;
            }
          }
          return jsonResponse({
            pendingCount,
            draftedCount,
            pendingAmount: pendingAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
            primaryCurrency,
          });
        },
      },
      {
        method: "GET",
        path: "/claims",
        permission: "ext.reimbursements:read:all",
        async handler({ query }) {
          const limit = Math.min(500, Math.max(1, Number(query.get("limit") ?? "200") || 200));
          const rows = await ctx.storage.list({
            recordType: REIMBURSEMENT_CLAIM_RECORD_TYPE,
            limit,
          });
          return jsonResponse({
            items: rows.map((r) => toClaimResponse(r)),
          });
        },
      },
      {
        method: "POST",
        path: "/claims/:id/approve",
        permission: "ext.reimbursements:approve:all",
        async handler({ params }) {
          if (!ctx.drafts) {
            return jsonResponse(
              { code: "DRAFTS_UNAVAILABLE", message: "Draft staging port is not configured." },
              503,
            );
          }
          const claimId = params.id ?? "";
          const existingRow = await loadClaimOrNotFound(claimId);
          if (existingRow instanceof Response) return existingRow;
          const claim = ReimbursementClaimSchema.parse(existingRow.data);

          // Block self-approval unless caller holds wildcard owner permission "*".
          if (
            claim.claimantUserId === ctx.principal.userId &&
            !ctx.principal.permissions.includes("*")
          ) {
            return jsonResponse(
              {
                code: "SELF_APPROVAL_FORBIDDEN",
                message: "You cannot approve your own reimbursement claim.",
              },
              403,
            );
          }

          if (claim.status === "rejected") {
            return jsonResponse(
              {
                code: "INVALID_CLAIM_STATUS",
                message: "Rejected claims cannot be approved.",
              },
              409,
            );
          }

          const peopleService = ctx.modules.getService<PeopleModuleService>("ext.people");
          const profile = await peopleService.getProfileByUserId(claim.claimantUserId);

          const draft = await ctx.drafts.stageDraft({
            kind: "core.expense",
            idempotencyKey: `reimbursement:${claimId}`,
            payload: {
              documentDate: claim.expenseDate,
              currency: claim.currency,
              totalAmount: claim.amountTx,
              memo: claim.description,
              contactId: profile?.contactId ?? null,
              category: claim.category,
              reimbursementClaimId: claimId,
              claimantUserId: claim.claimantUserId,
            },
            ...(claim.attachmentSha256 ? { attachmentSha256: claim.attachmentSha256 } : {}),
            initialWarnings: profile?.contactId
              ? []
              : [
                  {
                    code: "MISSING_CONTACT",
                    message: "Employee profile has no linked AP contact.",
                  },
                ],
          });

          const nextData: ReimbursementClaimData = {
            ...claim,
            status: "drafted",
            draftId: draft.id,
            reviewedByUserId: claim.reviewedByUserId ?? ctx.principal.userId,
            reviewedAt: claim.reviewedAt ?? new Date().toISOString(),
          };

          const updated = await putClaimUpdate(existingRow, nextData);

          return jsonResponse({ ...toClaimResponse(updated), draft });
        },
      },
      {
        method: "POST",
        path: "/claims/:id/reject",
        permission: "ext.reimbursements:approve:all",
        async handler({ params, request }) {
          const existingRow = await loadClaimOrNotFound(params.id ?? "");
          if (existingRow instanceof Response) return existingRow;
          const claim = ReimbursementClaimSchema.parse(existingRow.data);
          if (claim.status !== "submitted") {
            return jsonResponse(
              {
                code: "INVALID_CLAIM_STATUS",
                message: `Cannot reject claim in '${claim.status}' status.`,
              },
              409,
            );
          }

          let rawBody: unknown = {};
          try {
            const text = await request.text();
            if (text.trim()) rawBody = JSON.parse(text);
          } catch {
            return jsonResponse({ code: "INVALID_JSON", message: "Invalid JSON body." }, 400);
          }
          const parsed = RejectClaimInputSchema.parse(rawBody);

          const nextData: ReimbursementClaimData = {
            ...claim,
            status: "rejected",
            reviewedByUserId: ctx.principal.userId,
            reviewedAt: new Date().toISOString(),
            rejectionReason: parsed.reason ?? null,
          };

          const updated = await putClaimUpdate(existingRow, nextData);

          return jsonResponse(toClaimResponse(updated));
        },
      },
    ]);
  },
});
