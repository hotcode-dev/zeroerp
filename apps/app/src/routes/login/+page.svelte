<script lang="ts">
import { goto } from "$app/navigation";
import { apiFetch, setActiveEntityId } from "$lib/api/client.ts";

let email = $state("founder@zeroerp.local");
let password = $state("zeroerp-demo-password");
let errorMsg = $state("");
let submitting = $state(false);

async function onSubmit(e: SubmitEvent) {
  e.preventDefault();
  errorMsg = "";
  submitting = true;
  try {
    const res = await apiFetch<{
      entities: Array<{ id: string }>;
    }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password, surface: "web_cookie" }),
    });
    if (res.entities[0]) {
      setActiveEntityId(res.entities[0].id);
    }
    await goto("/inbox");
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : "Sign-in failed.";
  } finally {
    submitting = false;
  }
}
</script>

<div class="mx-auto mt-16 max-w-sm rounded-lg border p-6 shadow-xs" style="background: var(--zero-surface); border-color: var(--zero-border);">
  <h1 class="text-xl font-bold">Sign in to ZeroERP</h1>
  <p class="mt-1 text-xs" style="color: var(--zero-muted);">
    PostgreSQL-enforced double-entry accounting workspace
  </p>

  {#if errorMsg}
    <div class="mt-3 rounded p-2 text-xs" style="background: var(--zero-danger-bg); color: var(--zero-danger-ink);">
      {errorMsg}
    </div>
  {/if}

  <form class="mt-4 space-y-3" onsubmit={onSubmit}>
    <label class="block text-xs font-medium">
      Email
      <input
        type="email"
        bind:value={email}
        required
        class="mt-1 w-full rounded border px-3 py-2 text-sm"
        style="border-color: var(--zero-border);"
      />
    </label>
    <label class="block text-xs font-medium">
      Password
      <input
        type="password"
        bind:value={password}
        required
        class="mt-1 w-full rounded border px-3 py-2 text-sm"
        style="border-color: var(--zero-border);"
      />
    </label>
    <button
      type="submit"
      disabled={submitting}
      class="w-full rounded py-2 text-sm font-medium cursor-pointer disabled:opacity-50"
      style="background: var(--zero-accent); color: var(--zero-accent-ink);"
    >
      {submitting ? "Signing in…" : "Sign In"}
    </button>
  </form>
</div>
