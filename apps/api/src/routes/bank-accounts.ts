import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { CurrencyCodeSchema, DecimalStringSchema, FiscalDateSchema } from "@zeroerp/contracts";
import { StatementCustomMapperSchema } from "@zeroerp/core";
import { runInOrgTx } from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import { StatementValidationError, type ZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
  toHumanPostingActor,
} from "../middleware/auth.ts";
import { principalHasPermission } from "../services/auth.service.ts";

const CustomMapperOpenApiSchema = z
  .object({
    headerRowIndex: z.number().int().min(0).default(0),
    dateColumn: z.string().min(1),
    valueDateColumn: z.string().min(1).optional(),
    dateFormat: z.enum(["ISO", "DMY", "MDY", "D_MMM_Y"]).default("ISO"),
    yearOffset: z.number().int().optional(),
    fallbackEncoding: z.enum(["utf-8", "windows-874", "windows-1252"]).default("utf-8"),
    descriptionColumn: z.string().min(1),
    referenceColumn: z.string().min(1).optional(),
    amountMode: z.enum(["signed", "split_debit_credit"]).default("signed"),
    amountColumn: z.string().min(1).optional(),
    debitColumn: z.string().min(1).optional(),
    creditColumn: z.string().min(1).optional(),
    balanceColumn: z.string().min(1).optional(),
    currencyColumn: z.string().min(1).optional(),
  })
  .openapi("StatementCustomMapper");

const BankAccountCreateBodySchema = z
  .object({
    name: z.string().min(1).max(160),
    institutionCode: z.string().min(1).max(64),
    currency: CurrencyCodeSchema,
    accountNumberLast4: z.string().max(16).optional(),
    presetId: z.string().min(1).max(64).optional(),
    customMapper: CustomMapperOpenApiSchema.optional(),
    openingBalanceTx: DecimalStringSchema.default("0.00"),
    openingBalanceDate: FiscalDateSchema,
    openingFxRate: DecimalStringSchema.optional(),
    allowOverdraft: z.boolean().optional(),
  })
  .openapi("CreateBankAccountRequest");

