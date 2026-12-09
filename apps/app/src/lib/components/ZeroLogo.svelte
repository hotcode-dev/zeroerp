<script lang="ts">
  import { cn } from "$lib/utils.js";

  interface Props {
    class?: string;
  }

  const { class: className }: Props = $props();
</script>

<div
  class={cn(
    "bg-primary text-primary-foreground flex size-8 shrink-0 items-center justify-center rounded-lg shadow-xs",
    className,
  )}
  aria-hidden="true"
>
  <svg
    viewBox="0 0 24 24"
    fill="none"
    class="size-4"
    stroke="currentColor"
    stroke-width="2.2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path d="M5 7h14" />
    <path d="M19 7L5 17" />
    <path d="M5 17h14" />
    <circle cx="19" cy="17" r="1.5" fill="currentColor" stroke="none" />
  </svg>
</div>
