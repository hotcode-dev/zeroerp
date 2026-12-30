<script lang="ts">
  import type { NewDocumentSubmitInput } from "#lib/api/documents.ts";
  import NewDocumentDialog from "$lib/components/NewDocumentDialog.svelte";
  import { newDocumentFlow } from "$lib/state/new-document-flow.svelte.ts";
  import { workspace } from "$lib/state/workspace.svelte.ts";

  interface Props {
    onSubmit: (input: NewDocumentSubmitInput) => void | Promise<void>;
  }
  let { onSubmit }: Props = $props();
</script>

<!--
  Thin host for the new-document dialog: binds the shared `newDocumentFlow`
  state + `workspace` currency to NewDocumentDialog so the inbox and documents
  routes collapse their byte-identical wiring to a single `onSubmit` prop.
  Mirrors the pre-dedupe inline <NewDocumentDialog ...> blocks in both pages.
-->
<NewDocumentDialog
  open={newDocumentFlow.open}
  contacts={newDocumentFlow.contacts}
  accounts={newDocumentFlow.accounts}
  defaultCurrency={workspace.activeEntity?.functionalCurrency ?? "THB"}
  submitting={newDocumentFlow.submitting}
  error={newDocumentFlow.error}
  onClose={newDocumentFlow.closeDialog}
  onCreateContact={newDocumentFlow.createContact}
  {onSubmit}
/>