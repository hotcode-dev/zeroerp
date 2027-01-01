<script lang="ts">
  import { Button } from "#lib/components/ui/button";
  import { workspace } from "#lib/state/workspace.svelte.ts";
  import ArchiveIcon from "@lucide/svelte/icons/archive";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";

  /**
   * Shared archive/restore row button (contacts, items, ledger accounts,
   * legal entities). Owns the icon choice, variant/size, i18n labels and
   * busy/disabled behavior; callers keep their own toggle handler, and extra
   * attrs (data-testid, data-contact-id, data-item-id, ...) pass through.
   */
  interface Props {
    isActive: boolean;
    busy: boolean;
    onToggle: () => void;
  }

  let { isActive, busy, onToggle, ...rest }: Props & Record<`data-${string}`, unknown> = $props();
</script>

<Button {...rest} variant="outline" size="xs" disabled={busy} onclick={onToggle}>
  {#if isActive}
    <ArchiveIcon data-icon="inline-start" />
    {workspace.t.common.archive}
  {:else}
    <RotateCcwIcon data-icon="inline-start" />
    {workspace.t.common.restore}
  {/if}
</Button>