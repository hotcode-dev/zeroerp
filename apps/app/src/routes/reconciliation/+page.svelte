<script lang="ts">
  import { StructuredLedgerApiError, apiFetch } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Empty from "$lib/components/ui/empty";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import * as Select from "$lib/components/ui/select";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import BanIcon from "@lucide/svelte/icons/ban";
  import CheckCircle2Icon from "@lucide/svelte/icons/check-circle-2";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import LandmarkIcon from "@lucide/svelte/icons/landmark";
  import Link2Icon from "@lucide/svelte/icons/link-2";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import Trash2Icon from "@lucide/svelte/icons/trash-2";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface BankAccountItem {
    id: string;
    name: string;
    institutionCode: string;
    accountNumberLast4: string | null;
    currency: string;
    glAccountId: string;
    glAccountCode: string;
    presetId: string | null;
    openingBalanceTx: string;
    openingBalanceDate: string;
    isActive: boolean;
  }

  interface StatementPresetItem {
    id: string;
    label: string;
    institutionCode: string;
  }

  interface ReconSummary {
    bankAccountId: string;
    bankAccountName: string;
    currency: string;
    asOfDate: string;
    openingBalanceTx: string;
    statementClosingTx: string;
    unreconciledStatementLinesTx: string;
    bookClearedLaterTx: string;
    unlinkedInTransitBookTx: string;
    bankBookedLaterTx: string;
    ledgerCashClosingTx: string;
    varianceTx: string;
    unmatchedCount: number;
    partiallyMatchedCount: number;
    matchedCount: number;
    ignoredCount: number;
  }

  interface UnmatchedLineItem {
    id: string;
    importId: string;
    rowNo: number;
    txnDate: string;
    description: string;
    reference: string | null;
    signedAmountTx: string;
    remainingAmountTx: string;
    currency: string;
    status: string;
  }

  interface ProposalItem {
    statementLineId: string;
    tier: 1 | 2 | 3 | 4;
    kind:
      | "link_existing_gl"
      | "settle_open_document"
      | "clear_payout_transit"
      | "book_bank_transaction";
    confidence: number;
    targetId: string;
    label: string;
    suggestedAmountTx: string;
    impliedWhtTx?: string;
    contactId?: string;
    docType?: string;
    counterAccountId?: string;
  }

  interface ImportBatchItem {
    id: string;
    original_filename: string;
    preset_used: string;
    period_start: string | null;
    period_end: string | null;
    row_count: number;
    status: string;
    created_at: string;
  }

  interface PreviewResponse {
    fileSha256: string;
    encodingUsed: string;
    presetUsed: string;
    detectedHeaders: string[];
    rows: Array<{
      rowNo: number;
      txnDate: string;
      description: string;
      reference: string | null;
      signedAmountTx: string;
      isDuplicate: boolean;
    }>;
    skippedDuplicates: number;
    errors: Array<{ rowNo: number; field: string; message: string }>;
    warnings: string[];
    detectedPeriodStart: string | null;
    detectedPeriodEnd: string | null;
  }

  interface AccountOption {
    id: string;
    code: string;
    name_en: string;
    is_active: boolean;
  }

  let bankAccounts = $state<BankAccountItem[]>([]);
  let presets = $state<StatementPresetItem[]>([]);
  let glAccounts = $state<AccountOption[]>([]);
  let selectedBankId = $state("");
  let asOfDate = $state(new Date().toISOString().slice(0, 10));

  let summary = $state<ReconSummary | null>(null);
  let unmatchedLines = $state<UnmatchedLineItem[]>([]);
  let proposals = $state<ProposalItem[]>([]);
  let imports = $state<ImportBatchItem[]>([]);

  let loading = $state(true);
  let refreshing = $state(false);
  let actionBusy = $state(false);

  // Add Bank Account Dialog
  let addBankOpen = $state(false);
  let newBankName = $state("");
  let newBankInstitution = $state("KBANK");
  let newBankCurrency = $state("THB");
  let newBankLast4 = $state("");
  let newBankPreset = $state("wise_csv");
  let newBankOpening = $state("0.00");
  let newBankOpeningDate = $state(new Date().toISOString().slice(0, 10));
  let creatingBank = $state(false);
  let bankFormError = $state("");

  // Import Statement Preview & Commit Dialog
  let importOpen = $state(false);
  let importFile = $state<File | null>(null);
  let importPreset = $state("wise_csv");
  let customDateCol = $state("Date");
  let customDescCol = $state("Description");
  let customRefCol = $state("Reference");
  let customAmountMode = $state<"signed" | "split_debit_credit">("signed");
  let customAmountCol = $state("Amount");
  let customDebitCol = $state("Debit");
  let customCreditCol = $state("Credit");
  let customBalanceCol = $state("");
  let customDateFormat = $state<"ISO" | "DMY" | "MDY" | "D_MMM_Y">("DMY");
  let customYearOffset = $state("");
  let customEncoding = $state<"utf-8" | "windows-874" | "windows-1252">("utf-8");
  let previewData = $state<PreviewResponse | null>(null);
  let previewing = $state(false);
  let committing = $state(false);
  let importError = $state("");

  // Book Direct Bank Entry Dialog
  let bookTarget = $state<UnmatchedLineItem | null>(null);
  let bookCounterAccountId = $state("");
  let bookBankFee = $state("0.00");
  let bookClearsLineId = $state("");
  let bookMemo = $state("");
  let booking = $state(false);

  interface ConnectorConnectionItem {
    id: string;
    connectorId: string;
    displayName: string;
    bankAccountId: string | null;
    status: "active" | "paused" | "error";
    lastSyncStatus: string | null;
    lastSyncedAt: string | null;
    lastError: string | null;
  }

  interface AvailableConnectorItem {
    id: string;
    provider: string;
    version: string;
  }

  // Ignore Statement Line Dialog
  let ignoreTarget = $state<UnmatchedLineItem | null>(null);
  let ignoreReason = $state("");
  let ignoring = $state(false);

  // External Connectors (Stripe / Wise)
  let connectors = $state<ConnectorConnectionItem[]>([]);
  let availableConnectors = $state<AvailableConnectorItem[]>([]);
  let addConnectorOpen = $state(false);
  let newConnectorId = $state("connector.stripe");
  let newConnectorName = $state("");
  let newConnectorBankId = $state("");
  let creatingConnector = $state(false);
  let syncingConnectorId = $state<string | null>(null);

  const selectedBank = $derived(bankAccounts.find((b) => b.id === selectedBankId) ?? null);
  const proposalsByLine = $derived.by(() => {
    const map = new Map<string, ProposalItem[]>();
    for (const p of proposals) {
      const list = map.get(p.statementLineId);
      if (list) list.push(p);
      else map.set(p.statementLineId, [p]);
    }
    return map;
  });
  const isVarianceZero = $derived(summary !== null && Number(summary.varianceTx) === 0);

  async function loadAccountsAndInit() {
    loading = true;
    try {
      const [bRes, aRes, cRes] = await Promise.all([
        apiFetch<{ items: BankAccountItem[]; presets?: StatementPresetItem[] }>(
          "/api/v1/bank-accounts",
        ),
        apiFetch<{ items: AccountOption[] }>("/api/v1/ledger/accounts").catch(() => ({
          items: [],
        })),
        apiFetch<{
          items: ConnectorConnectionItem[];
          available: AvailableConnectorItem[];
        }>("/api/v1/connectors").catch(() => ({ items: [], available: [] })),
      ]);
      bankAccounts = bRes.items;
      connectors = cRes.items;
      availableConnectors = cRes.available;
      presets = bRes.presets ?? [
        { id: "wise_csv", label: "Wise Business CSV", institutionCode: "WISE" },
        { id: "stripe_balance_csv", label: "Stripe Balance Transactions CSV", institutionCode: "STRIPE" },
      ];
      glAccounts = aRes.items.filter((a) => a.is_active);
      if (!selectedBankId && bankAccounts.length > 0) {
        selectedBankId = bankAccounts[0]!.id;
      }
      if (selectedBankId) {
        await loadReconciliation(selectedBankId);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  async function loadReconciliation(bankId: string) {
    if (!bankId) return;
    refreshing = true;
    try {
      const [recRes, impRes] = await Promise.all([
        apiFetch<{
          summary: ReconSummary;
          unmatchedLines: UnmatchedLineItem[];
          proposals: ProposalItem[];
        }>(`/api/v1/bank-accounts/${bankId}/reconciliation?asOfDate=${asOfDate}`),
        apiFetch<{ items: ImportBatchItem[] }>(`/api/v1/bank-accounts/${bankId}/imports`),
      ]);
      summary = recRes.summary;
      unmatchedLines = recRes.unmatchedLines;
      proposals = recRes.proposals;
      imports = impRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      refreshing = false;
    }
  }

  onMount(() => {
    void loadAccountsAndInit();
  });

  async function handleCreateBank(e: SubmitEvent) {
    e.preventDefault();
    if (!newBankName.trim() || creatingBank) return;
    bankFormError = "";
    creatingBank = true;
    try {
      const created = await apiFetch<BankAccountItem>("/api/v1/bank-accounts", {
        method: "POST",
        body: JSON.stringify({
          name: newBankName.trim(),
          institutionCode: newBankInstitution.trim().toUpperCase(),
          currency: newBankCurrency.trim().toUpperCase(),
          ...(newBankLast4.trim() ? { accountNumberLast4: newBankLast4.trim() } : {}),
          ...(newBankPreset && newBankPreset !== "custom" ? { presetId: newBankPreset } : {}),
          openingBalanceTx: newBankOpening.trim() || "0.00",
          openingBalanceDate: newBankOpeningDate,
        }),
      });
      toast.success(workspace.t.toasts.bankAccountCreated);
      addBankOpen = false;
      newBankName = "";
      newBankLast4 = "";
      newBankOpening = "0.00";
      selectedBankId = created.id;
      await loadAccountsAndInit();
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        bankFormError = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        bankFormError = err instanceof Error ? err.message : workspace.t.toasts.updateFailed;
      }
    } finally {
      creatingBank = false;
    }
  }

  function buildImportFormData(): FormData {
    const fd = new FormData();
    if (importFile) fd.set("file", importFile);
    if (importPreset === "custom") {
      const mapper: Record<string, unknown> = {
        headerRowIndex: 0,
        dateColumn: customDateCol.trim(),
        dateFormat: customDateFormat,
        fallbackEncoding: customEncoding,
        descriptionColumn: customDescCol.trim(),
        amountMode: customAmountMode,
        ...(customRefCol.trim() ? { referenceColumn: customRefCol.trim() } : {}),
        ...(customAmountMode === "signed"
          ? { amountColumn: customAmountCol.trim() }
          : { debitColumn: customDebitCol.trim(), creditColumn: customCreditCol.trim() }),
        ...(customBalanceCol.trim() ? { balanceColumn: customBalanceCol.trim() } : {}),
        ...(customYearOffset.trim() ? { yearOffset: Number.parseInt(customYearOffset.trim(), 10) } : {}),
      };
      fd.set("customMapper", JSON.stringify(mapper));
    } else if (importPreset) {
      fd.set("presetId", importPreset);
    }
    return fd;
  }

  async function handlePreviewCsv() {
    if (!selectedBankId || !importFile || previewing) return;
    importError = "";
    previewing = true;
    try {
      previewData = await apiFetch<PreviewResponse>(
        `/api/v1/bank-accounts/${selectedBankId}/imports/preview`,
        {
          method: "POST",
          body: buildImportFormData(),
        },
      );
    } catch (err) {
      importError = err instanceof Error ? err.message : workspace.t.toasts.csvImportFailed;
    } finally {
      previewing = false;
    }
  }

  async function handleCommitCsv(e: SubmitEvent) {
    e.preventDefault();
    if (!selectedBankId || !importFile || committing) return;
    importError = "";
    committing = true;
    try {
      const res = await apiFetch<{
        importId: string;
        importedCount: number;
        skippedDuplicates: number;
      }>(`/api/v1/bank-accounts/${selectedBankId}/imports`, {
        method: "POST",
        body: buildImportFormData(),
      });
      toast.success(
        `${workspace.t.toasts.statementImported} (${res.importedCount} rows, ${res.skippedDuplicates} duplicates skipped)`,
      );
      importOpen = false;
      importFile = null;
      previewData = null;
      await loadReconciliation(selectedBankId);
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        importError = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        importError = err instanceof Error ? err.message : workspace.t.toasts.csvImportFailed;
      }
    } finally {
      committing = false;
    }
  }

  async function handleRollbackImport(importId: string) {
    if (actionBusy) return;
    actionBusy = true;
    try {
      await apiFetch(`/api/v1/bank-imports/${importId}/rollback`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      toast.success(workspace.t.toasts.statementRolledBack);
      await loadReconciliation(selectedBankId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      actionBusy = false;
    }
  }

  async function applyProposal(line: UnmatchedLineItem, prop: ProposalItem) {
    if (!selectedBankId || actionBusy) return;
    actionBusy = true;
    try {
      const isInbound = Number(line.remainingAmountTx) > 0;
      if (prop.kind === "link_existing_gl") {
        await apiFetch(`/api/v1/bank-accounts/${selectedBankId}/reconciliation/link`, {
          method: "POST",
          body: JSON.stringify({
            links: [
              {
                statementLineId: line.id,
                journalLineId: prop.targetId,
                allocatedAmountTx: prop.suggestedAmountTx,
              },
            ],
          }),
        });
        toast.success(workspace.t.toasts.reconciliationLinked);
      } else if (prop.kind === "settle_open_document" && prop.contactId) {
        const netAbs = line.remainingAmountTx.replace(/^-/, "");
        const wht = prop.impliedWhtTx ?? "0.00";
        await apiFetch(`/api/v1/bank-accounts/${selectedBankId}/reconciliation/settle`, {
          method: "POST",
          body: JSON.stringify({
            statementLineId: line.id,
            direction: isInbound ? "inbound" : "outbound",
            contactId: prop.contactId,
            paymentDate: line.txnDate,
            grossAmountTx: prop.suggestedAmountTx,
            bankFeeTx: "0.00",
            whtDeductedTx: wht,
            netCashTx: netAbs,
            allocations: [{ documentId: prop.targetId, allocatedDocCcy: prop.suggestedAmountTx }],
          }),
        });
        toast.success(workspace.t.toasts.settlementPosted);
      } else if (prop.kind === "clear_payout_transit" && prop.counterAccountId) {
        await apiFetch(`/api/v1/bank-accounts/${selectedBankId}/reconciliation/bank-transaction`, {
          method: "POST",
          body: JSON.stringify({
            statementLineId: line.id,
            txnDate: line.txnDate,
            direction: isInbound ? "inbound" : "outbound",
            amountTx: prop.suggestedAmountTx,
            bankFeeTx: "0.00",
            counterAccountId: prop.counterAccountId,
            clearsJournalLineId: prop.targetId,
            memo: line.description,
          }),
        });
        toast.success(workspace.t.toasts.reconciliationLinked);
      } else if (prop.kind === "book_bank_transaction" && prop.counterAccountId) {
        openBookDialog(line, prop.counterAccountId);
        return;
      }
      await loadReconciliation(selectedBankId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      actionBusy = false;
    }
  }

  function openBookDialog(line: UnmatchedLineItem, defaultCounterAcct = "") {
    bookTarget = line;
    bookCounterAccountId = defaultCounterAcct || glAccounts[0]?.id || "";
    bookBankFee = "0.00";
    bookClearsLineId = "";
    bookMemo = line.description;
  }

  async function handleBookSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!bookTarget || !selectedBankId || !bookCounterAccountId || booking) return;
    booking = true;
    try {
      const isInbound = Number(bookTarget.remainingAmountTx) > 0;
      const amtAbs = bookTarget.remainingAmountTx.replace(/^-/, "");
      await apiFetch(`/api/v1/bank-accounts/${selectedBankId}/reconciliation/bank-transaction`, {
        method: "POST",
        body: JSON.stringify({
          statementLineId: bookTarget.id,
          txnDate: bookTarget.txnDate,
          direction: isInbound ? "inbound" : "outbound",
          amountTx: amtAbs,
          bankFeeTx: bookBankFee.trim() || "0.00",
          counterAccountId: bookCounterAccountId,
          ...(bookClearsLineId.trim() ? { clearsJournalLineId: bookClearsLineId.trim() } : {}),
          memo: bookMemo.trim() || bookTarget.description,
        }),
      });
      toast.success(workspace.t.toasts.reconciliationLinked);
      bookTarget = null;
      await loadReconciliation(selectedBankId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      booking = false;
    }
  }

  async function handleIgnoreSubmit(e: SubmitEvent) {
    e.preventDefault();
    if (!ignoreTarget || !selectedBankId || !ignoreReason.trim() || ignoring) return;
    ignoring = true;
    try {
      await apiFetch(`/api/v1/bank-accounts/${selectedBankId}/reconciliation/ignore`, {
        method: "POST",
        body: JSON.stringify({
          statementLineId: ignoreTarget.id,
          reason: ignoreReason.trim(),
        }),
      });
      toast.success(workspace.t.toasts.statementLineIgnored);
      ignoreTarget = null;
      ignoreReason = "";
      await loadReconciliation(selectedBankId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.updateFailed);
    } finally {
      ignoring = false;
    }
  }

  async function refreshConnectors() {
    try {
      const cRes = await apiFetch<{
        items: ConnectorConnectionItem[];
        available: AvailableConnectorItem[];
      }>("/api/v1/connectors");
      connectors = cRes.items;
      availableConnectors = cRes.available;
    } catch {
      // Ignore if connectors endpoint is unavailable
    }
  }

  async function handleCreateConnector(e: SubmitEvent) {
    e.preventDefault();
    if (!newConnectorName.trim()) return;
    creatingConnector = true;
    try {
      const linkedBank = bankAccounts.find((b) => b.id === newConnectorBankId);
      await apiFetch("/api/v1/connectors", {
        method: "POST",
        body: JSON.stringify({
          connectorId: newConnectorId,
          displayName: newConnectorName.trim(),
          bankAccountId: newConnectorBankId || null,
          config: linkedBank ? { currency: linkedBank.currency } : {},
        }),
      });
      toast.success(workspace.t.reconciliation.connectorCreatedToast);
      addConnectorOpen = false;
      newConnectorName = "";
      await refreshConnectors();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.saveFailed);
    } finally {
      creatingConnector = false;
    }
  }

  async function handleSyncConnector(conn: ConnectorConnectionItem) {
    syncingConnectorId = conn.id;
    try {
      const res = await apiFetch<{
        fetched: number;
        inserted: number;
        statementLinesCreated: number;
        skippedLockedPeriod: number;
      }>(`/api/v1/connectors/${conn.id}/sync`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      toast.success(
        `${workspace.t.reconciliation.connectorSyncedToast}: ${res.fetched} fetched, ${res.statementLinesCreated} line(s) added`,
      );
      await refreshConnectors();
      if (selectedBankId) {
        await loadReconciliation(selectedBankId);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      syncingConnectorId = null;
    }
  }

  async function handleDeleteConnector(connId: string) {
    actionBusy = true;
    try {
      await apiFetch(`/api/v1/connectors/${connId}`, { method: "DELETE" });
      toast.success(workspace.t.reconciliation.connectorRemovedToast);
      await refreshConnectors();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.saveFailed);
    } finally {
      actionBusy = false;
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.reconciliation} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.reconciliation.title}</h1>
      <p class="text-muted-foreground text-sm">{workspace.t.reconciliation.subtitle}</p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <Button
        id="recon-add-bank-btn"
        data-testid="recon-add-bank-btn"
        variant="outline"
        size="sm"
        onclick={() => (addBankOpen = true)}
      >
        <PlusIcon data-icon="inline-start" />
        {workspace.t.reconciliation.addBankAccount}
      </Button>
      {#if selectedBank}
        <Button
          id="recon-import-statement-btn"
          data-testid="recon-import-statement-btn"
          size="sm"
          onclick={() => {
            importPreset = selectedBank.presetId ?? "wise_csv";
            previewData = null;
            importError = "";
            importOpen = true;
          }}
        >
          <FileSpreadsheetIcon data-icon="inline-start" />
          {workspace.t.reconciliation.importStatement}
        </Button>
      {/if}
    </div>
  </div>

  {#if loading}
    <div class="flex flex-col gap-3">
      <Skeleton class="h-24 w-full" />
      <Skeleton class="h-64 w-full" />
    </div>
  {:else if bankAccounts.length === 0}
    <Empty.Root class="bg-card border py-12">
      <Empty.Header>
        <Empty.Media variant="icon">
          <LandmarkIcon />
        </Empty.Media>
        <Empty.Title>{workspace.t.reconciliation.noAccountsTitle}</Empty.Title>
        <Empty.Description>{workspace.t.reconciliation.noAccountsDesc}</Empty.Description>
      </Empty.Header>
      <Empty.Content>
        <Button
          id="recon-empty-add-bank-btn"
          data-testid="recon-empty-add-bank-btn"
          size="sm"
          onclick={() => (addBankOpen = true)}
        >
          <PlusIcon data-icon="inline-start" />
          {workspace.t.reconciliation.addBankAccount}
        </Button>
      </Empty.Content>
    </Empty.Root>
  {:else}
    <!-- Bank Account & As-Of Selector Bar -->
    <div class="flex flex-wrap items-end gap-3">
      <div class="min-w-64 flex-1 sm:max-w-sm">
        <Field.Field>
          <Field.FieldLabel for="recon-bank-select">
            {workspace.t.reconciliation.selectAccount}
          </Field.FieldLabel>
          <Select.Root
            type="single"
            value={selectedBankId}
            onValueChange={(v) => {
              if (v) {
                selectedBankId = v;
                void loadReconciliation(v);
              }
            }}
          >
            <Select.Trigger id="recon-bank-select" class="w-full">
              <span class="truncate">
                {selectedBank
                  ? `${selectedBank.glAccountCode} · ${selectedBank.name} (${selectedBank.currency})`
                  : workspace.t.reconciliation.selectAccount}
              </span>
            </Select.Trigger>
            <Select.Content>
              {#each bankAccounts as ba (ba.id)}
                <Select.Item
                  value={ba.id}
                  label={`${ba.glAccountCode} · ${ba.name} (${ba.currency})`}
                >
                  <span class="font-numeric text-muted-foreground mr-2 text-xs">
                    {ba.glAccountCode}
                  </span>
                  <span>{ba.name}</span>
                  <Badge variant="secondary" class="font-numeric ml-auto text-[10px]">
                    {ba.currency}
                  </Badge>
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </Field.Field>
      </div>

      <div class="w-44">
        <Field.Field>
          <Field.FieldLabel for="recon-as-of">
            {workspace.t.reconciliation.asOfDate}
          </Field.FieldLabel>
          <Input
            id="recon-as-of"
            type="date"
            class="font-numeric"
            bind:value={asOfDate}
            onchange={() => void loadReconciliation(selectedBankId)}
          />
        </Field.Field>
      </div>

      <Button
        variant="outline"
        size="sm"
        onclick={() => void loadReconciliation(selectedBankId)}
        disabled={refreshing}
      >
        <RefreshCwIcon data-icon="inline-start" class={refreshing ? "animate-spin" : ""} />
        {workspace.t.common.refresh}
      </Button>
    </div>

    <!-- 0.00 Variance Status Bar -->
    {#if summary}
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card.Root>
          <Card.Header class="pb-2">
            <Card.Description class="text-xs">
              {workspace.t.reconciliation.statementClosing}
            </Card.Description>
            <Card.Title class="font-numeric text-lg">
              {summary.currency} {formatMoneyDisplay(summary.statementClosingTx)}
            </Card.Title>
          </Card.Header>
        </Card.Root>

        <Card.Root>
          <Card.Header class="pb-2">
            <Card.Description class="text-xs">
              {workspace.t.reconciliation.unreconciledLines}
            </Card.Description>
            <Card.Title class="font-numeric text-lg">
              {summary.currency} {formatMoneyDisplay(summary.unreconciledStatementLinesTx)}
            </Card.Title>
          </Card.Header>
        </Card.Root>

        <Card.Root>
          <Card.Header class="pb-2">
            <Card.Description class="text-xs">
              {workspace.t.reconciliation.inTransitBook}
            </Card.Description>
            <Card.Title class="font-numeric text-lg">
              {summary.currency} {formatMoneyDisplay(summary.bookClearedLaterTx)}
            </Card.Title>
          </Card.Header>
        </Card.Root>

        <Card.Root>
          <Card.Header class="pb-2">
            <Card.Description class="text-xs">
              {workspace.t.reconciliation.ledgerClosing}
            </Card.Description>
            <Card.Title class="font-numeric text-lg">
              {summary.currency} {formatMoneyDisplay(summary.ledgerCashClosingTx)}
            </Card.Title>
          </Card.Header>
        </Card.Root>

        <Card.Root class={isVarianceZero ? "border-success/40" : "border-warning/60"}>
          <Card.Header class="pb-2">
            <Card.Description class="flex items-center justify-between text-xs">
              <span>{workspace.t.reconciliation.varianceLabel}</span>
              <Badge variant={isVarianceZero ? "success" : "warning"}>
                {isVarianceZero
                  ? workspace.t.reconciliation.varianceBalanced
                  : workspace.t.reconciliation.varianceOff}
              </Badge>
            </Card.Description>
            <Card.Title class="font-numeric text-lg">
              {summary.currency} {formatMoneyDisplay(summary.varianceTx)}
            </Card.Title>
          </Card.Header>
        </Card.Root>
      </div>
    {/if}

    <!-- Unmatched Bank Statement Lines & Proposals -->
    <Card.Root>
      <Card.Header>
        <div class="flex items-center gap-2">
          <Card.Title class="text-base">{workspace.t.reconciliation.unmatchedTitle}</Card.Title>
          <Badge variant={unmatchedLines.length > 0 ? "warning" : "success"} class="font-numeric">
            {unmatchedLines.length}
          </Badge>
        </div>
        <Card.Description>{workspace.t.reconciliation.unmatchedDesc}</Card.Description>
      </Card.Header>
      <Card.Content>
        {#if unmatchedLines.length === 0}
          <Empty.Root class="border border-dashed py-8">
            <Empty.Header>
              <Empty.Media variant="icon">
                <CheckCircle2Icon />
              </Empty.Media>
              <Empty.Title>{workspace.t.reconciliation.allMatchedTitle}</Empty.Title>
              <Empty.Description>{workspace.t.reconciliation.allMatchedDesc}</Empty.Description>
            </Empty.Header>
          </Empty.Root>
        {:else}
          <div class="overflow-x-auto rounded-lg border">
            <Table.Root>
              <Table.Header>
                <Table.Row class="bg-muted/40 hover:bg-muted/40">
                  <Table.Head class="w-28">{workspace.t.reconciliation.colDate}</Table.Head>
                  <Table.Head>{workspace.t.reconciliation.colDescription}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.reconciliation.colAmount}</Table.Head>
                  <Table.Head>{workspace.t.reconciliation.colProposal}</Table.Head>
                  <Table.Head class="text-right">{workspace.t.reconciliation.colActions}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each unmatchedLines as line (line.id)}
                  {@const lineProposals = proposalsByLine.get(line.id) ?? []}
                  {@const topProp = lineProposals[0]}
                  <Table.Row>
                    <Table.Cell class="font-numeric text-xs font-medium">{line.txnDate}</Table.Cell>
                    <Table.Cell>
                      <div class="flex flex-col">
                        <span class="text-sm font-medium">{line.description}</span>
                        {#if line.reference}
                          <span class="text-muted-foreground font-mono text-xs">{line.reference}</span>
                        {/if}
                      </div>
                    </Table.Cell>
                    <Table.Cell class="font-numeric text-right font-semibold">
                      {line.currency} {formatMoneyDisplay(line.remainingAmountTx)}
                    </Table.Cell>
                    <Table.Cell>
                      {#if topProp}
                        <div class="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" class="font-numeric text-[10px]">
                            T{topProp.tier}
                          </Badge>
                          <span class="text-xs">{topProp.label}</span>
                        </div>
                      {:else}
                        <span class="text-muted-foreground text-xs">—</span>
                      {/if}
                    </Table.Cell>
                    <Table.Cell class="text-right">
                      <div class="flex flex-wrap items-center justify-end gap-1.5">
                        {#if topProp}
                          <Button
                            size="xs"
                            disabled={actionBusy}
                            onclick={() => void applyProposal(line, topProp)}
                          >
                            <Link2Icon data-icon="inline-start" />
                            {topProp.kind === "link_existing_gl"
                              ? workspace.t.reconciliation.actionLink
                              : topProp.kind === "settle_open_document"
                                ? workspace.t.reconciliation.actionSettle
                                : topProp.kind === "clear_payout_transit"
                                  ? workspace.t.reconciliation.actionClearTransit
                                  : workspace.t.reconciliation.actionBook}
                          </Button>
                        {/if}
                        <Button
                          size="xs"
                          variant="outline"
                          disabled={actionBusy}
                          onclick={() => openBookDialog(line)}
                        >
                          {workspace.t.reconciliation.actionBook}
                        </Button>
                        <Button
                          size="xs"
                          variant="ghost"
                          disabled={actionBusy}
                          onclick={() => {
                            ignoreTarget = line;
                            ignoreReason = "";
                          }}
                        >
                          <BanIcon data-icon="inline-start" />
                          {workspace.t.reconciliation.actionIgnore}
                        </Button>
                      </div>
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </div>
        {/if}
      </Card.Content>
    </Card.Root>

    <!-- Import Batches & Atomic Rollback -->
    <Card.Root>
      <Card.Header>
        <Card.Title class="text-base">{workspace.t.reconciliation.batchesTitle}</Card.Title>
        <Card.Description>{workspace.t.reconciliation.batchesDesc}</Card.Description>
      </Card.Header>
      <Card.Content>
        {#if imports.length === 0}
          <p class="text-muted-foreground text-sm">{workspace.t.reconciliation.noBatches}</p>
        {:else}
          <div class="flex flex-col gap-2">
            {#each imports as batch (batch.id)}
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-medium">{batch.original_filename}</span>
                  <Badge variant="outline" class="font-mono text-[10px]">{batch.preset_used}</Badge>
                  <Badge variant={batch.status === "active" ? "success" : "secondary"}>
                    {batch.status}
                  </Badge>
                  <span class="text-muted-foreground font-numeric">
                    {batch.row_count} rows · {batch.period_start ?? "—"} → {batch.period_end ?? "—"}
                  </span>
                </div>
                {#if batch.status === "active"}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={actionBusy}
                    onclick={() => void handleRollbackImport(batch.id)}
                  >
                    <RotateCcwIcon data-icon="inline-start" />
                    {workspace.t.reconciliation.rollbackBatch}
                  </Button>
                {/if}
              </div>
            {/each}
          </div>
        {/if}
      </Card.Content>
    </Card.Root>

    <!-- External Connectors (Stripe / Wise) -->
    <Card.Root>
      <Card.Header class="flex flex-row items-start justify-between gap-3">
        <div class="flex flex-col gap-1">
          <Card.Title class="text-base">{workspace.t.reconciliation.connectorsTitle}</Card.Title>
          <Card.Description>{workspace.t.reconciliation.connectorsDesc}</Card.Description>
        </div>
        <Button
          size="xs"
          variant="outline"
          onclick={() => {
            newConnectorId = availableConnectors[0]?.id ?? "connector.stripe";
            newConnectorBankId = selectedBankId || bankAccounts[0]?.id || "";
            newConnectorName = "";
            addConnectorOpen = true;
          }}
        >
          <PlusIcon data-icon="inline-start" />
          {workspace.t.reconciliation.addConnector}
        </Button>
      </Card.Header>
      <Card.Content>
        {#if connectors.length === 0}
          <p class="text-muted-foreground text-sm">{workspace.t.reconciliation.noConnectors}</p>
        {:else}
          <div class="flex flex-col gap-2">
            {#each connectors as conn (conn.id)}
              {@const linkedAcct = bankAccounts.find((b) => b.id === conn.bankAccountId)}
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-medium">{conn.displayName}</span>
                  <Badge variant="outline" class="font-mono text-[10px]">{conn.connectorId}</Badge>
                  <Badge variant={conn.status === "active" ? "success" : "secondary"}>
                    {conn.status}
                  </Badge>
                  {#if linkedAcct}
                    <span class="text-muted-foreground">
                      {linkedAcct.name} ({linkedAcct.currency})
                    </span>
                  {/if}
                  {#if conn.lastSyncedAt}
                    <span class="text-muted-foreground font-numeric">
                      · {conn.lastSyncedAt.slice(0, 16).replace("T", " ")}
                    </span>
                  {/if}
                </div>
                <div class="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={syncingConnectorId !== null || actionBusy}
                    onclick={() => void handleSyncConnector(conn)}
                  >
                    <RefreshCwIcon
                      data-icon="inline-start"
                      class={syncingConnectorId === conn.id ? "animate-spin" : ""}
                    />
                    {syncingConnectorId === conn.id
                      ? workspace.t.reconciliation.connectorSyncing
                      : workspace.t.reconciliation.connectorSyncNow}
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={actionBusy}
                    onclick={() => void handleDeleteConnector(conn.id)}
                  >
                    <Trash2Icon class="size-3.5" />
                    <span class="sr-only">{workspace.t.reconciliation.connectorRemove}</span>
                  </Button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </Card.Content>
    </Card.Root>
  {/if}

  <!-- Add Connector Dialog -->
  <Dialog.Root bind:open={addConnectorOpen}>
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.reconciliation.addConnector}</Dialog.Title>
        <Dialog.Description>{workspace.t.reconciliation.connectorsDesc}</Dialog.Description>
      </Dialog.Header>
      <form onsubmit={handleCreateConnector} class="flex flex-col gap-3">
        <Field.Field>
          <Field.FieldLabel for="conn-provider">
            {workspace.t.reconciliation.connectorProvider}
          </Field.FieldLabel>
          <Select.Root
            type="single"
            value={newConnectorId}
            onValueChange={(v) => {
              if (v) newConnectorId = v;
            }}
          >
            <Select.Trigger id="conn-provider" class="w-full">
              <span>{newConnectorId}</span>
            </Select.Trigger>
            <Select.Content>
              {#each availableConnectors.length > 0 ? availableConnectors : [{ id: "connector.stripe", provider: "stripe", version: "0.1.0" }, { id: "connector.wise", provider: "wise", version: "0.1.0" }] as avail (avail.id)}
                <Select.Item value={avail.id} label={`${avail.provider} (${avail.id})`}>
                  {avail.provider} ({avail.id})
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="conn-name">
            {workspace.t.reconciliation.connectorName}
          </Field.FieldLabel>
          <Input
            id="conn-name"
            required
            placeholder="e.g. Stripe USD Live"
            bind:value={newConnectorName}
          />
        </Field.Field>

        <Field.Field>
          <Field.FieldLabel for="conn-bank">
            {workspace.t.reconciliation.connectorBankAccount}
          </Field.FieldLabel>
          <Select.Root
            type="single"
            value={newConnectorBankId}
            onValueChange={(v) => {
              if (v) newConnectorBankId = v;
            }}
          >
            <Select.Trigger id="conn-bank" class="w-full">
              <span>
                {bankAccounts.find((b) => b.id === newConnectorBankId)?.name ??
                  workspace.t.reconciliation.selectAccount}
              </span>
            </Select.Trigger>
            <Select.Content>
              {#each bankAccounts as ba (ba.id)}
                <Select.Item value={ba.id} label={`${ba.name} (${ba.currency})`}>
                  {ba.name} ({ba.currency})
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
        </Field.Field>

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (addConnectorOpen = false)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={creatingConnector}>
            {#if creatingConnector}
              <Spinner class="size-3.5" />
            {/if}
            {workspace.t.common.create}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Add Bank Account Dialog -->
  <Dialog.Root
    open={addBankOpen}
    onOpenChange={(next) => {
      if (!next) addBankOpen = false;
    }}
  >
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.reconciliation.createAccountTitle}</Dialog.Title>
        <Dialog.Description>{workspace.t.reconciliation.createAccountDesc}</Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleCreateBank}>
        {#if bankFormError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>{workspace.t.common.error}</Alert.Title>
            <Alert.Description>{bankFormError}</Alert.Description>
          </Alert.Root>
        {/if}
        <Field.FieldGroup>
          <Field.Field>
            <Field.FieldLabel for="bank-name">{workspace.t.reconciliation.accountName}</Field.FieldLabel>
            <Input id="bank-name" bind:value={newBankName} placeholder="e.g. KBank THB" required />
          </Field.Field>
          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="bank-inst">{workspace.t.reconciliation.institutionCode}</Field.FieldLabel>
              <Input id="bank-inst" bind:value={newBankInstitution} placeholder="KBANK / WISE" required />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="bank-ccy">{workspace.t.common.currency}</Field.FieldLabel>
              <Input id="bank-ccy" maxlength={3} class="font-numeric uppercase" bind:value={newBankCurrency} required />
            </Field.Field>
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="bank-open-bal">{workspace.t.reconciliation.openingBalance}</Field.FieldLabel>
              <Input id="bank-open-bal" inputmode="decimal" class="font-numeric" bind:value={newBankOpening} />
            </Field.Field>
            <Field.Field>
              <Field.FieldLabel for="bank-open-date">{workspace.t.reconciliation.openingDate}</Field.FieldLabel>
              <Input id="bank-open-date" type="date" class="font-numeric" bind:value={newBankOpeningDate} required />
            </Field.Field>
          </div>
          <Field.Field>
            <Field.FieldLabel for="bank-last4">{workspace.t.reconciliation.accountLast4}</Field.FieldLabel>
            <Input id="bank-last4" maxlength={8} class="font-numeric" bind:value={newBankLast4} />
          </Field.Field>
        </Field.FieldGroup>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (addBankOpen = false)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={creatingBank || !newBankName.trim()}>
            {#if creatingBank}
              <Spinner data-icon="inline-start" />
              {workspace.t.common.creating}
            {:else}
              {workspace.t.common.create}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Import CSV Statement Preview & Commit Dialog -->
  <Dialog.Root
    open={importOpen}
    onOpenChange={(next) => {
      if (!next) importOpen = false;
    }}
  >
    <Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.reconciliation.previewTitle}</Dialog.Title>
        <Dialog.Description>{workspace.t.reconciliation.previewDesc}</Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleCommitCsv}>
        {#if importError}
          <Alert.Root variant="destructive">
            <AlertCircleIcon />
            <Alert.Title>{workspace.t.common.error}</Alert.Title>
            <Alert.Description>{importError}</Alert.Description>
          </Alert.Root>
        {/if}

        <Field.FieldGroup>
          <div class="grid gap-3 sm:grid-cols-2">
            <Field.Field>
              <Field.FieldLabel for="csv-preset-select">
                {workspace.t.reconciliation.presetLabel}
              </Field.FieldLabel>
              <Select.Root
                type="single"
                value={importPreset}
                onValueChange={(v) => {
                  importPreset = v;
                  previewData = null;
                }}
              >
                <Select.Trigger id="csv-preset-select" class="w-full">
                  <span class="truncate">
                    {importPreset === "custom"
                      ? workspace.t.reconciliation.customMapperOption
                      : (presets.find((p) => p.id === importPreset)?.label ?? importPreset)}
                  </span>
                </Select.Trigger>
                <Select.Content>
                  {#each presets as preset (preset.id)}
                    <Select.Item value={preset.id} label={preset.label}>{preset.label}</Select.Item>
                  {/each}
                  <Select.Item
                    value="custom"
                    label={workspace.t.reconciliation.customMapperOption}
                  >
                    {workspace.t.reconciliation.customMapperOption}
                  </Select.Item>
                </Select.Content>
              </Select.Root>
            </Field.Field>

            <Field.Field>
              <Field.FieldLabel for="stmt-csv-file">
                {workspace.t.reconciliation.csvFileLabel}
              </Field.FieldLabel>
              <input
                id="stmt-csv-file"
                type="file"
                accept=".csv,.ofx,.qfx,.xml,text/csv,application/xml,text/xml"
                class="border-input bg-background flex h-9 w-full rounded-md border px-3 py-1.5 text-sm shadow-xs file:border-0 file:bg-transparent file:text-sm file:font-medium"
                onchange={(e) => {
                  const target = e.currentTarget as HTMLInputElement;
                  importFile = target.files?.[0] ?? null;
                  previewData = null;
                }}
                required
              />
            </Field.Field>
          </div>

          {#if importPreset === "custom"}
            <div class="bg-muted/30 grid gap-3 rounded-lg border p-3 sm:grid-cols-2">
              <Field.Field>
                <Field.FieldLabel for="map-date-col">{workspace.t.reconciliation.dateColLabel}</Field.FieldLabel>
                <Input id="map-date-col" bind:value={customDateCol} />
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="map-desc-col">{workspace.t.reconciliation.descColLabel}</Field.FieldLabel>
                <Input id="map-desc-col" bind:value={customDescCol} />
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="map-date-fmt">{workspace.t.reconciliation.dateFormatLabel}</Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={customDateFormat}
                  onValueChange={(v) => {
                    if (v === "ISO" || v === "DMY" || v === "MDY" || v === "D_MMM_Y") {
                      customDateFormat = v;
                    }
                  }}
                >
                  <Select.Trigger id="map-date-fmt" class="w-full text-xs">{customDateFormat}</Select.Trigger>
                  <Select.Content>
                    <Select.Item value="ISO" label="ISO (YYYY-MM-DD)">ISO (YYYY-MM-DD)</Select.Item>
                    <Select.Item value="DMY" label="DMY (DD/MM/YYYY)">DMY (DD/MM/YYYY)</Select.Item>
                    <Select.Item value="MDY" label="MDY (MM/DD/YYYY)">MDY (MM/DD/YYYY)</Select.Item>
                    <Select.Item value="D_MMM_Y" label="D MMM YYYY">D MMM YYYY</Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="map-year-offset">{workspace.t.reconciliation.yearOffsetLabel}</Field.FieldLabel>
                <Input id="map-year-offset" placeholder="-543" class="font-numeric" bind:value={customYearOffset} />
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="map-amt-mode">{workspace.t.reconciliation.amountModeLabel}</Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={customAmountMode}
                  onValueChange={(v) => {
                    if (v === "signed" || v === "split_debit_credit") customAmountMode = v;
                  }}
                >
                  <Select.Trigger id="map-amt-mode" class="w-full text-xs">
                    {customAmountMode === "signed"
                      ? workspace.t.reconciliation.amountModeSigned
                      : workspace.t.reconciliation.amountModeSplit}
                  </Select.Trigger>
                  <Select.Content>
                    <Select.Item value="signed" label={workspace.t.reconciliation.amountModeSigned}>
                      {workspace.t.reconciliation.amountModeSigned}
                    </Select.Item>
                    <Select.Item
                      value="split_debit_credit"
                      label={workspace.t.reconciliation.amountModeSplit}
                    >
                      {workspace.t.reconciliation.amountModeSplit}
                    </Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="map-encoding">{workspace.t.reconciliation.encodingLabel}</Field.FieldLabel>
                <Select.Root
                  type="single"
                  value={customEncoding}
                  onValueChange={(v) => {
                    if (v === "utf-8" || v === "windows-874" || v === "windows-1252") {
                      customEncoding = v;
                    }
                  }}
                >
                  <Select.Trigger id="map-encoding" class="w-full text-xs">{customEncoding}</Select.Trigger>
                  <Select.Content>
                    <Select.Item value="utf-8" label="UTF-8">UTF-8</Select.Item>
                    <Select.Item value="windows-874" label="Windows-874 (Thai)">Windows-874 (Thai)</Select.Item>
                    <Select.Item value="windows-1252" label="Windows-1252">Windows-1252</Select.Item>
                  </Select.Content>
                </Select.Root>
              </Field.Field>

              {#if customAmountMode === "signed"}
                <Field.Field>
                  <Field.FieldLabel for="map-amt-col">{workspace.t.reconciliation.amountColLabel}</Field.FieldLabel>
                  <Input id="map-amt-col" bind:value={customAmountCol} />
                </Field.Field>
              {:else}
                <Field.Field>
                  <Field.FieldLabel for="map-debit-col">{workspace.t.reconciliation.debitColLabel}</Field.FieldLabel>
                  <Input id="map-debit-col" bind:value={customDebitCol} />
                </Field.Field>
                <Field.Field>
                  <Field.FieldLabel for="map-credit-col">{workspace.t.reconciliation.creditColLabel}</Field.FieldLabel>
                  <Input id="map-credit-col" bind:value={customCreditCol} />
                </Field.Field>
              {/if}
              <Field.Field>
                <Field.FieldLabel for="map-ref-col">{workspace.t.reconciliation.refColLabel}</Field.FieldLabel>
                <Input id="map-ref-col" bind:value={customRefCol} />
              </Field.Field>
              <Field.Field>
                <Field.FieldLabel for="map-bal-col">{workspace.t.reconciliation.balanceColLabel}</Field.FieldLabel>
                <Input id="map-bal-col" bind:value={customBalanceCol} />
              </Field.Field>
            </div>
          {/if}
        </Field.FieldGroup>

        {#if previewData}
          <div class="flex flex-col gap-3 rounded-lg border p-3 text-xs">
            <div class="flex flex-wrap items-center gap-3">
              <span>
                {workspace.t.reconciliation.rowsParsed}: <strong class="font-numeric">{previewData.rows.length}</strong>
              </span>
              <span>
                {workspace.t.reconciliation.duplicatesSkipped}: <strong class="font-numeric">{previewData.skippedDuplicates}</strong>
              </span>
              <span>
                {workspace.t.reconciliation.parseErrors}: <strong class="font-numeric">{previewData.errors.length}</strong>
              </span>
              <Badge variant="outline" class="font-mono text-[10px]">{previewData.encodingUsed}</Badge>
            </div>

            {#if previewData.warnings.length > 0}
              <Alert.Root>
                <AlertCircleIcon />
                <Alert.Description>{previewData.warnings.join(" ")}</Alert.Description>
              </Alert.Root>
            {/if}

            {#if previewData.errors.length > 0}
              <Alert.Root variant="destructive">
                <AlertCircleIcon />
                <Alert.Description>
                  {#each previewData.errors.slice(0, 5) as err (err.rowNo + err.field)}
                    <div>Row {err.rowNo} ({err.field}): {err.message}</div>
                  {/each}
                </Alert.Description>
              </Alert.Root>
            {/if}

            {#if previewData.rows.length > 0}
              <div class="max-h-48 overflow-y-auto rounded border">
                <Table.Root>
                  <Table.Header>
                    <Table.Row>
                      <Table.Head>{workspace.t.reconciliation.colDate}</Table.Head>
                      <Table.Head>{workspace.t.reconciliation.colDescription}</Table.Head>
                      <Table.Head class="text-right">{workspace.t.reconciliation.colAmount}</Table.Head>
                    </Table.Row>
                  </Table.Header>
                  <Table.Body>
                    {#each previewData.rows.slice(0, 15) as r (r.rowNo)}
                      <Table.Row class={r.isDuplicate ? "opacity-50" : ""}>
                        <Table.Cell class="font-numeric">{r.txnDate}</Table.Cell>
                        <Table.Cell>{r.description}</Table.Cell>
                        <Table.Cell class="font-numeric text-right">{r.signedAmountTx}</Table.Cell>
                      </Table.Row>
                    {/each}
                  </Table.Body>
                </Table.Root>
              </div>
            {/if}
          </div>
        {/if}

        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (importOpen = false)}>
            {workspace.t.common.cancel}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!importFile || previewing}
            onclick={() => void handlePreviewCsv()}
          >
            {#if previewing}
              <Spinner data-icon="inline-start" />
              {workspace.t.reconciliation.previewing}
            {:else}
              {workspace.t.reconciliation.previewAction}
            {/if}
          </Button>
          <Button
            type="submit"
            disabled={!importFile || committing || (previewData !== null && previewData.errors.length > 0)}
          >
            {#if committing}
              <Spinner data-icon="inline-start" />
              {workspace.t.reconciliation.importing}
            {:else}
              {workspace.t.reconciliation.commitAction}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Book Direct Bank Entry Dialog -->
  <Dialog.Root
    open={Boolean(bookTarget)}
    onOpenChange={(next) => {
      if (!next) bookTarget = null;
    }}
  >
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.reconciliation.bookEntryTitle}</Dialog.Title>
        <Dialog.Description>{workspace.t.reconciliation.bookEntryDesc}</Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleBookSubmit}>
        <Field.FieldGroup>
          <Field.Field>
            <Field.FieldLabel for="book-counter-acct">
              {workspace.t.reconciliation.counterAccount}
            </Field.FieldLabel>
            <Select.Root
              type="single"
              value={bookCounterAccountId}
              onValueChange={(v) => {
                bookCounterAccountId = v;
              }}
            >
              <Select.Trigger id="book-counter-acct" class="w-full">
                <span class="truncate">
                  {glAccounts.find((a) => a.id === bookCounterAccountId)
                    ? `${glAccounts.find((a) => a.id === bookCounterAccountId)?.code} · ${glAccounts.find((a) => a.id === bookCounterAccountId)?.name_en}`
                    : workspace.t.documents.selectAccount}
                </span>
              </Select.Trigger>
              <Select.Content class="max-h-60">
                {#each glAccounts as acct (acct.id)}
                  <Select.Item value={acct.id} label={`${acct.code} · ${acct.name_en}`}>
                    {acct.code} · {acct.name_en}
                  </Select.Item>
                {/each}
              </Select.Content>
            </Select.Root>
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="book-fee">{workspace.t.reconciliation.bankFeeOptional}</Field.FieldLabel>
            <Input id="book-fee" inputmode="decimal" class="font-numeric" bind:value={bookBankFee} />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="book-memo">{workspace.t.reconciliation.memoLabel}</Field.FieldLabel>
            <Input id="book-memo" bind:value={bookMemo} required />
          </Field.Field>
        </Field.FieldGroup>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (bookTarget = null)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={booking || !bookCounterAccountId || !bookMemo.trim()}>
            {#if booking}
              <Spinner data-icon="inline-start" />
              {workspace.t.documents.posting}
            {:else}
              {workspace.t.reconciliation.confirmBook}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Ignore Statement Line Dialog -->
  <Dialog.Root
    open={Boolean(ignoreTarget)}
    onOpenChange={(next) => {
      if (!next) ignoreTarget = null;
    }}
  >
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.reconciliation.ignoreTitle}</Dialog.Title>
        <Dialog.Description>{workspace.t.reconciliation.ignoreDesc}</Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleIgnoreSubmit}>
        <Field.Field>
          <Field.FieldLabel for="ignore-reason">{workspace.t.reconciliation.ignoreReason}</Field.FieldLabel>
          <Input id="ignore-reason" bind:value={ignoreReason} required />
        </Field.Field>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (ignoreTarget = null)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={ignoring || !ignoreReason.trim()}>
            {workspace.t.reconciliation.actionIgnore}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
</div>
