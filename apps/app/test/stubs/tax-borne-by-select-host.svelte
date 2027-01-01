<script lang="ts">
  import TaxBorneBySelect from "#lib/components/TaxBorneBySelect.svelte";

  let value = $state<"payee" | "payer_one_time" | "payer_recurring">("payee");
</script>

<TaxBorneBySelect id="doc-tax-borne" bind:value={value} />
<span data-testid="bound-value">{value}</span>