<script lang="ts">
  import * as Field from "$lib/components/ui/field";
  import * as Select from "$lib/components/ui/select";
  import { workspace } from "$lib/state/workspace.svelte.ts";

  interface Props {
    id: string;
    value?: "payee" | "payer_one_time" | "payer_recurring";
  }

  let {
    id,
    value = $bindable("payee"),
  }: Props = $props();
</script>

<Field.Field>
  <Field.FieldLabel for={id}>
    {workspace.t.documents.taxBorneByLabel}
  </Field.FieldLabel>
  <Select.Root
    type="single"
    value={value}
    onValueChange={(v) => {
      if (v === "payee" || v === "payer_one_time" || v === "payer_recurring") {
        value = v;
      }
    }}
  >
    <Select.Trigger id={id} class="w-full text-xs">
      <span class="truncate">
        {value === "payer_one_time"
          ? workspace.t.documents.taxBornePayerOneTime
          : value === "payer_recurring"
            ? workspace.t.documents.taxBornePayerRecurring
            : workspace.t.documents.taxBornePayee}
      </span>
    </Select.Trigger>
    <Select.Content>
      <Select.Item value="payee" label={workspace.t.documents.taxBornePayee}>
        {workspace.t.documents.taxBornePayee}
      </Select.Item>
      <Select.Item
        value="payer_one_time"
        label={workspace.t.documents.taxBornePayerOneTime}
      >
        {workspace.t.documents.taxBornePayerOneTime}
      </Select.Item>
      <Select.Item
        value="payer_recurring"
        label={workspace.t.documents.taxBornePayerRecurring}
      >
        {workspace.t.documents.taxBornePayerRecurring}
      </Select.Item>
    </Select.Content>
  </Select.Root>
</Field.Field>