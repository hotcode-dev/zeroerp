<script lang="ts">
import { goto } from "$app/navigation";
import { onMount } from "svelte";

onMount(() => {
  void goto("/inbox");
});
</script>

<p class="text-sm" style="color: var(--zero-muted);">Loading ZeroERP workspace…</p>
