<script lang="ts">
  import * as Dialog from "#lib/components/ui/dialog";
  import type { DialogSize } from "#lib/components/ui/dialog";
  import { cn } from "#lib/utils.js";
  import type { Snippet } from "svelte";

  interface Props {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    title: string;
    description?: string;
    size?: DialogSize;
    showCloseButton?: boolean;
    headerBadges?: Snippet;
    children: Snippet;
    footer?: Snippet;
    bodyClass?: string;
    footerClass?: string;
    contentClass?: string;
  }

  let {
    open = $bindable(false),
    onOpenChange,
    title,
    description,
    size = "md",
    showCloseButton = true,
    headerBadges,
    children,
    footer,
    bodyClass,
    footerClass,
    contentClass,
  }: Props = $props();

  function handleOpenChange(next: boolean) {
    open = next;
    onOpenChange?.(next);
  }
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
  <Dialog.Content
    {size}
    {showCloseButton}
    class={cn(
      "flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0",
      contentClass,
    )}
  >
    <Dialog.Header class="shrink-0 border-b px-5 pt-5 pb-4 pr-12 sm:px-6">
      <div class="flex flex-wrap items-center gap-2">
        <Dialog.Title class="text-base font-semibold tracking-tight text-foreground sm:text-lg">
          {title}
        </Dialog.Title>
        {#if headerBadges}
          {@render headerBadges()}
        {/if}
      </div>
      {#if description}
        <Dialog.Description class="text-xs leading-relaxed text-muted-foreground sm:text-sm">
          {description}
        </Dialog.Description>
      {/if}
    </Dialog.Header>

    <div
      class={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 sm:px-6 sm:py-5",
        bodyClass,
      )}
    >
      {@render children()}
    </div>

    {#if footer}
      <div
        class={cn(
          "bg-muted/40 flex shrink-0 flex-col-reverse gap-2 border-t px-5 py-3.5 sm:flex-row sm:items-center sm:justify-end sm:px-6",
          footerClass,
        )}
      >
        {@render footer()}
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>
