<script lang="ts">
  import { Badge } from "#lib/components/ui/badge";
  import { workspace } from "#lib/state/workspace.svelte.ts";

  /**
   * Shared is_active status cell for row tables (contacts, items, ledger
   * accounts, legal entities). One source for the variant + i18n labels so a
   * change propagates to every list instead of four byte-identical copies.
   */
  interface Props {
    isActive: boolean;
  }

  let { isActive }: Props = $props();
</script>

<Badge variant={isActive ? "success" : "secondary"}>
  {isActive ? workspace.t.common.active : workspace.t.common.archived}
</Badge>