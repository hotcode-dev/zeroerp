import type { CounterpartyLegalType } from "@zeroerp/contracts";
import { toast } from "svelte-sonner";
import type { AccountOption } from "#lib/api/accounts.ts";
import { StructuredLedgerApiError } from "#lib/api/client.ts";
import {
  type ContactOption,
  createDocumentDraft,
  loadDocumentFormRefs,
  type NewDocumentSubmitInput,
  quickCreateContact,
} from "#lib/api/documents.ts";
import { errMessage } from "#lib/utils.ts";
import { workspace } from "./workspace.svelte.ts";

interface QuickContactInput {
  name: string;
  contactType: "vendor" | "customer";
  legalType: CounterpartyLegalType;
}

class NewDocumentFlowState {
  open = $state(false);
  submitting = $state(false);
  error = $state("");
  contacts = $state<ContactOption[]>([]);
  accounts = $state<AccountOption[]>([]);
  refsLoaded = $state(false);

  // Arrow-function fields: these are handed to Svelte props/event handlers,
  // which invoke them without a receiver.
  openDialog = async () => {
    this.error = "";
    this.open = true;
    if (this.refsLoaded) return;
    try {
      const refs = await loadDocumentFormRefs();
      this.contacts = refs.contacts;
      this.accounts = refs.accounts;
      this.refsLoaded = true;
    } catch (err) {
      this.error = errMessage(err, "Failed to load contacts and accounts.");
    }
  };

  createContact = async (input: QuickContactInput): Promise<string | null> => {
    this.error = "";
    try {
      const created = await quickCreateContact(input);
      this.contacts = [...this.contacts, created];
      toast.success(`${workspace.t.toasts.contactAddedPrefix} ${created.name}`);
      return created.id;
    } catch (err) {
      this.error = errMessage(err, "Failed to create contact.");
      return null;
    }
  };

  closeDialog = () => {
    this.open = false;
  };

  /**
   * Shared submit flow for the new-document dialog (inbox / documents routes):
   * resets the error, flips `submitting`, calls createDocumentDraft, closes the
   * dialog, toasts per outcome (posted vs draft-saved), maps
   * StructuredLedgerApiError -> `${userMessage} ${recoveryHint}` into `error`
   * (Error.message otherwise, `fallbackError` for anything else), and always
   * clears `submitting`. Per-page side effects ride along as hooks:
   * `onPosted` (inbox: statusBanner), `onDraftSaved` (documents:
   * pendingDraftCount bump), and `onSettled` reload — which receives `posted`
   * because documents reloads only after a posted document, while inbox
   * reloads in both branches. Mirrors the pre-dedupe inline submitNewDocument
   * flows in both pages.
   */
  submit = async (
    input: NewDocumentSubmitInput,
    opts: {
      /** Per-page fallback copy for non-Error rejections. */
      fallbackError: string;
      /** Extra side effects after a posted document (before the reload). */
      onPosted?: (docNumber: string) => void;
      /** Extra side effects after a draft is saved (before the draft toast). */
      onDraftSaved?: () => void;
      /** Page reload after success; `posted` distinguishes the two branches. */
      onSettled?: (posted: boolean) => void | Promise<void>;
    },
  ): Promise<void> => {
    this.error = "";
    this.submitting = true;
    try {
      const res = await createDocumentDraft(input);
      this.open = false;
      if (res.docNumber) {
        opts.onPosted?.(res.docNumber);
        toast.success(`${workspace.t.toasts.postedPrefix} ${res.docNumber}`);
      } else {
        opts.onDraftSaved?.();
        toast.success(workspace.t.toasts.draftSavedInbox);
      }
      await opts.onSettled?.(Boolean(res.docNumber));
    } catch (err) {
      if (err instanceof StructuredLedgerApiError) {
        this.error = `${err.structured.userMessage} ${err.structured.recoveryHint}`;
      } else {
        this.error = errMessage(err, opts.fallbackError);
      }
    } finally {
      this.submitting = false;
    }
  };

  // Module state survives SvelteKit route navigation, so route pages call this
  // on mount: a dialog left open (or a stale error) must not reappear on
  // return. The refs cache (refsLoaded/contacts/accounts) is intentionally
  // kept across navigations.
  reset() {
    this.open = false;
    this.submitting = false;
    this.error = "";
  }
}

export const newDocumentFlow = new NewDocumentFlowState();
