import type { UUIDv7 } from "@zeroerp/contracts";
import type {
  BlobStore,
  ChatBindingRbacPort,
  OpenDocumentMatchPort,
  PersistedTaxLineSnapshot,
  TaxSnapshotQueryPort,
  UsageQuotaPort,
  ZeroErpModule,
} from "@zeroerp/contracts/server";
import {
  AttachmentService,
  CORE_BUILTIN_MODULES,
  ContactService,
  DbAttachmentDedupeAdapter,
  DocumentService,
  EntityCutoverService,
  ExternalEventService,
  ItemService,
  SequenceService,
  SettlementService,
  TaxRegistrationService,
} from "@zeroerp/core";
import { type PgBoss, runInOrgTx, sql, type ZeroErpDb } from "@zeroerp/db";
import {
  AccountService,
  coreLedgerModule,
  FiscalPeriodService,
  FxRateService,
  LedgerIntegrityAuditor,
  LedgerPostingService,
  LedgerQueryService,
} from "@zeroerp/ledger";
import { DraftService } from "./drafts.service.ts";
import { IntegrityWatchdogService } from "./integrity-watchdog.service.ts";
import { DbMcpGateway } from "./mcp-gateway.ts";
import { ModuleRegistry } from "./module-registry.ts";
import { PostingOrchestrator } from "./posting.orchestrator.ts";
import { UpcasterRegistry } from "./upcasters.ts";

export * from "./drafts.service.ts";
export * from "./integrity-watchdog.service.ts";
export * from "./mcp-gateway.ts";
export * from "./module-registry.ts";
export * from "./posting.orchestrator.ts";
export * from "./telemetry.ts";
export * from "./typst-renderer.ts";
export * from "./upcasters.ts";

export interface CreateRuntimeInput {
  db: ZeroErpDb;
  blobStore: BlobStore;
  modules?: readonly ZeroErpModule[];
  boss?: PgBoss;
  monthlyVisionCap?: number;
}