const BankAccountUpdateBodySchema = z
  .object({
    name: z.string().min(1).max(160).optional(),
    accountNumberLast4: z.string().max(16).nullable().optional(),
    presetId: z.string().min(1).max(64).nullable().optional(),
    customMapper: CustomMapperOpenApiSchema.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .openapi("UpdateBankAccountRequest");

const BankAccountResponseSchema = z
  .object({
    id: z.string().uuid(),
    entityId: z.string().uuid(),
    name: z.string(),
    institutionCode: z.string(),
    accountNumberLast4: z.string().nullable(),
    currency: CurrencyCodeSchema,
    glAccountId: z.string().uuid(),
    glAccountCode: z.string(),
    glAccountName: z.string(),
    presetId: z.string().nullable(),
    customMapper: CustomMapperOpenApiSchema.nullable(),
    openingBalanceTx: DecimalStringSchema,
    openingBalanceDate: FiscalDateSchema,
    isActive: z.boolean(),
    createdAt: z.string(),
    openingJournalEntryId: z.string().uuid().optional(),
  })
  .openapi("BankAccount");

const LinkRequestSchema = z
  .object({
    links: z
      .array(
        z.object({
          statementLineId: z.string().uuid(),
          journalLineId: z.string().uuid(),
          allocatedAmountTx: DecimalStringSchema,
        }),
      )
      .min(1),
  })
  .openapi("LinkStatementLinesRequest");

const SettleStatementLineBodySchema = z
  .object({
    statementLineId: z.string().uuid(),
    direction: z.enum(["inbound", "outbound"]),
    contactId: z.string().uuid(),
    paymentDate: FiscalDateSchema,
    grossAmountTx: DecimalStringSchema,
    bankFeeTx: DecimalStringSchema.default("0.00"),
    whtDeductedTx: DecimalStringSchema.default("0.00"),
    netCashTx: DecimalStringSchema,
    taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
    whtIncomeType: z.string().min(1).max(64).optional(),
    settlementFxRate: DecimalStringSchema.optional(),
    allocations: z
      .array(
        z.object({
          documentId: z.string().uuid(),
          allocatedDocCcy: DecimalStringSchema,
          whtDeductedTx: DecimalStringSchema.optional(),
          whtIncomeType: z.string().min(1).max(64).optional(),
          taxBorneBy: z.enum(["payee", "payer_one_time", "payer_recurring"]).optional(),
        }),
      )
      .min(1),
  })
  .openapi("ReconciliationSettleRequest");

const BookBankTransactionBodySchema = z
  .object({
    statementLineId: z.string().uuid(),
    txnDate: FiscalDateSchema,
    direction: z.enum(["inbound", "outbound"]),
    amountTx: DecimalStringSchema,
    bankFeeTx: DecimalStringSchema.default("0.00"),
    counterAccountId: z.string().uuid(),
    fxRate: DecimalStringSchema.optional(),
    clearsJournalLineId: z.string().uuid().optional(),
    memo: z.string().min(1).max(500),
  })
  .openapi("ReconciliationBankTransactionRequest");

const IgnoreStatementLineBodySchema = z
  .object({
    statementLineId: z.string().uuid(),
    reason: z.string().min(1).max(300),
  })
  .openapi("IgnoreStatementLineRequest");

const ReasonBodySchema = z
  .object({
    reason: z.string().min(1).max(300),
  })
  .openapi("ReversalReasonRequest");

async function parseMultipartStatementRequest(req: Request): Promise<{
  bytes: Uint8Array;
  filename: string;
  format: "auto" | "csv" | "ofx" | "camt053";
  presetId?: string;
  customMapper?: z.infer<typeof StatementCustomMapperSchema>;
  statementOpeningTx?: string;
  statementClosingTx?: string;
}> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new StatementValidationError(
        "STATEMENT_PARSE_ERROR",
        'Missing "file" field in multipart/form-data upload.',
        422,
      );
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const presetRaw = form.get("presetId");
    const formatRaw = form.get("format");
    const customMapperRaw = form.get("customMapper");
    const openRaw = form.get("statementOpeningTx");
    const closeRaw = form.get("statementClosingTx");
    const formatParsed = z
      .enum(["auto", "csv", "ofx", "camt053"])
      .catch("auto")
      .parse(typeof formatRaw === "string" ? formatRaw.trim() : "auto");

    let customMapper: z.infer<typeof StatementCustomMapperSchema> | undefined;
    if (typeof customMapperRaw === "string" && customMapperRaw.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(customMapperRaw);
      } catch {
        throw new StatementValidationError(
          "STATEMENT_PARSE_ERROR",
          "Invalid JSON in customMapper form field.",
          422,
        );
      }
      customMapper = StatementCustomMapperSchema.parse(parsedJson);
    }

    return {
      bytes,
      filename: file.name || "statement.csv",
      format: formatParsed,
      ...(typeof presetRaw === "string" && presetRaw.trim().length > 0
        ? { presetId: presetRaw.trim() }
        : {}),
      ...(customMapper ? { customMapper } : {}),
      ...(typeof openRaw === "string" && openRaw.trim().length > 0
        ? { statementOpeningTx: openRaw.trim() }
        : {}),
      ...(typeof closeRaw === "string" && closeRaw.trim().length > 0
        ? { statementClosingTx: closeRaw.trim() }
        : {}),
    };
  }

  const json = z
    .object({
      contentText: z.string().min(1).optional(),
      csvText: z.string().min(1).optional(),
      format: z.enum(["auto", "csv", "ofx", "camt053"]).default("auto"),
      filename: z.string().default("statement.csv"),
      presetId: z.string().min(1).optional(),
      customMapper: StatementCustomMapperSchema.optional(),
      statementOpeningTx: DecimalStringSchema.optional(),
      statementClosingTx: DecimalStringSchema.optional(),
    })
    .refine((v) => Boolean(v.contentText || v.csvText), {
      message: "Either contentText or csvText is required.",
    })
    .parse(await req.json());

  const textPayload = json.contentText ?? json.csvText ?? "";
  return {
    bytes: new TextEncoder().encode(textPayload),
    filename: json.filename,
    format: json.format,
    ...(json.presetId ? { presetId: json.presetId } : {}),
    ...(json.customMapper ? { customMapper: json.customMapper } : {}),
    ...(json.statementOpeningTx ? { statementOpeningTx: json.statementOpeningTx } : {}),
    ...(json.statementClosingTx ? { statementClosingTx: json.statementClosingTx } : {}),
  };
}

