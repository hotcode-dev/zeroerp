<script lang="ts">
  import type { Component } from "svelte";
  import * as Empty from "#lib/components/ui/empty";

  /**
   * Shared empty-state list block (contacts, items, ledger, settlements,
   * documents, reports, consolidation, procurement pages). One source for
   * the dashed-border Root + Header/Media/Title/Description structure so a
   * styling or markup change propagates to every list instead of 13
   * byte-identical copies.
   */
  interface Props {
    icon: Component;
    title: string;
    description: string;
  }

  let { icon: Icon, title, description }: Props = $props();
</script>

<Empty.Root class="border border-dashed py-10">
  <Empty.Header>
    <Empty.Media variant="icon">
      <Icon />
    </Empty.Media>
    <Empty.Title>{title}</Empty.Title>
    <Empty.Description>
      {description}
    </Empty.Description>
  </Empty.Header>
</Empty.Root>