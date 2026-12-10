<script lang="ts">
  import { goto } from "$app/navigation";
  import { DraftConflictApiError, StructuredLedgerApiError, apiFetch } from "#lib/api/client.ts";
  import {
    type ContactOption,
    type DocumentAccountOption,
    type NewDocumentSubmitInput,
    createDocumentDraft,
    loadDocumentFormRefs,
    quickCreateContact,
  } from "#lib/api/documents.ts";
  import BulkApprovalTable from "$lib/components/BulkApprovalTable.svelte";
  import DraftCard from "$lib/components/DraftCard.svelte";
  import NewDocumentDialog from "$lib/components/NewDocumentDialog.svelte";
  import StructuredErrorRecovery from "$lib/components/StructuredErrorRecovery.svelte";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Dialog from "$lib/components/ui/dialog";
  import * as Empty from "$lib/components/ui/empty";
  import * as Field from "$lib/components/ui/field";
  import { Input } from "$lib/components/ui/input";
  import { Kbd } from "$lib/components/ui/kbd";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import { Switch } from "$lib/components/ui/switch";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import CheckCircle2Icon from "@lucide/svelte/icons/check-circle-2";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import RefreshCwIcon from "@lucide/svelte/icons/refresh-cw";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import UploadIcon from "@lucide/svelte/icons/upload";
  import type { DraftConflictDiff, DraftEnvelope, StructuredLedgerError } from "@zeroerp/contracts";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  let routine = $state<DraftEnvelope[]>([]);
  let needsAttention = $state<DraftEnvelope[]>([]);
  let rejectedDrafts = $state<DraftEnvelope[]>([]);
  let showRejected = $state(false);
  let loading = $state(true);
  let refreshing = $state(false);
  let ledgerError = $state<StructuredLedgerError | null>(null);
  let conflict = $state<DraftConflictDiff | null>(null);
  let statusBanner = $state("");
  let focusedIndex = $state(-1);
  let newDocOpen = $state(false);
  let submittingNewDoc = $state(false);
  let newDocError = $state("");
  let contacts = $state<ContactOption[]>([]);
  let accounts = $state<DocumentAccountOption[]>([]);
  let refsLoaded = $state(false);

  // Upload Receipt (OCR) & CSV Import dialogs
  let uploadOpen = $state(false);
  let uploadFile = $state<File | null>(null);
  let uploadExtract = $state(true);
  let uploading = $state(false);
  let csvOpen = $state(false);
  let csvFile = $state<File | null>(null);
  let csvProvider = $state("csv_payout");
  let importingCsv = $state(false);

  const totalPending = $derived(routine.length + needsAttention.length);

  async function refresh() {
    refreshing = true;
    try {
      const res = await apiFetch<{
        routine: DraftEnvelope[];
        needsAttention: DraftEnvelope[];
        rejected?: DraftEnvelope[];
      }>(`/api/v1/drafts${showRejected ? "?includeRejected=true" : ""}`);
      routine = res.routine;
      needsAttention = res.needsAttention;
      rejectedDrafts = res.rejected ?? [];
      workspace.pendingDraftCount = res.routine.length + res.needsAttention.length;
      if (focusedIndex >= needsAttention.length) {
        focusedIndex = needsAttention.length - 1;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
      refreshing = false;
    }
  }

  onMount(() => {
    void refresh();
  });

  async function handleApprove(draft: DraftEnvelope) {
    ledgerError = null;
    conflict = null;
    try {
      const res = await apiFetch<{ docNumber: string }>(`/api/v1/drafts/${draft.id}/approve`, {
        method: "POST",
        idempotencyKey: `web-approve-${draft.id}-v${draft.version}`,
        body: JSON.stringify({
          expectedVersion: draft.version,
          contentSha256: draft.contentSha256,
        }),
      });
      statusBanner = `${workspace.t.toasts.postedPrefix} ${res.docNumber}`;
      toast.success(`${workspace.t.toasts.postedPrefix} ${res.docNumber}`);
      await refresh();
    } catch (err) {
      if (err instanceof DraftConflictApiError) {
        conflict = err.conflict;
        toast.warning(workspace.t.toasts.draftConflict);
      } else if (err instanceof StructuredLedgerApiError) {
        ledgerError = err.structured;
        toast.error(err.structured.userMessage);
      } else {
        toast.error(err instanceof Error ? err.message : workspace.t.toasts.approvalFailed);
      }
    }
  }

  async function handleBulkApprove(selected: DraftEnvelope[]) {
    ledgerError = null;
    conflict = null;
    try {
      const res = await apiFetch<{
        succeeded: Array<{ docNumber: string }>;
        failed: Array<{ draftId: string; error: string }>;
      }>("/api/v1/drafts/bulk-approve", {
        method: "POST",
        body: JSON.stringify({
          items: selected.map((d) => ({
            draftId: d.id,
            expectedVersion: d.version,
            contentSha256: d.contentSha256,
          })),
        }),
      });
      statusBanner =
        workspace.locale === "th"
          ? `ลงบัญชีแบบกลุ่มสำเร็จ ${res.succeeded.length} รายการ; ไม่สำเร็จ ${res.failed.length} รายการ`
          : `Bulk posted ${res.succeeded.length} draft(s); ${res.failed.length} failed.`;
      if (res.failed.length > 0) {
        toast.warning(statusBanner);
      } else {
        toast.success(
          workspace.locale === "th"
            ? `ลงบัญชีรายการปกติแล้ว ${res.succeeded.length} รายการ`
            : `Posted ${res.succeeded.length} routine draft(s).`,
        );
      }
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.bulkApprovalFailed);
    }
  }

  async function handleReject(draft: DraftEnvelope) {
    try {
      await apiFetch(`/api/v1/drafts/${draft.id}/reject`, { method: "POST" });
      toast.info(workspace.t.inbox.draftRejectedToast);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.rejectFailed);
    }
  }

  async function handleRestore(draft: DraftEnvelope) {
    try {
      await apiFetch(`/api/v1/drafts/${draft.id}/restore`, { method: "POST" });
      toast.success(workspace.t.inbox.draftRestoredToast);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.restoreFailed);
    }
  }

  async function handleUploadAttachment(e: SubmitEvent) {
    e.preventDefault();
    if (!uploadFile || uploading) return;
    uploading = true;
    try {
      const fd = new FormData();
      fd.set("file", uploadFile);
      fd.set("extract", uploadExtract ? "true" : "false");
      await apiFetch("/api/v1/attachments", { method: "POST", body: fd });
      toast.success(
        uploadExtract
          ? workspace.t.toasts.uploadedAndQueued
          : workspace.t.toasts.uploadedVault,
      );
      uploadOpen = false;
      uploadFile = null;
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.uploadFailed);
    } finally {
      uploading = false;
    }
  }

  async function handleImportCsv(e: SubmitEvent) {
    e.preventDefault();
    if (!csvFile || importingCsv) return;
    importingCsv = true;
    try {
      const fd = new FormData();
      fd.set("file", csvFile);
      fd.set("provider", csvProvider.trim() || "csv_payout");
      const res = await apiFetch<{
        importedCount: number;
        skippedDuplicates: number;
      }>("/api/v1/imports/csv", { method: "POST", body: fd });
      toast.success(
        workspace.locale === "th"
          ? `นำเข้ารายการร่างจาก CSV แล้ว ${res.importedCount} รายการ (ข้ามรายการซ้ำ ${res.skippedDuplicates} รายการ)`
          : `Staged ${res.importedCount} draft(s) from CSV (${res.skippedDuplicates} duplicates skipped).`,
      );
      csvOpen = false;
      csvFile = null;
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.csvImportFailed);
    } finally {
      importingCsv = false;
    }
  }

  async function openNewDocument() {
    newDocError = "";
    newDocOpen = true;
    if (!refsLoaded) {
      try {
        const refs = await loadDocumentFormRefs();
        contacts = refs.contacts;
        accounts = refs.accounts;
        refsLoaded = true;
      } catch (err) {
        newDocError = err instanceof Error ? err.message : "Failed to load contacts and accounts.";
      }
    }
  }

  async function handleQuickCreateContact(input: {
    name: string;
    contactType: "vendor" | "customer";
    legalType: "corporate" | "individual" | "foreign_corporate";
  }): Promise<string | null> {
    newDocError = "";
    try {
      const created = await quickCreateContact(input);
      contacts = [...contacts, created];
      toast.success(`${workspace.t.toasts.contactAddedPrefix} ${created.name}`);
      return created.id;
    } catch (err) {
      newDocError = err instanceof Error ? err.message : "Failed to create contact.";
      return null;
    }
  }

  async function submitNewDocument(input: NewDocumentSubmitInput) {
    newDocError = "";
    submittingNewDoc = true;
    try {
      const res = await createDocumentDraft(input);
      newDocOpen = false;
      if (res.docNumber) {
        statusBanner = `${workspace.t.toasts.postedPrefix} ${res.docNumber}`;
        toast.success(`${workspace.t.toasts.postedPrefix} ${res.docNumber}`);
      } else {
        toast.success(workspace.t.toasts.draftSavedInbox);
      }
      await refresh();
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        newDocError = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        newDocError = err instanceof Error ? err.message : "Failed to create draft.";
      }
    } finally {
      submittingNewDoc = false;
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    if (newDocOpen || uploadOpen || csvOpen) return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    if (needsAttention.length === 0) return;

    if (e.key === "j") {
      e.preventDefault();
      focusedIndex = Math.min(needsAttention.length - 1, focusedIndex + 1);
    } else if (e.key === "k") {
      e.preventDefault();
      focusedIndex = Math.max(0, focusedIndex <= 0 ? 0 : focusedIndex - 1);
    } else if (focusedIndex >= 0) {
      const current = needsAttention[focusedIndex];
      if (!current) return;
      if (e.key === "a") {
        e.preventDefault();
        void handleApprove(current);
      } else if (e.key === "e") {
        e.preventDefault();
        void goto(`/drafts/${current.id}`);
      } else if (e.key === "x") {
        e.preventDefault();
        void handleReject(current);
      }
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<svelte:head>
  <title>{workspace.t.inbox.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <!-- Header -->
  <div class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.inbox.title}</h1>
      <p class="text-muted-foreground text-sm">{workspace.t.inbox.subtitle}</p>
    </div>

    <div class="flex flex-wrap items-center gap-2">
      <div class="text-muted-foreground hidden items-center gap-1.5 text-xs md:flex" aria-label={workspace.t.common.keyboardShortcuts}>
        <Kbd>j</Kbd><Kbd>k</Kbd><span>{workspace.t.inbox.shortcutNavigate}</span>
        <Kbd>a</Kbd><span>{workspace.t.inbox.shortcutApprove}</span>
        <Kbd>e</Kbd><span>{workspace.t.inbox.shortcutInspect}</span>
        <Kbd>x</Kbd><span>{workspace.t.inbox.shortcutReject}</span>
      </div>
      <label class="flex items-center gap-2 text-xs font-medium">
        <Switch
          bind:checked={showRejected}
          onCheckedChange={() => void refresh()}
          aria-label={workspace.t.inbox.rejectedHeading}
        />
        <span>{workspace.t.inbox.rejectedToggle}</span>
      </label>
      <Button variant="outline" size="sm" onclick={() => (uploadOpen = true)}>
        <UploadIcon data-icon="inline-start" />
        {workspace.t.inbox.uploadReceipt}
      </Button>
      <Button variant="outline" size="sm" onclick={() => (csvOpen = true)}>
        <FileSpreadsheetIcon data-icon="inline-start" />
        {workspace.t.inbox.importCsv}
      </Button>
      <Button variant="outline" size="sm" onclick={refresh} disabled={refreshing}>
        <RefreshCwIcon data-icon="inline-start" class={refreshing ? "animate-spin" : ""} />
        {workspace.t.common.refresh}
      </Button>
      <Button size="sm" onclick={openNewDocument}>
        <PlusIcon data-icon="inline-start" />
        {workspace.t.inbox.newDocument}
      </Button>
    </div>
  </div>

  <!-- Summary KPI Row -->
  <div class="grid gap-4 sm:grid-cols-3">
    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">{workspace.t.inbox.kpiPending}</Card.Description>
        <Card.Title class="font-numeric text-2xl">{loading ? "—" : totalPending}</Card.Title>
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">{workspace.t.inbox.subtitle}</p>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">{workspace.t.inbox.kpiRoutine}</Card.Description>
        <Card.Title class="font-numeric text-success text-2xl">
          {loading ? "—" : routine.length}
        </Card.Title>
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">{workspace.t.inbox.routineSubtitle}</p>
      </Card.Content>
    </Card.Root>

    <Card.Root>
      <Card.Header class="pb-2">
        <Card.Description class="text-xs font-medium">{workspace.t.inbox.kpiNeedsAttention}</Card.Description>
        <Card.Title class="font-numeric text-warning-ink text-2xl">
          {loading ? "—" : needsAttention.length}
        </Card.Title>
      </Card.Header>
      <Card.Content class="pt-0">
        <p class="text-muted-foreground text-xs">{workspace.t.inbox.needsAttentionSubtitle}</p>
      </Card.Content>
    </Card.Root>
  </div>

  {#if statusBanner}
    <Alert.Root variant="success">
      <CheckCircle2Icon />
      <Alert.Title>{workspace.t.statuses.posted}</Alert.Title>
      <Alert.Description>{statusBanner}</Alert.Description>
    </Alert.Root>
  {/if}

  <StructuredErrorRecovery
    {ledgerError}
    {conflict}
    onReloadDraft={refresh}
    onAction={(target) => {
      if (target === "open_period_picker") void goto("/ledger");
    }}
  />

  {#if loading}
    <Card.Root>
      <Card.Header>
        <Skeleton class="h-5 w-40" />
        <Skeleton class="h-4 w-72" />
      </Card.Header>
      <Card.Content class="flex flex-col gap-3">
        <Skeleton class="h-10 w-full" />
        <Skeleton class="h-10 w-full" />
      </Card.Content>
    </Card.Root>
  {:else}
    <BulkApprovalTable
      drafts={routine}
      excludedCount={needsAttention.length}
      viewMode={workspace.viewMode}
      onBulkApprove={handleBulkApprove}
    />

    <section class="flex flex-col gap-4" aria-labelledby="needs-attention-heading">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <h2 id="needs-attention-heading" class="text-lg font-semibold tracking-tight">
            {workspace.t.inbox.needsAttentionTitle}
          </h2>
          <Badge variant={needsAttention.length > 0 ? "warning" : "secondary"} class="font-numeric">
            {needsAttention.length}
          </Badge>
        </div>
        <p class="text-muted-foreground text-xs">
          {workspace.t.inbox.needsAttentionSubtitle}
        </p>
      </div>

      {#if needsAttention.length === 0}
        <Empty.Root class="bg-card border">
          <Empty.Header>
            <Empty.Media variant="icon">
              <ShieldCheckIcon />
            </Empty.Media>
            <Empty.Title>{workspace.t.inbox.allHighRiskClearedTitle}</Empty.Title>
            <Empty.Description>
              {workspace.t.inbox.allHighRiskClearedDesc}
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="grid gap-4 md:grid-cols-2">
          {#each needsAttention as draft, index (draft.id)}
            <DraftCard
              {draft}
              viewMode={workspace.viewMode}
              focused={focusedIndex === index}
              onApprove={handleApprove}
              onReject={handleReject}
              onInspect={(d) => void goto(`/drafts/${d.id}`)}
            />
          {/each}
        </div>
      {/if}
    </section>

    {#if showRejected}
      <section class="flex flex-col gap-3" aria-labelledby="rejected-drafts-heading">
        <div class="flex items-center gap-2">
          <h2 id="rejected-drafts-heading" class="text-lg font-semibold tracking-tight">
            {workspace.t.inbox.rejectedHeading}
          </h2>
          <Badge variant="secondary" class="font-numeric">{rejectedDrafts.length}</Badge>
        </div>

        {#if rejectedDrafts.length === 0}
          <Card.Root>
            <Card.Content class="text-muted-foreground py-6 text-center text-sm">
              {workspace.t.inbox.noRejected}
            </Card.Content>
          </Card.Root>
        {:else}
          <div class="flex flex-col gap-2">
            {#each rejectedDrafts as rd (rd.id)}
              <div class="zero-surface-interactive bg-card flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5">
                <div class="flex flex-col gap-1">
                  <div class="flex items-center gap-2">
                    <span class="text-sm font-medium">
                      {String(rd.payload.vendorName ?? rd.payload.contactName ?? rd.kind)}
                    </span>
                    <Badge variant="outline" class="font-mono text-[11px]">{rd.kind}</Badge>
                    <Badge variant="secondary" class="font-numeric text-[11px]">
                      {String(rd.payload.currency ?? "THB")} {String(rd.payload.amount ?? "0.00")}
                    </Badge>
                  </div>
                  <span class="text-muted-foreground font-numeric text-xs">
                    {String(rd.payload.docDate ?? rd.updatedAt.slice(0, 10))} · v{rd.version}
                  </span>
                </div>
                <div class="flex items-center gap-2">
                  <Button variant="ghost" size="xs" onclick={() => void goto(`/drafts/${rd.id}`)}>
                    {workspace.t.inbox.review}
                  </Button>
                  <Button variant="outline" size="xs" onclick={() => handleRestore(rd)}>
                    <RotateCcwIcon data-icon="inline-start" />
                    {workspace.t.common.restore}
                  </Button>
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </section>
    {/if}
  {/if}

  <!-- Upload Receipt / OCR Dialog -->
  <Dialog.Root
    open={uploadOpen}
    onOpenChange={(next) => {
      if (!next) uploadOpen = false;
    }}
  >
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.inbox.uploadTitle}</Dialog.Title>
        <Dialog.Description>
          {workspace.t.inbox.uploadDesc}
        </Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleUploadAttachment}>
        <Field.Field>
          <Field.FieldLabel for="receipt-file">{workspace.t.inbox.uploadFileLabel}</Field.FieldLabel>
          <Input
            id="receipt-file"
            type="file"
            accept=".pdf,image/png,image/jpeg,image/webp"
            onchange={(e) => {
              const target = e.currentTarget as HTMLInputElement;
              uploadFile = target.files?.[0] ?? null;
            }}
            required
          />
        </Field.Field>
        <label class="flex items-center gap-2 text-sm">
          <Switch bind:checked={uploadExtract} aria-label={workspace.t.inbox.uploadExtractLabel} />
          <span>{workspace.t.inbox.uploadExtractLabel}</span>
        </label>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (uploadOpen = false)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={uploading || !uploadFile}>
            {#if uploading}
              <Spinner data-icon="inline-start" />
              {workspace.t.inbox.uploading}
            {:else}
              <UploadIcon data-icon="inline-start" />
              {workspace.t.inbox.uploadAction}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <!-- Import CSV Dialog -->
  <Dialog.Root
    open={csvOpen}
    onOpenChange={(next) => {
      if (!next) csvOpen = false;
    }}
  >
    <Dialog.Content class="sm:max-w-md">
      <Dialog.Header>
        <Dialog.Title>{workspace.t.inbox.csvTitle}</Dialog.Title>
        <Dialog.Description>
          {workspace.t.inbox.csvDesc}
        </Dialog.Description>
      </Dialog.Header>
      <form class="flex flex-col gap-4" onsubmit={handleImportCsv}>
        <Field.FieldGroup>
          <Field.Field>
            <Field.FieldLabel for="csv-provider">{workspace.t.inbox.csvProviderLabel}</Field.FieldLabel>
            <Input
              id="csv-provider"
              bind:value={csvProvider}
              placeholder="e.g. stripe, kbank, csv_payout"
              required
            />
          </Field.Field>
          <Field.Field>
            <Field.FieldLabel for="csv-file">{workspace.t.inbox.csvFileLabel}</Field.FieldLabel>
            <Input
              id="csv-file"
              type="file"
              accept=".csv,text/csv"
              onchange={(e) => {
                const target = e.currentTarget as HTMLInputElement;
                csvFile = target.files?.[0] ?? null;
              }}
              required
            />
          </Field.Field>
        </Field.FieldGroup>
        <Dialog.Footer>
          <Button type="button" variant="outline" onclick={() => (csvOpen = false)}>
            {workspace.t.common.cancel}
          </Button>
          <Button type="submit" disabled={importingCsv || !csvFile}>
            {#if importingCsv}
              <Spinner data-icon="inline-start" />
              {workspace.t.inbox.csvImporting}
            {:else}
              <FileSpreadsheetIcon data-icon="inline-start" />
              {workspace.t.inbox.csvAction}
            {/if}
          </Button>
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>

  <NewDocumentDialog
    open={newDocOpen}
    {contacts}
    {accounts}
    defaultCurrency={workspace.activeEntity?.functionalCurrency ?? "THB"}
    submitting={submittingNewDoc}
    error={newDocError}
    onClose={() => (newDocOpen = false)}
    onCreateContact={handleQuickCreateContact}
    onSubmit={submitNewDocument}
  />
</div>
