<script lang="ts">
  import { loadRuntimeConfig } from "#lib/api/client.ts";
  import { Badge } from "$lib/components/ui/badge";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Tabs from "$lib/components/ui/tabs";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import CheckIcon from "@lucide/svelte/icons/check";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import TerminalIcon from "@lucide/svelte/icons/terminal";
  import { onMount } from "svelte";
  import { toast } from "svelte-sonner";

  let { token = "" }: { token?: string } = $props();

  let publicOrigin = $state(
    typeof window !== "undefined" ? window.location.origin : "http://localhost:3000",
  );
  let copiedKey = $state("");

  onMount(async () => {
    const cfg = await loadRuntimeConfig();
    if (cfg.publicOrigin) {
      publicOrigin = cfg.publicOrigin;
    }
  });

  const mcpUrl = $derived(`${publicOrigin.replace(/\/+$/, "")}/mcp`);
  const tokenValue = $derived(token || "<YOUR_API_KEY>");

  const npxCommand = $derived(
    `npx add-mcp ${mcpUrl} --name zeroerp --header "Authorization: Bearer ${tokenValue}"`,
  );

  const claudeCommand = $derived(
    `claude mcp add --transport http --header "Authorization: Bearer ${tokenValue}" zeroerp ${mcpUrl}`,
  );

  const codexCommand = $derived(
    `export ZEROERP_API_KEY="${tokenValue}"\ncodex mcp add zeroerp --url ${mcpUrl} --bearer-token-env-var ZEROERP_API_KEY`,
  );

  const codexToml = $derived(
    `[mcp_servers.zeroerp]\nurl = "${mcpUrl}"\nbearer_token_env_var = "ZEROERP_API_KEY"`,
  );

  const antigravityCommand = $derived(
    `agy mcp add --type http -H "Authorization: Bearer ${tokenValue}" zeroerp ${mcpUrl}`,
  );

  const genericJson = $derived(
    JSON.stringify(
      {
        mcpServers: {
          zeroerp: {
            url: mcpUrl,
            headers: {
              Authorization: `Bearer ${tokenValue}`,
            },
          },
        },
      },
      null,
      2,
    ),
  );

  async function copySnippet(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      copiedKey = id;
      setTimeout(() => {
        if (copiedKey === id) copiedKey = "";
      }, 2000);
    } catch {
      toast.info(text);
    }
  }
</script>

