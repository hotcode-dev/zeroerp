<script lang="ts">
  import AccountSelectOptions from "$lib/components/AccountSelectOptions.svelte";
  import * as Select from "$lib/components/ui/select";
  import type { ComponentProps } from "svelte";

  let { accounts, contentClass }: ComponentProps<AccountSelectOptions> = $props();
</script>

<Select.Root type="single" value="" onValueChange={() => {}}>
  <Select.Trigger id="acct-options-trigger" class="w-full">
    <span class="truncate">Select account</span>
  </Select.Trigger>
  <AccountSelectOptions {accounts} contentClass={contentClass} />
</Select.Root>
