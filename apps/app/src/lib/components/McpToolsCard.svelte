<script lang="ts">
  import { apiFetch } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import { Input } from "$lib/components/ui/input";
  import { Spinner } from "$lib/components/ui/spinner";
  import * as Table from "$lib/components/ui/table";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import SearchIcon from "@lucide/svelte/icons/search";
  import WrenchIcon from "@lucide/svelte/icons/wrench";

  type ToolCategory = "read" | "draft" | "master_data" | "module";

  interface McpToolItem {
    name: string;
    description: string;
    readOnly: boolean;
    source: string;
    category: ToolCategory;
  }

  let tools = $state<McpToolItem[]>([]);
  let loading = $state(false);
  let search = $state("");
  let category = $state<"all" | ToolCategory>("all");

  async function loadTools() {
    loading = true;
    try {
      const res = await apiFetch<{ items: McpToolItem[] }>("/api/v1/mcp/tools");
      tools = res.items ?? [];
    } catch {
      tools = [];
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void workspace.selectedEntityId;
    void loadTools();
  });

  const counts = $derived({
    all: tools.length,
    read: tools.filter((t) => t.category === "read").length,
    draft: tools.filter((t) => t.category === "draft").length,
    master_data: tools.filter((t) => t.category === "master_data").length,
    module: tools.filter((t) => t.category === "module").length,
  });

  const filteredTools = $derived.by(() => {
    const q = search.trim().toLowerCase();
    return tools.filter((tool) => {
      if (category !== "all" && tool.category !== category) return false;
      if (!q) return true;
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q) ||
        tool.source.toLowerCase().includes(q)
      );
    });
  });

  const filterButtons = $derived<Array<{ id: "all" | ToolCategory; label: string; count: number }>>(
    [
      { id: "all", label: workspace.t.settings.mcpToolsFilterAll, count: counts.all },
      { id: "read", label: workspace.t.settings.mcpToolsFilterRead, count: counts.read },
      { id: "draft", label: workspace.t.settings.mcpToolsFilterDraft, count: counts.draft },
      {
        id: "master_data",
        label: workspace.t.settings.mcpToolsFilterMasterData,
        count: counts.master_data,
      },
      { id: "module", label: workspace.t.settings.mcpToolsFilterModule, count: counts.module },
    ],
  );
</script>

<Card.Root>
  <Card.Header class="flex flex-col gap-1">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <Card.Title class="flex items-center gap-2 text-base">
        <WrenchIcon class="size-4" />
        {workspace.t.settings.mcpToolsTitle}
      </Card.Title>
      <Badge variant="secondary" class="font-numeric text-[11px]">
        {tools.length} {workspace.t.settings.mcpToolsCountSuffix}
      </Badge>
    </div>
    <Card.Description>{workspace.t.settings.mcpToolsDesc}</Card.Description>
  </Card.Header>

  <Card.Content class="flex flex-col gap-4">
    <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="relative w-full sm:max-w-xs">
        <SearchIcon
          class="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2"
        />
        <Input
          bind:value={search}
          placeholder={workspace.t.settings.mcpToolsSearchPlaceholder}
          class="h-8 pl-8 text-xs"
        />
      </div>

      <div class="flex flex-wrap items-center gap-1.5">
        {#each filterButtons as btn (btn.id)}
          <Button
            variant={category === btn.id ? "default" : "outline"}
            size="xs"
            onclick={() => (category = btn.id)}
          >
            {btn.label}
            <span class="font-numeric ml-1 opacity-75">({btn.count})</span>
          </Button>
        {/each}
      </div>
    </div>

    {#if loading && tools.length === 0}
      <div class="text-muted-foreground flex items-center justify-center gap-2 py-8 text-xs">
        <Spinner />
        <span>{workspace.t.common.loading}</span>
      </div>
    {:else if filteredTools.length === 0}
      <div class="text-muted-foreground rounded-lg border py-8 text-center text-xs">
        {workspace.t.settings.mcpToolsEmpty}
      </div>
    {:else}
      <div class="max-h-112 overflow-auto rounded-lg border">
        <Table.Root>
          <Table.Header>
            <Table.Row class="bg-muted/40 hover:bg-muted/40">
              <Table.Head>{workspace.t.settings.mcpToolsColTool}</Table.Head>
              <Table.Head>{workspace.t.settings.mcpToolsColSource}</Table.Head>
              <Table.Head>{workspace.t.settings.mcpToolsColAccess}</Table.Head>
              <Table.Head>{workspace.t.settings.mcpToolsColDescription}</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {#each filteredTools as tool (tool.name)}
              <Table.Row>
                <Table.Cell class="font-mono text-xs font-medium whitespace-nowrap">
                  {tool.name}
                </Table.Cell>
                <Table.Cell class="whitespace-nowrap">
                  <Badge
                    variant={tool.source === "core" ? "secondary" : "outline"}
                    class="font-mono text-[11px]"
                  >
                    {tool.source}
                  </Badge>
                </Table.Cell>
                <Table.Cell class="whitespace-nowrap">
                  <Badge variant={tool.readOnly ? "outline" : "warning"} class="text-[11px]">
                    {tool.readOnly
                      ? workspace.t.settings.mcpToolsReadOnlyBadge
                      : workspace.t.settings.mcpToolsWriteBadge}
                  </Badge>
                </Table.Cell>
                <Table.Cell class="text-muted-foreground text-xs">
                  {tool.description}
                </Table.Cell>
              </Table.Row>
            {/each}
          </Table.Body>
        </Table.Root>
      </div>
    {/if}
  </Card.Content>
</Card.Root>
