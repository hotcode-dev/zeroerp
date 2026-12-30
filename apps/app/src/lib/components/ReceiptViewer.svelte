<script lang="ts">
  import * as Alert from "$lib/components/ui/alert";
  import { errMessage } from "$lib/utils.js";
  import { Button } from "$lib/components/ui/button";
  import * as Card from "$lib/components/ui/card";
  import * as Empty from "$lib/components/ui/empty";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import AlertCircleIcon from "@lucide/svelte/icons/alert-circle";
  import FileImageIcon from "@lucide/svelte/icons/file-image";
  import RotateCcwIcon from "@lucide/svelte/icons/rotate-ccw";
  import ZoomInIcon from "@lucide/svelte/icons/zoom-in";
  import ZoomOutIcon from "@lucide/svelte/icons/zoom-out";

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
        pdfError = errMessage(err, "Failed to render PDF preview");
      }
    })();
    return () => {
      cancelled = true;
    };
  });
</script>

<Card.Root data-testid="receipt-viewer">
  <Card.Header class="flex flex-row items-center justify-between gap-2 pb-3">
    <div class="flex flex-col gap-0.5">
      <Card.Title class="text-sm">{workspace.t.draftDetail.receiptTitle}</Card.Title>
      <Card.Description class="text-xs">
        {workspace.t.draftDetail.receiptDesc}
      </Card.Description>
    </div>

    <div class="flex items-center gap-1">
      <Button
        variant="outline"
        size="icon-xs"
        disabled={!srcUrl || zoom <= 0.5}
        onclick={() => (zoom = Math.max(0.5, zoom - 0.25))}
        aria-label={workspace.t.draftDetail.zoomOut}
      >
        <ZoomOutIcon />
      </Button>
      <span class="font-numeric text-muted-foreground min-w-11 text-center text-xs">
        {Math.round(zoom * 100)}%
      </span>
      <Button
        variant="outline"
        size="icon-xs"
        disabled={!srcUrl || zoom >= 3}
        onclick={() => (zoom = Math.min(3, zoom + 0.25))}
        aria-label={workspace.t.draftDetail.zoomIn}
      >
        <ZoomInIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        disabled={!srcUrl || zoom === 1}
        onclick={() => (zoom = 1)}
        aria-label={workspace.t.draftDetail.resetZoom}
      >
        <RotateCcwIcon />
      </Button>
    </div>
  </Card.Header>

  <Card.Content>
    {#if !srcUrl}
      <Empty.Root class="border border-dashed py-12">
        <Empty.Header>
          <Empty.Media variant="icon">
            <FileImageIcon />
          </Empty.Media>
          <Empty.Title>{workspace.t.draftDetail.noAttachmentTitle}</Empty.Title>
          <Empty.Description>
            {workspace.t.draftDetail.noAttachmentDesc}
          </Empty.Description>
        </Empty.Header>
      </Empty.Root>
    {:else if mimeType === "application/pdf"}
      {#if pdfError}
        <Alert.Root variant="destructive">
          <AlertCircleIcon />
          <Alert.Title>{workspace.t.draftDetail.pdfRenderError}</Alert.Title>
          <Alert.Description>{pdfError}</Alert.Description>
        </Alert.Root>
      {:else}
        <div class="bg-muted/40 max-h-[520px] overflow-auto rounded-lg border p-3">
          <canvas bind:this={canvasEl} class="mx-auto"></canvas>
        </div>
      {/if}
    {:else}
      <div class="bg-muted/40 max-h-[520px] overflow-auto rounded-lg border p-3">
        <img
          src={srcUrl}
          {alt}
          style={`transform: scale(${zoom}); transform-origin: top left;`}
          class="max-w-full rounded transition-transform duration-150"
        />
      </div>
    {/if}
  </Card.Content>
</Card.Root>
