<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import { apiDownload, apiFetch } from "#lib/api/client.ts";
  import * as Alert from "$lib/components/ui/alert";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import { Input } from "$lib/components/ui/input";
  import { Separator } from "$lib/components/ui/separator";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertTriangleIcon from "@lucide/svelte/icons/alert-triangle";
  import ArrowRightIcon from "@lucide/svelte/icons/arrow-right";
  import CheckCircle2Icon from "@lucide/svelte/icons/check-circle-2";
  import ClockIcon from "@lucide/svelte/icons/clock";
  import FileDownIcon from "@lucide/svelte/icons/file-down";
  import ShieldAlertIcon from "@lucide/svelte/icons/shield-alert";
  import ShieldCheckIcon from "@lucide/svelte/icons/shield-check";
  import SparklesIcon from "@lucide/svelte/icons/sparkles";
  import XCircleIcon from "@lucide/svelte/icons/x-circle";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface ChallengeData {
    id: string;
    entityId: string;
    entityLegalName: string | null;
    entityCurrency: string | null;
    targetKind: "draft" | "quotation" | "purchase_order";
    targetId: string;
    action:
      | "approve_draft"
      | "send_quotation"
      | "accept_quotation"
      | "convert_quotation"
      | "approve_po";
    status: "pending" | "approved" | "rejected" | "expired";
    contentSha256: string;
    expectedVersion: number | null;
    hashMatches: boolean;
    canConfirm: boolean;
    summary: Record<string, unknown>;
    requestedNote: string | null;
    initiatedByActor: string;
    initiatedByApiKeyId: string | null;
    approvedByUserId: string | null;
    approvedByName: string | null;
    decisionNote: string | null;
    result: Record<string, unknown> | null;
    expiresAt: string;
    decidedAt: string | null;
    createdAt: string;
  }

  interface ApprovalResponse {
    challenge: ChallengeData;
    target: Record<string, unknown> | null;
    targetError: string | null;
  }

  const ACTION_LABELS: Record<ChallengeData["action"], string> = {
    approve_draft: "Approve & Post Draft to Ledger",
    send_quotation: "Issue Quotation (Mark Sent)",
    accept_quotation: "Mark Quotation Accepted",
    convert_quotation: "Convert Quotation to Invoice Draft",
    approve_po: "Approve Purchase Order",
  };

  let loading = $state(true);
  let errorMsg = $state("");
  let data = $state<ApprovalResponse | null>(null);
  let decisionNote = $state("");
  let submitting = $state<"confirm" | "reject" | null>(null);
  let downloadingPdf = $state(false);
  let auditLogId = $state("");

  const challengeId = $derived(page.params.id ?? "");

  async function loadChallenge() {
    if (!challengeId) return;
    loading = true;
    errorMsg = "";
    try {
      data = await apiFetch<ApprovalResponse>(`/api/v1/approvals/${challengeId}`);
      if (data.challenge.entityId && data.challenge.entityId !== workspace.selectedEntityId) {
        workspace.selectEntity(data.challenge.entityId);
      }
    } catch (err) {
      errorMsg = err instanceof Error ? err.message : "Failed to load confirmation request.";
      data = null;
    } finally {
      loading = false;
    }
  }

  async function handleConfirm() {
    if (!data || submitting) return;
    submitting = "confirm";
    errorMsg = "";
    try {
      const res = await apiFetch<{
        challengeId: string;
        status: "approved";
        approvedByName: string;
        decidedAt: string;
        auditLogId: string;
        result: Record<string, unknown>;
      }>(`/api/v1/approvals/${challengeId}/confirm`, {
        method: "POST",
        body: JSON.stringify({
          ...(decisionNote.trim() ? { decisionNote: decisionNote.trim() } : {}),
        }),
      });
      auditLogId = res.auditLogId;
      toast.success("Action confirmed and logged.");
      await loadChallenge();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Confirmation failed.";
      errorMsg = msg;
      toast.error(msg);
    } finally {
      submitting = null;
    }
  }

  async function handleReject() {
    if (!data || submitting) return;
    submitting = "reject";
    errorMsg = "";
    try {
      const res = await apiFetch<{
        challengeId: string;
        status: "rejected";
        auditLogId: string;
      }>(`/api/v1/approvals/${challengeId}/reject`, {
        method: "POST",
        body: JSON.stringify({
          ...(decisionNote.trim() ? { decisionNote: decisionNote.trim() } : {}),
        }),
      });
      auditLogId = res.auditLogId;
      toast.info("Confirmation request rejected and logged.");
      await loadChallenge();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reject request.";
      errorMsg = msg;
      toast.error(msg);
    } finally {
      submitting = null;
    }
  }

  async function handleDownloadPdf(pdfUrl: string, filename: string, entityId: string) {
    downloadingPdf = true;
    try {
      const downloaded = await apiDownload(pdfUrl, filename, { entityId });
      toast.success(`${workspace.t.toasts.downloadedPrefix} ${downloaded}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to download PDF.");
    } finally {
      downloadingPdf = false;
    }
  }

  function formatTimestamp(iso: string | null): string {
    if (!iso) return "—";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
  }

  onMount(() => {
    void loadChallenge();
  });
</script>

<svelte:head>
  <title>Confirm Action · {workspace.t.appName}</title>
</svelte:head>

<div class="mx-auto max-w-3xl space-y-6 py-4">
  <div class="space-y-1">
    <div class="flex items-center gap-2">
      <Badge variant="secondary" class="gap-1">
        <SparklesIcon class="size-3" />
        MCP 2-Step Confirmation
      </Badge>
      {#if data?.challenge.entityLegalName}
        <Badge variant="outline">{data.challenge.entityLegalName}</Badge>
      {/if}
    </div>
    <h1 class="text-2xl font-semibold tracking-tight">
      {data ? ACTION_LABELS[data.challenge.action] : "Confirm Action"}
    </h1>
    <p class="text-sm text-muted-foreground">
      Review the exact document snapshot below before approving. Your confirmation is cryptographically
      verified against the document hash and recorded in the audit log.
    </p>
  </div>

  {#if loading}
    <Card.Root>
      <Card.Content class="space-y-3 p-6">
        <Skeleton class="h-6 w-2/3" />
        <Skeleton class="h-4 w-full" />
        <Skeleton class="h-32 w-full" />
      </Card.Content>
    </Card.Root>
  {:else if errorMsg && !data}
    <Alert.Root variant="destructive">
      <AlertTriangleIcon class="size-4" />
      <Alert.Title>Cannot load confirmation request</Alert.Title>
      <Alert.Description>{errorMsg}</Alert.Description>
    </Alert.Root>
  {:else if data}
    {@const ch = data.challenge}
    {@const target = data.target}

    {#if errorMsg}
      <Alert.Root variant="destructive">
        <AlertTriangleIcon class="size-4" />
        <Alert.Description>{errorMsg}</Alert.Description>
      </Alert.Root>
    {/if}

    <!-- Status Banners -->
    {#if ch.status === "approved"}
      <Alert.Root>
        <CheckCircle2Icon class="size-4 text-emerald-600" />
        <Alert.Title>Confirmed & Logged</Alert.Title>
        <Alert.Description class="space-y-2">
          <p>
            Approved by <strong>{ch.approvedByName ?? "Authorized User"}</strong> at
            <span class="tabular-nums">{formatTimestamp(ch.decidedAt)}</span>.
            {#if ch.decisionNote}
              Note: "{ch.decisionNote}"
            {/if}
          </p>
          {#if auditLogId}
            <p class="font-mono text-xs text-muted-foreground">Audit Log ID: {auditLogId}</p>
          {/if}
          <div class="flex flex-wrap gap-2 pt-2">
            {#if ch.result && typeof ch.result.pdfUrl === "string"}
              <Button
                disabled={downloadingPdf}
                onclick={() =>
                  handleDownloadPdf(
                    String(ch.result?.pdfUrl),
                    String(ch.result?.pdfFilename ?? "document.pdf"),
                    ch.entityId,
                  )}
              >
                {#if downloadingPdf}
                  <Spinner class="mr-2 size-4" />
                {:else}
                  <FileDownIcon class="mr-2 size-4" />
                {/if}
                Download PDF
              </Button>
            {/if}
            {#if ch.result && typeof ch.result.viewUrl === "string"}
              <Button variant="outline" onclick={() => goto(String(ch.result?.viewUrl))}>
                Open in ZeroERP
                <ArrowRightIcon class="ml-1.5 size-4" />
              </Button>
            {/if}
          </div>
        </Alert.Description>
      </Alert.Root>
    {:else if ch.status === "rejected"}
      <Alert.Root variant="destructive">
        <XCircleIcon class="size-4" />
        <Alert.Title>Rejected</Alert.Title>
        <Alert.Description>
          Rejected by <strong>{ch.approvedByName ?? "Authorized User"}</strong> at
          <span class="tabular-nums">{formatTimestamp(ch.decidedAt)}</span>.
          {#if ch.decisionNote}
            Note: "{ch.decisionNote}"
          {/if}
        </Alert.Description>
      </Alert.Root>
    {:else if ch.status === "expired"}
      <Alert.Root variant="destructive">
        <ClockIcon class="size-4" />
        <Alert.Title>Confirmation Link Expired</Alert.Title>
        <Alert.Description>
          This link expired at {formatTimestamp(ch.expiresAt)}. Ask your AI assistant to generate a
          fresh confirmation link.
        </Alert.Description>
      </Alert.Root>
    {:else if !ch.hashMatches}
      <Alert.Root variant="destructive">
        <ShieldAlertIcon class="size-4" />
        <Alert.Title>Document Changed Since Request</Alert.Title>
        <Alert.Description>
          The document no longer matches the SHA-256 fingerprint captured when this link was created.
          To prevent approving unexpected changes, please request a new confirmation link.
        </Alert.Description>
      </Alert.Root>
    {:else if !ch.canConfirm}
      <Alert.Root variant="destructive">
        <ShieldAlertIcon class="size-4" />
        <Alert.Title>Insufficient Permission</Alert.Title>
        <Alert.Description>
          Your account can inspect this record, but does not have permission to confirm this action
          for this entity.
        </Alert.Description>
      </Alert.Root>
    {/if}

    <!-- Summary & Audit Metadata -->
    <Card.Root>
      <Card.Header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <Card.Title class="text-base">
            {String(ch.summary.docNumber ?? ch.summary.kind ?? ch.targetId)}
          </Card.Title>
          <Badge
            variant={ch.status === "approved"
              ? "default"
              : ch.status === "pending"
                ? "secondary"
                : "destructive"}
          >
            {ch.status}
          </Badge>
        </div>
        <Card.Description>
          Initiated by <code class="rounded bg-muted px-1 py-0.5 text-xs">{ch.initiatedByActor}</code>
          · Expires {formatTimestamp(ch.expiresAt)}
        </Card.Description>
      </Card.Header>

      <Card.Content class="space-y-4">
        {#if ch.requestedNote}
          <div class="rounded-md bg-muted/50 px-3 py-2 text-sm">
            <span class="font-medium">Assistant note:</span> {ch.requestedNote}
          </div>
        {/if}

        <!-- Quotation Detail Preview -->
        {#if ch.targetKind === "quotation" && target?.header}
          {@const h = target.header as Record<string, unknown>}
          {@const lines = (target.lines as Array<Record<string, unknown>>) ?? []}
          <div class="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <div class="text-xs text-muted-foreground">Customer</div>
              <div class="font-medium">{String(h.customer_name ?? "—")}</div>
            </div>
            <div>
              <div class="text-xs text-muted-foreground">Issue / Valid Until</div>
              <div class="tabular-nums">
                {String(h.issue_date ?? "—")} / {String(h.valid_until ?? "—")}
              </div>
            </div>
            <div>
              <div class="text-xs text-muted-foreground">Grand Total</div>
              <div class="font-mono font-semibold tabular-nums">
                {String(h.currency ?? "")} {formatMoneyDisplay(String(h.grand_total_tx ?? "0.00"))}
              </div>
            </div>
          </div>

          {#if lines.length > 0}
            <Table.Root>
              <Table.Header>
                <Table.Row>
                  <Table.Head>#</Table.Head>
                  <Table.Head>Description</Table.Head>
                  <Table.Head class="text-right">Qty</Table.Head>
                  <Table.Head class="text-right">Unit Price</Table.Head>
                  <Table.Head class="text-right">Amount</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each lines as l (l.id ?? l.line_no)}
                  <Table.Row>
                    <Table.Cell class="tabular-nums">{String(l.line_no ?? "")}</Table.Cell>
                    <Table.Cell>{String(l.description ?? "")}</Table.Cell>
                    <Table.Cell class="text-right font-mono tabular-nums">
                      {Number.parseFloat(String(l.quantity ?? "0")).toFixed(2)}
                    </Table.Cell>
                    <Table.Cell class="text-right font-mono tabular-nums">
                      {formatMoneyDisplay(String(l.unit_price_tx ?? "0.00"))}
                    </Table.Cell>
                    <Table.Cell class="text-right font-mono tabular-nums">
                      {formatMoneyDisplay(String(l.line_amount_tx ?? "0.00"))}
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          {/if}

          <!-- Purchase Order Detail Preview -->
        {:else if ch.targetKind === "purchase_order" && target?.header}
          {@const h = target.header as Record<string, unknown>}
          {@const lines = (target.lines as Array<Record<string, unknown>>) ?? []}
          <div class="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <div class="text-xs text-muted-foreground">Vendor</div>
              <div class="font-medium">{String(h.vendor_name ?? "—")}</div>
            </div>
            <div>
              <div class="text-xs text-muted-foreground">Order Date</div>
              <div class="tabular-nums">{String(h.order_date ?? "—")}</div>
            </div>
            <div>
              <div class="text-xs text-muted-foreground">Grand Total</div>
              <div class="font-mono font-semibold tabular-nums">
                {String(h.currency ?? "")} {formatMoneyDisplay(String(h.grand_total_tx ?? "0.00"))}
              </div>
            </div>
          </div>

          {#if lines.length > 0}
            <Table.Root>
              <Table.Header>
                <Table.Row>
                  <Table.Head>#</Table.Head>
                  <Table.Head>Description</Table.Head>
                  <Table.Head class="text-right">Qty</Table.Head>
                  <Table.Head class="text-right">Unit Price</Table.Head>
                  <Table.Head class="text-right">Amount</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each lines as l (l.id ?? l.line_no)}
                  <Table.Row>
                    <Table.Cell class="tabular-nums">{String(l.line_no ?? "")}</Table.Cell>
                    <Table.Cell>{String(l.description ?? "")}</Table.Cell>
                    <Table.Cell class="text-right font-mono tabular-nums">
                      {Number.parseFloat(String(l.qty_ordered ?? "0")).toFixed(2)}
                    </Table.Cell>
                    <Table.Cell class="text-right font-mono tabular-nums">
                      {formatMoneyDisplay(String(l.unit_price_tx ?? "0.00"))}
                    </Table.Cell>
                    <Table.Cell class="text-right font-mono tabular-nums">
                      {formatMoneyDisplay(String(l.line_amount_tx ?? "0.00"))}
                    </Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          {/if}

          <!-- Approval Inbox Draft Preview -->
        {:else if ch.targetKind === "draft" && target}
          {@const warnings = (target.warnings as Array<{ code?: string; message?: string }>) ?? []}
          <div class="grid gap-3 text-sm sm:grid-cols-3">
            <div>
              <div class="text-xs text-muted-foreground">Draft Kind</div>
              <div class="font-medium">{String(ch.summary.kind ?? "—")}</div>
            </div>
            <div>
              <div class="text-xs text-muted-foreground">Counterparty</div>
              <div class="font-medium">{String(ch.summary.contactName ?? "—")}</div>
            </div>
            <div>
              <div class="text-xs text-muted-foreground">Amount</div>
              <div class="font-mono font-semibold tabular-nums">
                {String(ch.summary.currency ?? "")} {formatMoneyDisplay(String(ch.summary.amount ?? "0.00"))}
              </div>
            </div>
          </div>

          {#if ch.summary.description}
            <div class="text-sm">
              <span class="text-muted-foreground">Description:</span> {String(ch.summary.description)}
            </div>
          {/if}

          {#if warnings.length > 0}
            <Alert.Root variant="destructive">
              <AlertTriangleIcon class="size-4" />
              <Alert.Title>{warnings.length} Risk Warning(s)</Alert.Title>
              <Alert.Description>
                <ul class="list-disc pl-4 text-xs">
                  {#each warnings as w, idx (idx)}
                    <li>{w.message ?? w.code ?? "Needs attention"}</li>
                  {/each}
                </ul>
              </Alert.Description>
            </Alert.Root>
          {/if}
        {/if}

        <Separator />

        <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span>
            SHA-256: <code class="font-mono">{ch.contentSha256.slice(0, 16)}…</code>
          </span>
          <span>
            {ch.hashMatches ? "Integrity verified" : "Hash mismatch"}
          </span>
        </div>

        {#if ch.status === "pending"}
          <div class="space-y-3 pt-2">
            <Input
              bind:value={decisionNote}
              placeholder="Optional acceptance / rejection note for the audit log..."
              maxlength={500}
            />
            <div class="flex flex-wrap items-center justify-end gap-2">
              <Button
                variant="outline"
                disabled={submitting !== null || !ch.canConfirm}
                onclick={handleReject}
              >
                {#if submitting === "reject"}
                  <Spinner class="mr-2 size-4" />
                {:else}
                  <XCircleIcon class="mr-2 size-4" />
                {/if}
                Reject
              </Button>
              <Button
                disabled={submitting !== null || !ch.hashMatches || !ch.canConfirm}
                onclick={handleConfirm}
              >
                {#if submitting === "confirm"}
                  <Spinner class="mr-2 size-4" />
                {:else}
                  <ShieldCheckIcon class="mr-2 size-4" />
                {/if}
                Confirm & Approve
              </Button>
            </div>
          </div>
        {/if}
      </Card.Content>
    </Card.Root>
  {/if}
</div>