// ── Route Definitions (registered outside any runtime null check for OpenAPI) ─

const listBankAccountsRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Bank Accounts"],
  responses: {
    200: {
      description: "List of bank accounts and available statement presets",
      content: {
        "application/json": {
          schema: z.object({
            items: z.array(BankAccountResponseSchema),
            presets: z.array(z.record(z.string(), z.unknown())).optional(),
          }),
        },
      },
    },
    503: { description: "Runtime unavailable" },
  },
});

const createBankAccountRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Bank Accounts"],
  request: {
    body: { content: { "application/json": { schema: BankAccountCreateBodySchema } } },
  },
  responses: {
    201: {
      description: "Bank account created with 1:1 leaf GL account",
      content: { "application/json": { schema: BankAccountResponseSchema } },
    },
    403: { description: "Approver role required for non-zero opening balance" },
    422: { description: "Validation or fiscal period error" },
    503: { description: "Runtime unavailable" },
  },
});

const updateBankAccountRoute = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["Bank Accounts"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: BankAccountUpdateBodySchema } } },
  },
  responses: {
    200: {
      description: "Updated bank account",
      content: { "application/json": { schema: BankAccountResponseSchema } },
    },
    404: { description: "Bank account not found" },
    503: { description: "Runtime unavailable" },
  },
});

const listBankImportsRoute = createRoute({
  method: "get",
  path: "/{id}/imports",
  tags: ["Bank Reconciliation"],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "List of statement imports for bank account",
      content: {
        "application/json": {
          schema: z.object({ items: z.array(z.record(z.string(), z.unknown())) }),
        },
      },
    },
    503: { description: "Runtime unavailable" },
  },
});

const previewImportRoute = createRoute({
  method: "post",
  path: "/{id}/imports/preview",
  tags: ["Bank Reconciliation"],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Parsed statement preview with duplicate and validation diagnostics",
      content: { "application/json": { schema: z.record(z.string(), z.unknown()) } },
    },
    404: { description: "Bank account not found" },
    422: { description: "CSV parsing or mapping error" },
    503: { description: "Runtime unavailable" },
  },
});

const commitImportRoute = createRoute({
  method: "post",
  path: "/{id}/imports",
  tags: ["Bank Reconciliation"],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    201: {
      description: "Statement batch imported atomically",
      content: {
        "application/json": {
          schema: z.object({
            importId: z.string().uuid(),
            importedCount: z.number().int().nonnegative(),
            skippedDuplicates: z.number().int().nonnegative(),
            presetUsed: z.string(),
            periodStart: FiscalDateSchema.nullable(),
            periodEnd: FiscalDateSchema.nullable(),
          }),
        },
      },
    },
    404: { description: "Bank account not found" },
    409: { description: "Duplicate file SHA-256" },
    422: { description: "Row validation or locked period error" },
    503: { description: "Runtime unavailable" },
  },
});

const getReconciliationRoute = createRoute({
  method: "get",
  path: "/{id}/reconciliation",
  tags: ["Bank Reconciliation"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    query: z.object({ asOfDate: FiscalDateSchema.optional() }),
  },
  responses: {
    200: {
      description: "Period-bounded reconciliation summary, unmatched lines, and Tier 1-4 proposals",
      content: {
        "application/json": {
          schema: z.object({
            summary: z.record(z.string(), z.unknown()),
            unmatchedLines: z.array(z.record(z.string(), z.unknown())),
            proposals: z.array(z.record(z.string(), z.unknown())),
          }),
        },
      },
    },
    404: { description: "Bank account not found" },
    503: { description: "Runtime unavailable" },
  },
});

