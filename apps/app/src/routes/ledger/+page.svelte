<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { Badge, type BadgeVariant } from "$lib/components/ui/badge";
  import * as Card from "$lib/components/ui/card";
  import * as Empty from "$lib/components/ui/empty";
  import { Input } from "$lib/components/ui/input";
  import { Skeleton } from "$lib/components/ui/skeleton";
  import * as Table from "$lib/components/ui/table";
  import * as ToggleGroup from "$lib/components/ui/toggle-group";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import BookOpenIcon from "@lucide/svelte/icons/book-open";
  import CalendarRangeIcon from "@lucide/svelte/icons/calendar-range";
  import LockIcon from "@lucide/svelte/icons/lock";
  import LockOpenIcon from "@lucide/svelte/icons/lock-open";
  import SearchIcon from "@lucide/svelte/icons/search";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  interface AccountRow {
    id: string;
    code: string;
    name_en: string;
    name_local: string | null;
    account_type: string;
    is_active: boolean;
  }

  interface PeriodRow {
    id: string;
    name: string;
    start_date: string;
    end_date: string;
    status: string;
  }

  let accounts = $state<AccountRow[]>([]);
  let periods = $state<PeriodRow[]>([]);
  let loading = $state(true);
  let search = $state("");
  let accountTypeFilter = $state("all");

  const filteredAccounts = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return accounts.filter((a) => {
      if (accountTypeFilter !== "all" && a.account_type !== accountTypeFilter) return false;
      if (!q) return true;
      return (
        a.code.toLowerCase().includes(q) ||
        a.name_en.toLowerCase().includes(q) ||
        (a.name_local?.toLowerCase().includes(q) ?? false)
      );
    });
  });

  function periodVariant(status: string): BadgeVariant {
    if (status === "open") return "success";
    if (status === "soft_closed") return "warning";
    return "secondary";
  }

  onMount(async () => {
    try {
      const [aRes, pRes] = await Promise.all([
        apiFetch<{ items: AccountRow[] }>("/api/v1/ledger/accounts"),
        apiFetch<{ items: PeriodRow[] }>("/api/v1/ledger/periods"),
      ]);
      accounts = aRes.items;
      periods = pRes.items;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to load ledger metadata.");
    } finally {
      loading = false;
    }
  });
</script>

<svelte:head>
  <title>{workspace.t.ledger.title} · {workspace.t.appName}</title>
</svelte:head>

