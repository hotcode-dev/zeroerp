<script lang="ts">
  import { goto } from "$app/navigation";
  import { Spinner } from "$lib/components/ui/spinner";
  import { workspace } from "$lib/state/workspace.svelte.ts";
  import { onMount } from "svelte";

  onMount(() => {
    void goto("/inbox");
  });
</script>

<div class="flex min-h-[50vh] flex-col items-center justify-center gap-3 text-center">
  <Spinner class="text-primary size-5" />
  <p class="text-muted-foreground text-sm">{workspace.t.common.loadingWorkspace}</p>
</div>