const linkReconciliationRoute = createRoute({
  method: "post",
  path: "/{id}/reconciliation/link",
  tags: ["Bank Reconciliation"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: LinkRequestSchema } } },
  },
  responses: {
    201: {
      description: "Reconciliation link(s) created",
      content: {
        "application/json": { schema: z.object({ linkIds: z.array(z.string().uuid()) }) },
      },
    },
    422: { description: "Reconciliation constraint violation" },
    503: { description: "Runtime unavailable" },
  },
});

const settleReconciliationRoute = createRoute({
  method: "post",
  path: "/{id}/reconciliation/settle",
  tags: ["Bank Reconciliation"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: SettleStatementLineBodySchema } } },
  },
  responses: {
    201: {
      description: "Settlement posted and reconciled to statement line",
      content: {
        "application/json": {
          schema: z.object({
            linkId: z.string().uuid(),
            paymentId: z.string().uuid(),
            journalEntryId: z.string().uuid(),
          }),
        },
      },
    },
    404: { description: "Bank account not found" },
    422: { description: "Settlement or reconciliation error" },
    503: { description: "Runtime unavailable" },
  },
});

const bankTxnReconciliationRoute = createRoute({
  method: "post",
  path: "/{id}/reconciliation/bank-transaction",
  tags: ["Bank Reconciliation"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: BookBankTransactionBodySchema } } },
  },
  responses: {
    201: {
      description: "Standalone bank transaction posted and reconciled to statement line",
      content: {
        "application/json": {
          schema: z.object({
            linkId: z.string().uuid(),
            journalEntryId: z.string().uuid(),
            clearingLotLinkId: z.string().uuid().optional(),
          }),
        },
      },
    },
    404: { description: "Bank account not found" },
    422: { description: "Bank transaction or reconciliation error" },
    503: { description: "Runtime unavailable" },
  },
});

const ignoreReconciliationRoute = createRoute({
  method: "post",
  path: "/{id}/reconciliation/ignore",
  tags: ["Bank Reconciliation"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: IgnoreStatementLineBodySchema } } },
  },
  responses: {
    200: {
      description: "Statement line marked ignored",
      content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } },
    },
    404: { description: "Statement line not found" },
    422: { description: "Cannot ignore linked statement line" },
    503: { description: "Runtime unavailable" },
  },
});

const rollbackImportRoute = createRoute({
  method: "post",
  path: "/{importId}/rollback",
  tags: ["Bank Reconciliation"],
  request: { params: z.object({ importId: z.string().uuid() }) },
  responses: {
    200: {
      description: "Statement import rolled back",
      content: {
        "application/json": {
          schema: z.object({
            rolledBack: z.literal(true),
            linesCount: z.number().int().nonnegative(),
          }),
        },
      },
    },
    404: { description: "Import not found" },
    409: { description: "Import has active reconciliation links" },
    503: { description: "Runtime unavailable" },
  },
});

const unreconcileLinkRoute = createRoute({
  method: "post",
  path: "/{linkId}/unreconcile",
  tags: ["Bank Reconciliation"],
  request: {
    params: z.object({ linkId: z.string().uuid() }),
    body: { content: { "application/json": { schema: ReasonBodySchema } } },
  },
  responses: {
    200: {
      description: "Reconciliation link unreconciled",
      content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } },
    },
    404: { description: "Link not found" },
    422: { description: "RECONCILIATION_LOCKED or domain error" },
    503: { description: "Runtime unavailable" },
  },
});

const reverseBankTransactionRoute = createRoute({
  method: "post",
  path: "/{entryId}/reverse",
  tags: ["Bank Reconciliation"],
  request: {
    params: z.object({ entryId: z.string().uuid() }),
    body: { content: { "application/json": { schema: ReasonBodySchema } } },
  },
  responses: {
    200: {
      description: "Bank transaction reversed",
      content: {
        "application/json": {
          schema: z.object({
            reversalJournalEntryId: z.string().uuid(),
            effectiveDate: FiscalDateSchema,
            unreconciledLinksCount: z.number().int().nonnegative(),
          }),
        },
      },
    },
    404: { description: "Bank transaction not found" },
    422: { description: "Period soft-closed, locked, or cleared lot error" },
    503: { description: "Runtime unavailable" },
  },
});

