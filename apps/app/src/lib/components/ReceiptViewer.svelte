<script lang="ts">
interface Props {
  srcUrl?: string;
  mimeType?: string;
  alt?: string;
}

const { srcUrl, mimeType = "image/jpeg", alt = "Receipt attachment" }: Props = $props();
let zoom = $state(1);
let canvasEl: HTMLCanvasElement | undefined = $state();
let pdfError = $state("");

$effect(() => {
  if (!srcUrl || mimeType !== "application/pdf" || !canvasEl) return;
  let cancelled = false;
  (async () => {
    try {
      const pdfjs = await import("pdfjs-dist");
      const doc = await pdfjs.getDocument(srcUrl).promise;
      if (cancelled) return;
      const page = await doc.getPage(1);
      const viewport = page.getViewport({ scale: zoom * 1.25 });
      canvasEl.width = viewport.width;
      canvasEl.height = viewport.height;
      const ctx = canvasEl.getContext("2d");
      if (ctx) {
        await page.render({ canvasContext: ctx, viewport }).promise;
      }
    } catch (err) {
      pdfError = err instanceof Error ? err.message : "Failed to render PDF preview";
    }
  })();
  return () => {
    cancelled = true;
  };
});
</script>

<div
  class="rounded-lg border p-3"
  style="background: var(--zero-surface); border-color: var(--zero-border);"
  data-testid="receipt-viewer"
>
  <div class="mb-2 flex items-center justify-between text-xs">
    <span class="font-medium">Source Document Preview</span>
    <div class="flex gap-1">
      <button
        type="button"
        class="rounded border px-2 py-0.5 cursor-pointer"
        onclick={() => (zoom = Math.max(0.5, zoom - 0.25))}
      >
        -
      </button>
      <span class="px-1 font-mono">{Math.round(zoom * 100)}%</span>
      <button
        type="button"
        class="rounded border px-2 py-0.5 cursor-pointer"
        onclick={() => (zoom = Math.min(3, zoom + 0.25))}
      >
        +
      </button>
    </div>
  </div>

  {#if !srcUrl}
    <p class="py-12 text-center text-sm" style="color: var(--zero-muted);">No attachment linked to this draft.</p>
  {:else if mimeType === "application/pdf"}
    {#if pdfError}
      <p class="text-xs" style="color: var(--zero-danger-ink);">{pdfError}</p>
    {:else}
      <div class="max-h-[480px] overflow-auto">
        <canvas bind:this={canvasEl} class="mx-auto"></canvas>
      </div>
    {/if}
  {:else}
    <div class="max-h-[480px] overflow-auto">
      <img
        src={srcUrl}
        {alt}
        style={`transform: scale(${zoom}); transform-origin: top left;`}
        class="max-w-full rounded"
      />
    </div>
  {/if}
</div>