<Card.Root>
  <Card.Header class="flex flex-col gap-1">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <Card.Title class="flex items-center gap-2 text-base">
        <TerminalIcon class="size-4" />
        {workspace.t.settings.mcpSetupTitle}
      </Card.Title>
      <Badge variant="outline" class="font-mono text-[11px]">POST /mcp</Badge>
    </div>
    <Card.Description>{workspace.t.settings.mcpSetupDesc}</Card.Description>
  </Card.Header>

  <Card.Content class="flex flex-col gap-5">
    <!-- Endpoint bar -->
    <div class="flex flex-col gap-1.5">
      <span class="text-muted-foreground text-xs font-medium">
        {workspace.t.settings.mcpEndpointLabel}
      </span>
      <div class="bg-muted/40 flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
        <code class="font-mono text-xs break-all">{mcpUrl}</code>
        <Button
          variant="outline"
          size="xs"
          class="shrink-0"
          onclick={() => copySnippet("endpoint", mcpUrl)}
        >
          {#if copiedKey === "endpoint"}
            <CheckIcon data-icon="inline-start" />
            {workspace.t.common.copied}
          {:else}
            <CopyIcon data-icon="inline-start" />
            {workspace.t.common.copy}
          {/if}
        </Button>
      </div>
    </div>

    <!-- Quick Install All (npx add-mcp) -->
    <div class="flex flex-col gap-2">
      <div class="flex flex-col gap-0.5">
        <span class="text-sm font-semibold">{workspace.t.settings.mcpQuickInstallTitle}</span>
        <span class="text-muted-foreground text-xs">
          {workspace.t.settings.mcpQuickInstallDesc}
        </span>
      </div>
      <div class="bg-muted/40 relative rounded-lg border p-3">
        <pre class="overflow-x-auto pr-20 font-mono text-xs leading-relaxed"><code>{npxCommand}</code></pre>
        <Button
          variant="outline"
          size="xs"
          class="absolute top-2.5 right-2.5"
          onclick={() => copySnippet("npx", npxCommand)}
        >
          {#if copiedKey === "npx"}
            <CheckIcon data-icon="inline-start" />
            {workspace.t.common.copied}
          {:else}
            <CopyIcon data-icon="inline-start" />
            {workspace.t.settings.copyCommand}
          {/if}
        </Button>
      </div>
      <p class="text-muted-foreground text-xs">
        {#if token}
          {workspace.t.settings.mcpTokenLiveHint}
        {:else}
          {workspace.t.settings.mcpTokenPlaceholderHint}
        {/if}
      </p>
    </div>

    <!-- Client-Specific Instructions -->
    <div class="flex flex-col gap-2.5">
      <span class="text-sm font-semibold">{workspace.t.settings.mcpClientSpecificTitle}</span>
      <Tabs.Root value="claude" class="flex flex-col gap-3">
        <div class="max-w-full overflow-x-auto">
          <Tabs.List class="w-full sm:w-fit">
            <Tabs.Trigger value="claude" class="px-2.5 text-xs sm:text-sm">
              Claude
            </Tabs.Trigger>
            <Tabs.Trigger value="codex" class="px-2.5 text-xs sm:text-sm">
              Codex
            </Tabs.Trigger>
            <Tabs.Trigger value="antigravity" class="px-2.5 text-xs sm:text-sm">
              Antigravity
            </Tabs.Trigger>
            <Tabs.Trigger value="json" class="px-2.5 text-xs sm:text-sm">
              Cursor / JSON
            </Tabs.Trigger>
          </Tabs.List>
        </div>

        <Tabs.Content value="claude" class="flex flex-col gap-2">
          <p class="text-muted-foreground text-xs">{workspace.t.settings.mcpClaudeNote}</p>
          <div class="bg-muted/40 relative rounded-lg border p-3">
            <pre class="overflow-x-auto pr-20 font-mono text-xs leading-relaxed"><code>{claudeCommand}</code></pre>
            <Button
              variant="outline"
              size="xs"
              class="absolute top-2.5 right-2.5"
              onclick={() => copySnippet("claude", claudeCommand)}
            >
              {#if copiedKey === "claude"}
                <CheckIcon data-icon="inline-start" />
                {workspace.t.common.copied}
              {:else}
                <CopyIcon data-icon="inline-start" />
                {workspace.t.common.copy}
              {/if}
            </Button>
          </div>
        </Tabs.Content>

        <Tabs.Content value="codex" class="flex flex-col gap-2">
          <p class="text-muted-foreground text-xs">{workspace.t.settings.mcpCodexNote}</p>
          <div class="bg-muted/40 relative rounded-lg border p-3">
            <pre class="overflow-x-auto pr-20 font-mono text-xs leading-relaxed"><code>{codexCommand}</code></pre>
            <Button
              variant="outline"
              size="xs"
              class="absolute top-2.5 right-2.5"
              onclick={() => copySnippet("codex-cli", codexCommand)}
            >
              {#if copiedKey === "codex-cli"}
                <CheckIcon data-icon="inline-start" />
                {workspace.t.common.copied}
              {:else}
                <CopyIcon data-icon="inline-start" />
                {workspace.t.common.copy}
              {/if}
            </Button>
          </div>
          <div class="bg-muted/40 relative rounded-lg border p-3">
            <pre class="overflow-x-auto pr-20 font-mono text-xs leading-relaxed"><code>{codexToml}</code></pre>
            <Button
              variant="outline"
              size="xs"
              class="absolute top-2.5 right-2.5"
              onclick={() => copySnippet("codex-toml", codexToml)}
            >
              {#if copiedKey === "codex-toml"}
                <CheckIcon data-icon="inline-start" />
                {workspace.t.common.copied}
              {:else}
                <CopyIcon data-icon="inline-start" />
                {workspace.t.common.copy}
              {/if}
            </Button>
          </div>
        </Tabs.Content>

        <Tabs.Content value="antigravity" class="flex flex-col gap-2">
          <p class="text-muted-foreground text-xs">{workspace.t.settings.mcpAntigravityNote}</p>
          <div class="bg-muted/40 relative rounded-lg border p-3">
            <pre class="overflow-x-auto pr-20 font-mono text-xs leading-relaxed"><code>{antigravityCommand}</code></pre>
            <Button
              variant="outline"
              size="xs"
              class="absolute top-2.5 right-2.5"
              onclick={() => copySnippet("antigravity", antigravityCommand)}
            >
              {#if copiedKey === "antigravity"}
                <CheckIcon data-icon="inline-start" />
                {workspace.t.common.copied}
              {:else}
                <CopyIcon data-icon="inline-start" />
                {workspace.t.common.copy}
              {/if}
            </Button>
          </div>
        </Tabs.Content>

        <Tabs.Content value="json" class="flex flex-col gap-2">
          <p class="text-muted-foreground text-xs">{workspace.t.settings.mcpJsonNote}</p>
          <div class="bg-muted/40 relative rounded-lg border p-3">
            <pre class="overflow-x-auto pr-20 font-mono text-xs leading-relaxed"><code>{genericJson}</code></pre>
            <Button
              variant="outline"
              size="xs"
              class="absolute top-2.5 right-2.5"
              onclick={() => copySnippet("json", genericJson)}
            >
              {#if copiedKey === "json"}
                <CheckIcon data-icon="inline-start" />
                {workspace.t.common.copied}
              {:else}
                <CopyIcon data-icon="inline-start" />
                {workspace.t.common.copy}
              {/if}
            </Button>
          </div>
        </Tabs.Content>
      </Tabs.Root>
    </div>
  </Card.Content>
</Card.Root>