// ── Router Factories ──────────────────────────────────────────────────────────

export function createBankAccountRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    app.use("*", requireEntity(db), requirePermission("bank:read"));
    app.use("/", async (c, next) => {
      if (c.req.method === "POST") return requirePermission("bank:reconcile")(c, next);
      return next();
    });
    app.use("/:id", async (c, next) => {
      if (c.req.method === "PATCH") return requirePermission("bank:reconcile")(c, next);
      return next();
    });
    app.use("/:id/imports/*", requirePermission("bank:reconcile"));
    app.use("/:id/imports", async (c, next) => {
      if (c.req.method === "POST") return requirePermission("bank:reconcile")(c, next);
      return next();
    });
    app.use("/:id/reconciliation/link", requirePermission("bank:reconcile"));
    app.use("/:id/reconciliation/settle", requirePermission("bank:reconcile"));
    app.use("/:id/reconciliation/bank-transaction", requirePermission("bank:reconcile"));
    app.use("/:id/reconciliation/ignore", requirePermission("bank:reconcile"));
  }

  app.openapi(listBankAccountsRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const [items, entity] = await Promise.all([
      runtime.bankReconciliation.listBankAccounts(p.orgId, entityId),
      runInOrgTx(runtime.db.db, p.orgId, (tx) =>
        tx
          .selectFrom("sys.entities")
          .select("active_pack_id")
          .where("id", "=", entityId)
          .executeTakeFirst(),
      ),
    ]);
    const presets = entity
      ? runtime.bankReconciliation.resolvePresetsForPack(entity.active_pack_id)
      : [];
    return c.json({ items, presets: presets as unknown as Record<string, unknown>[] }, 200);
  });

  app.openapi(createBankAccountRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = c.req.valid("json");

    // Non-zero opening balance posts an opening_balance JE -> requires approver privilege.
    const isNonZeroOpening = !new Decimal(body.openingBalanceTx).isZero();
    const canApprove = principalHasPermission(p, "drafts:approve", entityId);
    if (isNonZeroOpening && !canApprove) {
      return c.json(
        {
          code: "APPROVER_REQUIRED",
          message:
            "Creating a bank account with a non-zero opening balance requires approver permissions.",
        },
        403,
      );
    }

    try {
      const created = await runtime.bankReconciliation.createBankAccount({
        orgId: p.orgId,
        entityId,
        name: body.name,
        institutionCode: body.institutionCode,
        currency: body.currency,
        ...(body.accountNumberLast4 ? { accountNumberLast4: body.accountNumberLast4 } : {}),
        ...(body.presetId ? { presetId: body.presetId } : {}),
        ...(body.customMapper ? { customMapper: body.customMapper } : {}),
        openingBalanceTx: body.openingBalanceTx,
        openingBalanceDate: body.openingBalanceDate,
        ...(body.openingFxRate ? { openingFxRate: body.openingFxRate } : {}),
        ...(body.allowOverdraft !== undefined ? { allowOverdraft: body.allowOverdraft } : {}),
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
      });
      return c.json(created, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof StatementValidationError) {
        return c.json({ code: err.code, message: err.message, ...(err.details ?? {}) }, 422);
      }
      throw err;
    }
  });

  app.openapi(updateBankAccountRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const updated = await runtime.bankReconciliation.updateBankAccount(p.orgId, entityId, id, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.accountNumberLast4 !== undefined
        ? { accountNumberLast4: body.accountNumberLast4 }
        : {}),
      ...(body.presetId !== undefined ? { presetId: body.presetId } : {}),
      ...(body.customMapper !== undefined ? { customMapper: body.customMapper } : {}),
      ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
    });
    if (!updated) {
      return c.json({ code: "NOT_FOUND", message: "Bank account not found." }, 404);
    }
    return c.json(updated, 200);
  });

  app.openapi(listBankImportsRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const items = await runtime.bankReconciliation.listImports(p.orgId, entityId, id);
    return c.json({ items: items as unknown as Record<string, unknown>[] }, 200);
  });

  app.openapi(previewImportRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    try {
      const parsedReq = await parseMultipartStatementRequest(c.req.raw);
      const preview = await runtime.bankReconciliation.previewStatementImport({
        orgId: p.orgId,
        entityId,
        bankAccountId: id,
        bytes: parsedReq.bytes,
        format: parsedReq.format,
        ...(parsedReq.presetId ? { presetId: parsedReq.presetId } : {}),
        ...(parsedReq.customMapper ? { customMapper: parsedReq.customMapper } : {}),
      });
      return c.json(preview as unknown as Record<string, unknown>, 200);
    } catch (err) {
      if (err instanceof StatementValidationError) {
        return c.json(
          { code: err.code, message: err.message, ...(err.details ?? {}) },
          err.httpStatus === 404 ? 404 : 422,
        );
      }
      throw err;
    }
  });

  app.openapi(commitImportRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    try {
      const parsedReq = await parseMultipartStatementRequest(c.req.raw);
      const committed = await runtime.bankReconciliation.commitStatementImport({
        orgId: p.orgId,
        entityId,
        bankAccountId: id,
        bytes: parsedReq.bytes,
        format: parsedReq.format,
        originalFilename: parsedReq.filename,
        ...(parsedReq.presetId ? { presetId: parsedReq.presetId } : {}),
        ...(parsedReq.customMapper ? { customMapper: parsedReq.customMapper } : {}),
        ...(parsedReq.statementOpeningTx
          ? { statementOpeningTx: parsedReq.statementOpeningTx }
          : {}),
        ...(parsedReq.statementClosingTx
          ? { statementClosingTx: parsedReq.statementClosingTx }
          : {}),
        importedByUserId: p.userId,
      });
      return c.json(committed, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof StatementValidationError) {
        return c.json(
          { code: err.code, message: err.message, ...(err.details ?? {}) },
          err.httpStatus,
        );
      }
      throw err;
    }
  });

  app.openapi(getReconciliationRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const { asOfDate } = c.req.valid("query");
    try {
      const view = await runtime.bankReconciliation.getReconciliationView(
        p.orgId,
        entityId,
        id,
        asOfDate,
      );
      return c.json(
        {
          summary: view.summary as unknown as Record<string, unknown>,
          unmatchedLines: view.unmatchedLines as unknown as Record<string, unknown>[],
          proposals: view.proposals as unknown as Record<string, unknown>[],
        },
        200,
      );
    } catch (err) {
      if (err instanceof StatementValidationError && err.httpStatus === 404) {
        return c.json({ code: err.code, message: err.message }, 404);
      }
      throw err;
    }
  });

  app.openapi(linkReconciliationRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const res = await runtime.bankReconciliation.linkStatementLines({
        orgId: p.orgId,
        entityId,
        bankAccountId: id,
        links: body.links,
        actorUserId: p.userId,
      });
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof StatementValidationError) {
        return c.json({ code: err.code, message: err.message }, 422);
      }
      throw err;
    }
  });

  app.openapi(settleReconciliationRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const res = await runtime.bankReconciliation.settleAndLinkStatementLine({
        orgId: p.orgId,
        entityId,
        bankAccountId: id,
        statementLineId: body.statementLineId,
        direction: body.direction,
        contactId: body.contactId,
        paymentDate: body.paymentDate,
        grossAmountTx: body.grossAmountTx,
        bankFeeTx: body.bankFeeTx,
        whtDeductedTx: body.whtDeductedTx,
        netCashTx: body.netCashTx,
        ...(body.taxBorneBy ? { taxBorneBy: body.taxBorneBy } : {}),
        ...(body.whtIncomeType ? { whtIncomeType: body.whtIncomeType } : {}),
        ...(body.settlementFxRate ? { settlementFxRate: body.settlementFxRate } : {}),
        allocations: body.allocations.map((a) => ({
          documentId: a.documentId,
          allocatedDocCcy: a.allocatedDocCcy,
          ...(a.whtDeductedTx !== undefined ? { whtDeductedTx: a.whtDeductedTx } : {}),
          ...(a.whtIncomeType ? { whtIncomeType: a.whtIncomeType } : {}),
          ...(a.taxBorneBy ? { taxBorneBy: a.taxBorneBy } : {}),
        })),
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
      });
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof StatementValidationError && err.httpStatus === 404) {
        return c.json({ code: err.code, message: err.message }, 404);
      }
      if (
        err instanceof Error &&
        (err.message.startsWith("SETTLEMENT_") || err.message.startsWith("ALLOCATION_"))
      ) {
        return c.json({ code: err.message.split(":")[0], message: err.message }, 422);
      }
      throw err;
    }
  });

  app.openapi(bankTxnReconciliationRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const res = await runtime.bankReconciliation.bookBankTransactionAndLink({
        orgId: p.orgId,
        entityId,
        bankAccountId: id,
        statementLineId: body.statementLineId,
        txnDate: body.txnDate,
        direction: body.direction,
        amountTx: body.amountTx,
        bankFeeTx: body.bankFeeTx,
        counterAccountId: body.counterAccountId,
        ...(body.fxRate ? { fxRate: body.fxRate } : {}),
        ...(body.clearsJournalLineId ? { clearsJournalLineId: body.clearsJournalLineId } : {}),
        memo: body.memo,
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
      });
      return c.json(res, 201);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof StatementValidationError && err.httpStatus === 404) {
        return c.json({ code: err.code, message: err.message }, 404);
      }
      if (err instanceof Error && err.message.startsWith("CLEARING_LOT_")) {
        return c.json({ code: err.message.split(":")[0], message: err.message }, 422);
      }
      throw err;
    }
  });

  app.openapi(ignoreReconciliationRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const res = await runtime.bankReconciliation.ignoreStatementLine({
        orgId: p.orgId,
        entityId,
        bankAccountId: id,
        statementLineId: body.statementLineId,
        reason: body.reason,
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof StatementValidationError && err.httpStatus === 404) {
        return c.json({ code: err.code, message: err.message }, 404);
      }
      throw err;
    }
  });

  return app;
}

