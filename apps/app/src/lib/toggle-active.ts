import { toast } from "svelte-sonner";
import { apiFetch } from "#lib/api/client.ts";
import { workspace } from "#lib/state/workspace.svelte.ts";
import { errMessage } from "#lib/utils.ts";

export interface ActiveToggleRow {
  id: string;
  name: string;
  is_active: boolean;
}

/**
 * Shared archive/restore toggle for contacts and items rows: PATCHes
 * `{ isActive: !row.is_active }` to `url`, toasts with the row name, reloads
 * the list, and reports failures via toast. `setBusy` receives the row id
 * while the request is in flight and "" once it settles (success or failure).
 * Mirrors the pre-dedupe inline flows in the contacts/items routes.
 */
export async function toggleActiveFlag(opts: {
  url: string;
  row: ActiveToggleRow;
  setBusy: (id: string) => void;
  reload: () => Promise<void>;
}): Promise<void> {
  const { url, row, setBusy, reload } = opts;
  setBusy(row.id);
  const nextActive = !row.is_active;
  try {
    await apiFetch(url, {
      method: "PATCH",
      body: JSON.stringify({ isActive: nextActive }),
    });
    toast.success(
      nextActive
        ? `${workspace.t.toasts.restoredPrefix} ${row.name}`
        : `${workspace.t.toasts.archivedPrefix} ${row.name}`,
    );
    await reload();
  } catch (err) {
    toast.error(errMessage(err, workspace.t.toasts.updateFailed));
  } finally {
    setBusy("");
  }
}
