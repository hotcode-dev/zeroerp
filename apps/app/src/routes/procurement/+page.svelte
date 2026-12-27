<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "$lib/utils.js";
  import AlertTriangleIcon from "@lucide/svelte/icons/alert-triangle";
  import CheckIcon from "@lucide/svelte/icons/check";
  import ClipboardListIcon from "@lucide/svelte/icons/clipboard-list";
  import FileSpreadsheetIcon from "@lucide/svelte/icons/file-spreadsheet";
  import ShoppingCartIcon from "@lucide/svelte/icons/shopping-cart";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface OverviewData {
    kpis: {
      openPoCount: number;
      openPoCommittedBase: string;
      pendingPrApprovalsCount: number;
      pendingPoApprovalsCount: number;
      openRfqCount: number;
      varianceHoldDraftCount: number;
    };
    pendingRequisitions: Array<{
      id: string;
      pr_number: string;
      request_date: string;
      currency: string;
      estimated_total_tx: string;
      department: string | null;
      required_approval_role: string | null;
    }>;
    pendingPurchaseOrders: Array<{
      id: string;
      po_number: string;
      vendor_name: string;
      order_date: string;
      currency: string;
      grand_total_tx: string;
      required_approval_role: string | null;
    }>;
    varianceHoldLinks: Array<{
      id: string;
      draft_id: string | null;
      po_number: string;
      matched_qty: string;
      price_variance_tx: string;
      qty_variance: string;
    }>;
  }

  let data = $state<OverviewData | null>(null);
  let loading = $state(true);
  let busyId = $state("");

  const ccy = $derived(workspace.activeEntity?.functionalCurrency ?? "THB");

  async function load() {
    loading = true;
    try {
      data = await apiFetch<OverviewData>("/api/v1/procurement/overview");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : workspace.t.toasts.loadFailed);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
  });

  async function approvePr(id: string) {
    busyId = id;
    try {
      await apiFetch(`/api/v1/procurement/requisitions/${id}/approve`, { method: "POST" });
      toast.success("Requisition approved.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      busyId = "";
    }
  }

  async function approvePo(id: string) {
    busyId = id;
    try {
      await apiFetch(`/api/v1/procurement/purchase-orders/${id}/approve`, { method: "POST" });
      toast.success("Purchase Order approved.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      busyId = "";
    }
  }
</script>

<svelte:head>
  <title>{workspace.t.nav.procurementOverview} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-wrap items-start justify-between gap-3">
    <div class="flex flex-col gap-1">
      <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.nav.procurementOverview}</h1>
      <p class="text-muted-foreground text-sm">
        Monitor open vendor commitments, approve pending PRs & POs, and resolve 2-way / 3-way bill variance holds.
      </p>
    </div>

    <div class="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" href="/procurement/requisitions">
        <ClipboardListIcon data-icon="inline-start" />
        Requisitions
      </Button>
      <Button size="sm" variant="outline" href="/procurement/rfqs">
        <FileSpreadsheetIcon data-icon="inline-start" />
        RFQs
      </Button>
      <Button size="sm" href="/procurement/purchase-orders">
        <ShoppingCartIcon data-icon="inline-start" />
        Purchase Orders
      </Button>
    </div>
  </div>

  {#if loading}
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <Skeleton class="h-24 w-full rounded-xl" />
      <Skeleton class="h-24 w-full rounded-xl" />
      <Skeleton class="h-24 w-full rounded-xl" />
      <Skeleton class="h-24 w-full rounded-xl" />
      <Skeleton class="h-24 w-full rounded-xl" />
    </div>
  {:else if data}
    <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      <Card.Root>
        <Card.Header class="pb-2">
          <Card.Description>Open POs</Card.Description>
          <Card.Title class="font-numeric text-2xl">{data.kpis.openPoCount}</Card.Title>
        </Card.Header>
        <Card.Content class="text-muted-foreground font-numeric text-xs">
          {ccy} {formatMoneyDisplay(data.kpis.openPoCommittedBase)} committed
        </Card.Content>
      </Card.Root>

      <Card.Root>
        <Card.Header class="pb-2">
          <Card.Description>Pending PR Approvals</Card.Description>
          <Card.Title class="font-numeric text-2xl">{data.kpis.pendingPrApprovalsCount}</Card.Title>
        </Card.Header>
      </Card.Root>

      <Card.Root>
        <Card.Header class="pb-2">
          <Card.Description>Pending PO Approvals</Card.Description>
          <Card.Title class="font-numeric text-2xl">{data.kpis.pendingPoApprovalsCount}</Card.Title>
        </Card.Header>
      </Card.Root>

      <Card.Root>
        <Card.Header class="pb-2">
          <Card.Description>Active RFQs</Card.Description>
          <Card.Title class="font-numeric text-2xl">{data.kpis.openRfqCount}</Card.Title>
        </Card.Header>
      </Card.Root>

      <Card.Root>
        <Card.Header class="pb-2">
          <Card.Description>Bill Variance Holds</Card.Description>
          <Card.Title class="font-numeric text-2xl">{data.kpis.varianceHoldDraftCount}</Card.Title>
        </Card.Header>
      </Card.Root>
    </div>

    <div class="grid gap-6 lg:grid-cols-2">
      <!-- Pending PO Approvals -->
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">Pending PO Approvals</Card.Title>
          <Card.Description>Purchase Orders awaiting role-tiered authorization</Card.Description>
        </Card.Header>
        <Card.Content>
          {#if data.pendingPurchaseOrders.length === 0}
            <p class="text-muted-foreground text-sm">No Purchase Orders pending approval.</p>
          {:else}
            <div class="overflow-x-auto rounded-lg border">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-muted/40">
                    <Table.Head>PO</Table.Head>
                    <Table.Head>Vendor</Table.Head>
                    <Table.Head>Role</Table.Head>
                    <Table.Head class="text-right">Total</Table.Head>
                    <Table.Head class="text-right">Action</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each data.pendingPurchaseOrders as po (po.id)}
                    <Table.Row>
                      <Table.Cell class="font-numeric text-xs font-medium">{po.po_number}</Table.Cell>
                      <Table.Cell class="text-xs">{po.vendor_name}</Table.Cell>
                      <Table.Cell>
                        <Badge variant="outline" class="text-[10px]">
                          {po.required_approval_role ?? "accountant"}+
                        </Badge>
                      </Table.Cell>
                      <Table.Cell class="font-numeric text-right text-xs font-medium">
                        {po.currency} {formatMoneyDisplay(po.grand_total_tx)}
                      </Table.Cell>
                      <Table.Cell class="text-right">
                        <Button size="xs" disabled={busyId === po.id} onclick={() => approvePo(po.id)}>
                          <CheckIcon data-icon="inline-start" />
                          Approve
                        </Button>
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          {/if}
        </Card.Content>
      </Card.Root>

      <!-- Pending PR Approvals -->
      <Card.Root>
        <Card.Header>
          <Card.Title class="text-base">Pending Requisition Approvals</Card.Title>
          <Card.Description>Internal purchase requests awaiting sign-off</Card.Description>
        </Card.Header>
        <Card.Content>
          {#if data.pendingRequisitions.length === 0}
            <p class="text-muted-foreground text-sm">No Purchase Requisitions pending approval.</p>
          {:else}
            <div class="overflow-x-auto rounded-lg border">
              <Table.Root>
                <Table.Header>
                  <Table.Row class="bg-muted/40">
                    <Table.Head>PR</Table.Head>
                    <Table.Head>Dept</Table.Head>
                    <Table.Head>Role</Table.Head>
                    <Table.Head class="text-right">Est. Total</Table.Head>
                    <Table.Head class="text-right">Action</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each data.pendingRequisitions as pr (pr.id)}
                    <Table.Row>
                      <Table.Cell class="font-numeric text-xs font-medium">{pr.pr_number}</Table.Cell>
                      <Table.Cell class="text-xs">{pr.department ?? "—"}</Table.Cell>
                      <Table.Cell>
                        <Badge variant="outline" class="text-[10px]">
                          {pr.required_approval_role ?? "accountant"}+
                        </Badge>
                      </Table.Cell>
                      <Table.Cell class="font-numeric text-right text-xs font-medium">
                        {pr.currency} {formatMoneyDisplay(pr.estimated_total_tx)}
                      </Table.Cell>
                      <Table.Cell class="text-right">
                        <Button size="xs" disabled={busyId === pr.id} onclick={() => approvePr(pr.id)}>
                          <CheckIcon data-icon="inline-start" />
                          Approve
                        </Button>
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </div>
          {/if}
        </Card.Content>
      </Card.Root>
    </div>

    {#if data.varianceHoldLinks.length > 0}
      <Card.Root>
        <Card.Header>
          <Card.Title class="flex items-center gap-2 text-base">
            <AlertTriangleIcon class="text-destructive size-4" />
            2-Way / 3-Way Bill Variance Holds
          </Card.Title>
          <Card.Description>
            Pending Vendor Bill drafts exceeding configured price or quantity tolerances (admin/owner override required)
          </Card.Description>
        </Card.Header>
        <Card.Content>
          <div class="flex flex-col gap-2">
            {#each data.varianceHoldLinks as hold (hold.id)}
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                <div>
                  <span class="font-numeric font-medium">{hold.po_number}</span>
                  <span class="text-muted-foreground font-numeric ml-2">
                    Qty Var: {hold.qty_variance} · Price Var: {hold.price_variance_tx}
                  </span>
                </div>
                {#if hold.draft_id}
                  <Button size="xs" variant="outline" href={`/drafts/${hold.draft_id}`}>
                    Inspect Bill Draft
                  </Button>
                {/if}
              </div>
            {/each}
          </div>
        </Card.Content>
      </Card.Root>
    {/if}
  {/if}
</div>