export function createBankImportRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    app.use("*", requireEntity(db), requirePermission("bank:reconcile"));
  }

  app.openapi(rollbackImportRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { importId } = c.req.valid("param");
    try {
      const res = await runtime.bankReconciliation.rollbackStatementImport(
        p.orgId,
        entityId,
        importId,
      );
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof StatementValidationError) {
        return c.json(
          { code: err.code, message: err.message, ...(err.details ?? {}) },
          err.httpStatus === 404 ? 404 : 409,
        );
      }
      throw err;
    }
  });

  return app;
}

export function createBankReconciliationLinkRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    app.use("*", requireEntity(db), requirePermission("bank:reconcile"));
  }

  app.openapi(unreconcileLinkRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { linkId } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const res = await runtime.bankReconciliation.unreconcileLink({
        orgId: p.orgId,
        entityId,
        linkId,
        actorUserId: p.userId,
        reason: body.reason,
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof StatementValidationError && err.httpStatus === 404) {
        return c.json({ code: err.code, message: err.message }, 404);
      }
      throw err;
    }
  });

  return app;
}

export function createBankTransactionRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();
  const db = runtime?.db.db;

  if (db) {
    app.use("*", requireEntity(db), requirePermission("bank:reconcile"));
  }

  app.openapi(reverseBankTransactionRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { entryId } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const res = await runtime.orchestrator.reverseBankTransaction({
        orgId: p.orgId,
        entityId,
        journalEntryId: entryId,
        reason: body.reason,
        actor: toHumanPostingActor(p),
        correlationId: c.get("traceId"),
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof LedgerDomainError) {
        return c.json(err.structured, 422);
      }
      if (err instanceof Error && err.message.startsWith("BANK_TRANSACTION_NOT_FOUND")) {
        return c.json({ code: "BANK_TRANSACTION_NOT_FOUND", message: err.message }, 404);
      }
      if (err instanceof Error && err.message.startsWith("BANK_TRANSACTION_")) {
        return c.json({ code: err.message.split(":")[0], message: err.message }, 422);
      }
      throw err;
    }
  });

  return app;
}