export function createZeroErpRuntime(input: CreateRuntimeInput) {
  const allModules: ZeroErpModule[] = [
    coreLedgerModule,
    ...CORE_BUILTIN_MODULES,
    ...(input.modules ?? []),
  ];

  const moduleRegistry = new ModuleRegistry(allModules);
  const upcasters = new UpcasterRegistry();
  const drafts = new DraftService(upcasters);
  const taxRegistrations = new TaxRegistrationService();
  const cutover = new EntityCutoverService(taxRegistrations);
  const documents = new DocumentService(taxRegistrations);
  const sequences = new SequenceService();
  const contacts = new ContactService();
  const items = new ItemService();
  const attachments = new AttachmentService(input.blobStore);
  const attachmentDedupe = new DbAttachmentDedupeAdapter(input.db.workerDb ?? input.db.db);
  const settlements = new SettlementService();
  const externalEvents = new ExternalEventService();

  const accounts = new AccountService();
  const ledgerPosting = new LedgerPostingService();
  const ledgerQuery = new LedgerQueryService(input.db.db);
  const periods = new FiscalPeriodService();
  const fxRates = new FxRateService();
  const ledgerAuditor = new LedgerIntegrityAuditor();
  const watchdog = new IntegrityWatchdogService(input.db.db, ledgerAuditor, input.blobStore);

  const orchestrator = new PostingOrchestrator(
    input.db.db,
    moduleRegistry,
    documents,
    sequences,
    ledgerPosting,
    periods,
    upcasters,
    input.boss,
  );

  const monthlyCap =
    input.monthlyVisionCap ?? Number(process.env.ZEROERP_MONTHLY_OCR_CAP ?? "1000");

  const usageQuota: UsageQuotaPort = {
    async checkAndConsume(req) {
      const periodMonth = new Date().toISOString().slice(0, 7);
      const targetDb = input.db.workerDb ?? input.db.db;
      return runInOrgTx(targetDb, req.orgId, async (tx) => {
        const usedRes = await sql<{ total: string }>`
          SELECT COALESCE(SUM(units), 0)::text AS total
          FROM sys.org_usage_ledger
          WHERE period_month = ${periodMonth}
            AND metric IN ('vision_extract', 'vision_escalate')
        `.execute(tx);
        const used = Number.parseInt(usedRes.rows[0]?.total ?? "0", 10);
        if (used + req.units > monthlyCap) {
          return { allowed: false, remaining: Math.max(0, monthlyCap - used) };
        }
        await tx
          .insertInto("sys.org_usage_ledger")
          .values({
            id: (await import("@zeroerp/contracts")).newUuidV7(),
            org_id: req.orgId,
            entity_id: req.entityId,
            period_month: periodMonth,
            metric: req.metric,
            units: req.units,
            input_tokens: req.inputTokens ?? 0,
            output_tokens: req.outputTokens ?? 0,
          })
          .execute();
        return { allowed: true, remaining: Math.max(0, monthlyCap - used - req.units) };
      });
    },
  };

  const openDocumentMatcher: OpenDocumentMatchPort = {
    async findCandidateMatches(req) {
      const targetDb = input.db.workerDb ?? input.db.db;
      return runInOrgTx(targetDb, req.orgId, async (tx) => {
        const res = await sql<{
          id: string;
          doc_number: string;
          open_balance_tx: string;
          issue_date: string;
        }>`
          SELECT id, doc_number, open_balance_tx::text, issue_date::text
          FROM ops.commercial_documents
          WHERE entity_id = ${req.entityId}::uuid
            AND status IN ('posted', 'partially_paid')
            AND currency = ${req.currency}
            AND issue_date BETWEEN (${req.slipDate}::date - interval '45 days')
                               AND (${req.slipDate}::date + interval '3 days')
            AND (
              ABS(open_balance_tx - ${req.amount}::numeric) <= 0.01
              OR ABS((open_balance_tx * 0.97) - ${req.amount}::numeric) <= 0.05
            )
          ORDER BY ABS(issue_date - ${req.slipDate}::date) ASC
          LIMIT 5
        `.execute(tx);
        return res.rows.map((r) => ({
          documentId: r.id,
          docNumber: r.doc_number,
          openBalanceTx: r.open_balance_tx,
          issueDate: r.issue_date,
        }));
      });
    },
  };

  const chatBindingRbac: ChatBindingRbacPort = {
    async resolveSender(channel, externalUserId) {
      const res = await sql<{
        chat_binding_id: string;
        org_id: string;
        entity_id: string;
        user_id: string;
        role: "owner" | "admin" | "accountant" | "member";
        allow_accountant_approve: boolean;
      }>`SELECT * FROM sys.resolve_chat_binding(${channel}, ${externalUserId})`.execute(
        input.db.db,
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        chatBindingId: row.chat_binding_id,
        orgId: row.org_id,
        entityId: row.entity_id,
        userId: row.user_id,
        role: row.role,
        allowAccountantApprove: row.allow_accountant_approve,
      };
    },
  };

  const createTaxSnapshotPort = (orgId: UUIDv7): TaxSnapshotQueryPort => ({
    async listTaxLinesByMonth(req): Promise<PersistedTaxLineSnapshot[]> {
      return runInOrgTx(input.db.db, orgId, async (tx) => {
        let q = tx
          .selectFrom("ops.document_tax_lines as dtl")
          .innerJoin("ops.commercial_documents as cd", (join) =>
            join.onRef("cd.entity_id", "=", "dtl.entity_id").onRef("cd.id", "=", "dtl.document_id"),
          )
          .leftJoin("ops.tax_documents as td", (join) =>
            join
              .onRef("td.entity_id", "=", "dtl.entity_id")
              .onRef("td.id", "=", "dtl.tax_document_id"),
          )
          .select([
            "dtl.document_id",
            "cd.doc_number",
            "td.doc_number as tax_doc_no",
            "td.status as tax_doc_status",
            "dtl.tax_type",
            "dtl.tax_rate",
            "dtl.taxable_base_base_ccy",
            "dtl.tax_amount_base_ccy",
            "dtl.tax_point_date",
            "dtl.tax_month",
            "dtl.tax_reporting_action",
            "dtl.wht_income_type",
            "dtl.pnd_form",
            "dtl.counterparty_tax_id_snapshot",
            "dtl.counterparty_branch_snapshot",
            "dtl.counterparty_name_snapshot",
          ])
          .where("dtl.entity_id", "=", req.entityId)
          .where("dtl.tax_month", "=", req.taxMonth);

        if (req.taxTypes && req.taxTypes.length > 0) {
          q = q.where("dtl.tax_type", "in", [...req.taxTypes]);
        }
        if (!req.includeAmendments) {
          q = q.where("dtl.tax_reporting_action", "=", "normal");
        }

        const rows = await q.orderBy("dtl.tax_point_date", "asc").execute();
        return rows.map((r) => ({
          documentId: r.document_id,
          docNumber: r.doc_number,
          ...(r.tax_doc_no ? { taxDocumentNo: r.tax_doc_no } : {}),
          ...(r.tax_doc_status
            ? { taxDocumentStatus: r.tax_doc_status as "issued" | "cancelled" }
            : {}),
          taxType: r.tax_type,
          taxRate: r.tax_rate,
          taxableBaseBaseCcy: r.taxable_base_base_ccy,
          taxAmountBaseCcy: r.tax_amount_base_ccy,
          taxPointDate: r.tax_point_date,
          taxMonth: r.tax_month,
          taxReportingAction: r.tax_reporting_action as "normal" | "prior_period_amendment",
          ...(r.wht_income_type ? { whtIncomeType: r.wht_income_type } : {}),
          ...(r.pnd_form ? { pndForm: r.pnd_form as "pnd3" | "pnd53" | "pnd54" } : {}),
          ...(r.counterparty_tax_id_snapshot
            ? { counterpartyTaxId: r.counterparty_tax_id_snapshot }
            : {}),
          ...(r.counterparty_branch_snapshot
            ? { counterpartyBranch: r.counterparty_branch_snapshot }
            : {}),
          counterpartyName: r.counterparty_name_snapshot,
        }));
      });
    },
  });

  const createMcpGateway = (orgId: UUIDv7, entityId: UUIDv7, apiKeyId: string) => {
    if (!input.db.mcpDb) {
      throw new Error(
        "DATABASE_MCP_URL (zeroerp_mcp_ro_draft) pool is required for McpGatewayPort",
      );
    }
    return new DbMcpGateway(input.db.mcpDb, drafts, orgId, entityId, apiKeyId);
  };

  return {
    db: input.db,
    blobStore: input.blobStore,
    moduleRegistry,
    upcasters,
    drafts,
    orchestrator,
    watchdog,
    contacts,
    items,
    attachments,
    attachmentDedupe,
    documents,
    settlements,
    sequences,
    taxRegistrations,
    cutover,
    externalEvents,
    accounts,
    ledgerPosting,
    ledgerQuery,
    periods,
    fxRates,
    usageQuota,
    openDocumentMatcher,
    chatBindingRbac,
    createTaxSnapshotPort,
    createMcpGateway,
  };
}

export type ZeroErpRuntime = ReturnType<typeof createZeroErpRuntime>;
