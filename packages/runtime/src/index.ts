import {
  type CommercialDocType,
  type DecimalString,
  todayFiscalDate,
  type UUIDv7,
} from "@zeroerp/contracts";
import type {
  BlobStore,
  ChatBindingRbacPort,
  DocumentSignerPort,
  EInvoiceTransportPort,
  LocalizationPack,
  OpenDocumentMatchPort,
  PdfA3EmbedderPort,
  PdfRendererPort,
  PersistedTaxLineSnapshot,
  TaxSnapshotQueryPort,
  UsageQuotaPort,
  ZeroErpModule,
} from "@zeroerp/contracts/server";
import {
  AttachmentService,
  BankAccountsService,
  CORE_BUILTIN_MODULES,
  ContactService,
  DbAttachmentDedupeAdapter,
  DocumentService,
  EntityCutoverService,
  ExternalEventService,
  ItemService,
  ProcurementService,
  ProcurementSourcingService,
  SalesQuotationService,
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
import { BankReconciliationService, matchPreVatWhtAmount } from "./bank-reconciliation.service.ts";
import { CloseCockpitService, listTaxSnapshotsInTx } from "./close-cockpit.service.ts";
import { ConnectorSyncService } from "./connector-sync.service.ts";
import { CpaPackService } from "./cpa-pack.service.ts";
import { DraftService } from "./drafts.service.ts";
import { EInvoiceService } from "./einvoice.service.ts";
import {
  type CentralBankFxTransport,
  type FxResolverOptions,
  FxResolverService,
} from "./fx-resolver.service.ts";
import { IntegrityWatchdogService } from "./integrity-watchdog.service.ts";
import { DbMcpGateway } from "./mcp-gateway.ts";
import { ModuleRegistry } from "./module-registry.ts";
import { LocalizationPackRegistry } from "./pack-registry.ts";
import { PostingOrchestrator } from "./posting.orchestrator.ts";
import { ProcurementOrchestrator } from "./procurement.orchestrator.ts";
import { TypstPdfRenderer } from "./typst-renderer.ts";
import { UpcasterRegistry } from "./upcasters.ts";

export * from "./approval-challenge.ts";
export * from "./bank-reconciliation.service.ts";
export * from "./close-cockpit.service.ts";
export * from "./connector-sync.service.ts";
export * from "./cpa-pack.service.ts";
export * from "./drafts.service.ts";
export * from "./einvoice.service.ts";
export * from "./email.service.ts";
export * from "./email-templates.ts";
export * from "./fx-resolver.service.ts";
export * from "./integrity-watchdog.service.ts";
export * from "./json-utils.ts";
export * from "./mcp-gateway.ts";
export * from "./module-i18n.ts";
export * from "./module-registry.ts";
export * from "./pack-registry.ts";
export * from "./posting.orchestrator.ts";
export * from "./procurement.orchestrator.ts";
export * from "./secrets-crypto.ts";
export * from "./telemetry.ts";
export * from "./typst-renderer.ts";
export * from "./upcasters.ts";

const DEFAULT_WHT_MATCH_RATES: readonly DecimalString[] = ["0.01", "0.02", "0.03", "0.05"];

export interface CreateRuntimeInput {
  db: ZeroErpDb;
  blobStore: BlobStore;
  packs?: readonly LocalizationPack[];
  modules?: readonly ZeroErpModule[];
  boss?: PgBoss;
  monthlyVisionCap?: number;
  monthlyAssistantCap?: number;
  fxTransport?: CentralBankFxTransport;
  fxResolverOptions?: FxResolverOptions;
  pdfRenderer?: PdfRendererPort;
  pdfA3Embedder?: PdfA3EmbedderPort;
  documentSigner?: DocumentSignerPort | null;
  eInvoiceTransport?: EInvoiceTransportPort;
}

export function createZeroErpRuntime(input: CreateRuntimeInput) {
  const moduleRegistry = new ModuleRegistry([
    coreLedgerModule,
    ...CORE_BUILTIN_MODULES,
    ...(input.packs ?? []),
    ...(input.modules ?? []),
  ]);
  const packRegistry = new LocalizationPackRegistry(
    moduleRegistry
      .getAllModules()
      .filter((mod): mod is LocalizationPack => mod.kind === "localization"),
  );
  const upcasters = new UpcasterRegistry();
  const drafts = new DraftService(upcasters);
  const taxRegistrations = new TaxRegistrationService();
  const cutover = new EntityCutoverService(taxRegistrations);
  const documents = new DocumentService(taxRegistrations);
  const sequences = new SequenceService();
  const procurement = new ProcurementService(sequences);
  const procurementSourcing = new ProcurementSourcingService(sequences, procurement);
  const quotations = new SalesQuotationService(sequences);
  const contacts = new ContactService();
  const items = new ItemService();
  const attachments = new AttachmentService(input.blobStore);
  const attachmentDedupe = new DbAttachmentDedupeAdapter(input.db.workerDb ?? input.db.db);
  const settlements = new SettlementService();
  const bankAccounts = new BankAccountsService();
  const externalEvents = new ExternalEventService();

  const accounts = new AccountService();
  const ledgerPosting = new LedgerPostingService();
  const ledgerQuery = new LedgerQueryService(input.db.db);
  const periods = new FiscalPeriodService();
  const fxRates = new FxRateService();
  const fxResolver = new FxResolverService(input.db.db, fxRates, packRegistry, {
    ...(input.fxResolverOptions ?? {}),
    ...(input.fxTransport ? { transport: input.fxTransport } : {}),
  });
  const ledgerAuditor = new LedgerIntegrityAuditor();
  const watchdog = new IntegrityWatchdogService(input.db.db, ledgerAuditor, input.blobStore);

  const orchestrator = new PostingOrchestrator(
    input.db.db,
    packRegistry,
    documents,
    settlements,
    sequences,
    ledgerPosting,
    periods,
    upcasters,
    input.boss,
    bankAccounts,
    fxResolver,
    procurement,
    quotations,
  );

  const procurementOrchestrator = new ProcurementOrchestrator(
    input.db.db,
    procurement,
    procurementSourcing,
    documents,
    drafts,
    packRegistry,
    fxResolver,
  );

  const pdfRenderer: PdfRendererPort = input.pdfRenderer ?? new TypstPdfRenderer();

  const einvoice = new EInvoiceService(input.db.db, input.blobStore, packRegistry, {
    pdfRenderer,
    ...(input.pdfA3Embedder ? { pdfA3Embedder: input.pdfA3Embedder } : {}),
    ...(input.documentSigner !== undefined ? { documentSigner: input.documentSigner } : {}),
    ...(input.eInvoiceTransport ? { eInvoiceTransport: input.eInvoiceTransport } : {}),
  });

  const bankReconciliation = new BankReconciliationService(
    input.db.db,
    bankAccounts,
    accounts,
    ledgerPosting,
    orchestrator,
    packRegistry,
  );

  const closeCockpit = new CloseCockpitService(
    input.db.db,
    bankAccounts,
    bankReconciliation,
    periods,
    taxRegistrations,
    ledgerAuditor,
    packRegistry,
    watchdog,
  );

  const cpaPack = new CpaPackService(
    input.db.db,
    input.blobStore,
    bankAccounts,
    bankReconciliation,
    ledgerAuditor,
    packRegistry,
  );

  const connectorSync = new ConnectorSyncService(
    input.db.db,
    moduleRegistry,
    externalEvents,
    bankAccounts,
  );

  const monthlyCap =
    input.monthlyVisionCap ?? Number(process.env.ZEROERP_MONTHLY_OCR_CAP ?? "1000");
  // Per-org monthly assistant-turn cap. Read from process env at runtime (not injected via
  // docker-compose, mirroring ZEROERP_MONTHLY_OCR_CAP which compose also does not pass through).
  const monthlyAssistantCap =
    input.monthlyAssistantCap ?? Number(process.env.ZEROERP_MONTHLY_ASSISTANT_CAP ?? "500");

  const usageQuota: UsageQuotaPort = {
    async checkAndConsume(req) {
      const periodMonth = todayFiscalDate().slice(0, 7);
      const targetDb = input.db.workerDb ?? input.db.db;
      const isAssistant = req.metric === "assistant_chat";
      // Behavior-preserving: the vision path keeps the exact same two-metric IN list;
      // the assistant branch counts only its own metric (Increment 1 read-only chat).
      const metricFilter = isAssistant
        ? sql`metric = ${req.metric}`
        : sql`metric IN ('vision_extract', 'vision_escalate')`;
      const cap = isAssistant ? monthlyAssistantCap : monthlyCap;
      return runInOrgTx(targetDb, req.orgId, async (tx) => {
        const usedRes = await sql<{ total: string }>`
          SELECT COALESCE(SUM(units), 0)::text AS total
          FROM sys.org_usage_ledger
          WHERE period_month = ${periodMonth}
            AND ${metricFilter}
        `.execute(tx);
        const used = Number.parseInt(usedRes.rows[0]?.total ?? "0", 10);
        if (used + req.units > cap) {
          return { allowed: false, remaining: Math.max(0, cap - used) };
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
        return { allowed: true, remaining: Math.max(0, cap - used - req.units) };
      });
    },
  };

  const openDocumentMatcher: OpenDocumentMatchPort = {
    async findCandidateMatches(req) {
      const targetDb = input.db.workerDb ?? input.db.db;
      return runInOrgTx(targetDb, req.orgId, async (tx) => {
        const entity = await tx
          .selectFrom("sys.entities")
          .select(["active_pack_id"])
          .where("id", "=", req.entityId)
          .executeTakeFirst();
        const pack =
          entity && packRegistry.has(entity.active_pack_id)
            ? packRegistry.get(entity.active_pack_id)
            : undefined;
        const whtRates = pack?.whtMatchRates ?? DEFAULT_WHT_MATCH_RATES;

        const res = await sql<{
          id: string;
          doc_number: string;
          doc_type: string;
          contact_id: string;
          open_balance_tx: string;
          subtotal_tx: string;
          issue_date: string;
        }>`
          SELECT
            id,
            doc_number,
            doc_type,
            contact_id,
            open_balance_tx::text,
            subtotal_tx::text,
            issue_date::text
          FROM ops.commercial_documents
          WHERE entity_id = ${req.entityId}::uuid
            AND status IN ('posted', 'partially_paid')
            AND currency = ${req.currency}
            AND issue_date BETWEEN (${req.slipDate}::date - interval '45 days')
                               AND (${req.slipDate}::date + interval '3 days')
          ORDER BY ABS(issue_date - ${req.slipDate}::date) ASC
          LIMIT 50
        `.execute(tx);

        const matches: Awaited<ReturnType<OpenDocumentMatchPort["findCandidateMatches"]>> = [];
        for (const r of res.rows) {
          const check = matchPreVatWhtAmount({
            amountTx: req.amount,
            openBalanceTx: r.open_balance_tx,
            subtotalTx: r.subtotal_tx,
            whtMatchRates: whtRates,
          });
          if (!check.matched) continue;
          matches.push({
            documentId: r.id,
            docNumber: r.doc_number,
            docType: r.doc_type as CommercialDocType,
            contactId: r.contact_id,
            openBalanceTx: r.open_balance_tx,
            subtotalTx: r.subtotal_tx,
            impliedWhtTx: check.impliedWhtTx,
            issueDate: r.issue_date,
          });
          if (matches.length >= 5) break;
        }
        return matches;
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
        permissions: string[];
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
        permissions: row.permissions ?? [],
      };
    },
  };

  const createTaxSnapshotPort = (orgId: UUIDv7): TaxSnapshotQueryPort => ({
    async listTaxLinesByMonth(req): Promise<PersistedTaxLineSnapshot[]> {
      return runInOrgTx(input.db.db, orgId, (tx) => listTaxSnapshotsInTx(tx, req));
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
    pdfRenderer,
    packRegistry,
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
    procurement,
    procurementSourcing,
    procurementOrchestrator,
    quotations,
    settlements,
    bankAccounts,
    bankReconciliation,
    closeCockpit,
    cpaPack,
    einvoice,
    connectorSync,
    sequences,
    taxRegistrations,
    cutover,
    externalEvents,
    accounts,
    ledgerPosting,
    ledgerQuery,
    periods,
    fxRates,
    fxResolver,
    usageQuota,
    openDocumentMatcher,
    chatBindingRbac,
    createTaxSnapshotPort,
    createMcpGateway,
  };
}

export type ZeroErpRuntime = ReturnType<typeof createZeroErpRuntime>;
