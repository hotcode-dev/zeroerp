import { toast } from "svelte-sonner";
import { workspace } from "#lib/state/workspace.svelte.ts";

/**
 * Single-source copy→toast→2s-reset feedback flow shared by the
 * consolidation/reports TB-digest copy buttons, the minted API-key copy
 * button, and the chat-pairing command copy button. Callers keep their own
 * empty-value guard; `setCopied` drives the local icon-swap flag. On write
 * failure the generic copyFailed toast is shown and the flag stays untouched.
 * Mirrors the pre-dedupe inline flows.
 */
export async function copyWithFeedback(
  text: string,
  successMessage: string,
  setCopied: (value: boolean) => void,
): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    toast.success(successMessage);
    setTimeout(() => setCopied(false), 2000);
  } catch {
    toast.error(workspace.t.common.copyFailed);
  }
}
