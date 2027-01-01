<script lang="ts">
  import { Skeleton } from "#lib/components/ui/skeleton";

  /**
   * Shared table loading skeleton (items, contacts, documents, settlements,
   * procurement catalog/purchase-orders/receipts/requisitions pages). One
   * source for the `flex flex-col gap-2.5` wrapper + full-width h-10 rows
   * so a styling change propagates to every list instead of 8 byte-identical
   * copies. `rows` defaults to 2; the contacts/documents pages pass rows={3}.
   */
  interface Props {
    rows?: number;
  }

  let { rows = 2 }: Props = $props();
</script>

<div class="flex flex-col gap-2.5">
  {#each Array.from({ length: rows }) as _row}
    <Skeleton class="h-10 w-full" />
  {/each}
</div>