<div class="flex flex-col gap-6">
  <div class="flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight">{workspace.t.ledger.title}</h1>
    <p class="text-muted-foreground text-sm">{workspace.t.ledger.subtitle}</p>
  </div>

  <!-- Fiscal Periods -->
  <Card.Root>
    <Card.Header>
      <div class="flex items-center gap-2">
        <CalendarRangeIcon class="text-muted-foreground size-4" />
        <Card.Title class="text-base">Fiscal Periods</Card.Title>
        <Badge variant="secondary" class="font-numeric">{periods.length}</Badge>
      </div>
      <Card.Description>
        PostgreSQL exclusion constraints enforce non-overlapping date ranges and period lock gates.
      </Card.Description>
    </Card.Header>

    <Card.Content>
      {#if loading}
        <div class="grid gap-3 sm:grid-cols-3">
          <Skeleton class="h-24 w-full" />
          <Skeleton class="h-24 w-full" />
          <Skeleton class="h-24 w-full" />
        </div>
      {:else if periods.length === 0}
        <Empty.Root class="border border-dashed py-8">
          <Empty.Header>
            <Empty.Media variant="icon">
              <CalendarRangeIcon />
            </Empty.Media>
            <Empty.Title>No fiscal periods defined</Empty.Title>
            <Empty.Description>
              Create an open fiscal period before posting operational journal entries.
            </Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {#each periods as p (p.id)}
            <div class="bg-background flex flex-col gap-2 rounded-lg border p-3.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-medium text-sm">{p.name}</span>
                <Badge variant={periodVariant(p.status)} class="capitalize">
                  {#if p.status === "open"}
                    <LockOpenIcon data-icon="inline-start" />
                  {:else}
                    <LockIcon data-icon="inline-start" />
                  {/if}
                  {p.status.replaceAll("_", " ")}
                </Badge>
              </div>
              <div class="font-numeric text-muted-foreground text-xs">
                {p.start_date} – {p.end_date}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </Card.Content>
  </Card.Root>

  <!-- Chart of Accounts -->
  <Card.Root>
    <Card.Header>
      <div class="flex items-center gap-2">
        <BookOpenIcon class="text-muted-foreground size-4" />
        <Card.Title class="text-base">Chart of Accounts</Card.Title>
        <Badge variant="secondary" class="font-numeric">{filteredAccounts.length}</Badge>
      </div>
      <Card.Description>
        Active general ledger accounts with bilingual English and Thai statutory descriptions.
      </Card.Description>
    </Card.Header>

    <Card.Content class="flex flex-col gap-4">
      <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div class="relative w-full lg:max-w-xs">
          <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
          <Input
            type="search"
            bind:value={search}
            placeholder="Filter by code, English or Thai name…"
            class="pl-9"
            aria-label="Filter accounts"
          />
        </div>

        <div class="max-w-full overflow-x-auto">
          <ToggleGroup.Root
            type="single"
            value={accountTypeFilter}
            onValueChange={(v) => {
              if (v) accountTypeFilter = v;
            }}
            size="sm"
            class="bg-muted flex-nowrap rounded-lg p-1"
            aria-label="Filter accounts by classification"
          >
            <ToggleGroup.Item value="all" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">All</ToggleGroup.Item>
            <ToggleGroup.Item value="asset" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">Asset</ToggleGroup.Item>
            <ToggleGroup.Item value="liability" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">Liability</ToggleGroup.Item>
            <ToggleGroup.Item value="equity" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">Equity</ToggleGroup.Item>
            <ToggleGroup.Item value="revenue" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">Revenue</ToggleGroup.Item>
            <ToggleGroup.Item value="expense" class="min-w-11 shrink-0 px-3 text-xs sm:min-w-0">Expense</ToggleGroup.Item>
          </ToggleGroup.Root>
        </div>
      </div>
      {#if loading}
        <div class="flex flex-col gap-2.5">
          <Skeleton class="h-9 w-full" />
          <Skeleton class="h-9 w-full" />
          <Skeleton class="h-9 w-full" />
        </div>
      {:else if filteredAccounts.length === 0}
        <Empty.Root class="border border-dashed py-10">
          <Empty.Header>
            <Empty.Media variant="icon">
              <BookOpenIcon />
            </Empty.Media>
            <Empty.Title>No matching accounts</Empty.Title>
            <Empty.Description>Adjust your search query or account class filter.</Empty.Description>
          </Empty.Header>
        </Empty.Root>
      {:else}
        <div class="overflow-x-auto rounded-lg border">
          <Table.Root>
            <Table.Header>
              <Table.Row class="bg-muted/40 hover:bg-muted/40">
                <Table.Head class="w-28">Code</Table.Head>
                <Table.Head>Name (EN)</Table.Head>
                <Table.Head>Name (TH)</Table.Head>
                <Table.Head>Type</Table.Head>
                <Table.Head class="text-right">Status</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each filteredAccounts as a (a.id)}
                <Table.Row>
                  <Table.Cell class="font-numeric font-medium">{a.code}</Table.Cell>
                  <Table.Cell class="font-medium">{a.name_en}</Table.Cell>
                  <Table.Cell class="text-muted-foreground">{a.name_local ?? "—"}</Table.Cell>
                  <Table.Cell>
                    <Badge variant="outline" class="capitalize">{a.account_type}</Badge>
                  </Table.Cell>
                  <Table.Cell class="text-right">
                    <Badge variant={a.is_active ? "success" : "secondary"}>
                      {a.is_active ? "Active" : "Inactive"}
                    </Badge>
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
