import { toast } from "svelte-sonner";
import { apiFetch } from "#lib/api/client.ts";
import { errMessage } from "#lib/utils.ts";

/**
 * Shared "email PDF" submit flow for the procurement route pages
 * (purchase-orders / rfqs): POSTs `{ to, message? }` (message omitted when
 * blank) to `endpoint`, toasts per `delivery.status` — sent (success toast +
 * `closeDialog` + `onSent` reload), skipped (provider-misconfig info toast +
 * `closeDialog`), failed (error toast, dialog stays open) — and reports
 * request failures via `messages.failed` fallback copy. `setSending` toggles
 * the page's in-flight flag (dialog spinner + re-entrancy) synchronously
 * before the request and clears it once settled. Mirrors the pre-dedupe
 * inline handleSendEmail flows in both pages.
 */
export async function sendProcurementEmailPdf(opts: {
  endpoint: string;
  /** Response field carrying the document number (`poNumber` vs `rfqNumber`). */
  numberField: "poNumber" | "rfqNumber";
  to: string;
  message: string;
  /** Parameterized copy: provider-misconfig notice (skipped) + catch fallback (failed). */
  messages: { skipped: string; failed: string };
  setSending: (sending: boolean) => void;
  closeDialog: () => void;
  onSent: () => void | Promise<void>;
}): Promise<void> {
  const { endpoint, numberField, to, message, messages, setSending, closeDialog, onSent } = opts;
  const toTrim = to.trim();
  if (!toTrim) return;
  setSending(true);
  try {
    const res = await apiFetch<
      Record<typeof numberField, string> & {
        delivery: { status: "sent" | "skipped" | "failed"; error?: string };
      }
    >(endpoint, {
      method: "POST",
      body: JSON.stringify({
        to: toTrim,
        ...(message.trim() ? { message: message.trim() } : {}),
      }),
    });
    if (res.delivery.status === "sent") {
      toast.success(`Emailed ${res[numberField]} PDF to ${toTrim}.`);
      closeDialog();
      await onSent();
    } else if (res.delivery.status === "skipped") {
      toast.info(messages.skipped);
      closeDialog();
    } else {
      toast.error(`Email failed: ${res.delivery.error ?? "provider error"}`);
    }
  } catch (err) {
    toast.error(errMessage(err, messages.failed));
  } finally {
    setSending(false);
  }
}
