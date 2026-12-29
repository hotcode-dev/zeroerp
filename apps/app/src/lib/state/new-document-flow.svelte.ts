import type { CounterpartyLegalType } from "@zeroerp/contracts";
import { toast } from "svelte-sonner";
import {
  type ContactOption,
  type DocumentAccountOption,
  loadDocumentFormRefs,
  quickCreateContact,
} from "#lib/api/documents.ts";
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
  accounts = $state<DocumentAccountOption[]>([]);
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
      this.error = err instanceof Error ? err.message : "Failed to load contacts and accounts.";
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
      this.error = err instanceof Error ? err.message : "Failed to create contact.";
      return null;
    }
  };

  closeDialog = () => {
    this.open = false;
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
