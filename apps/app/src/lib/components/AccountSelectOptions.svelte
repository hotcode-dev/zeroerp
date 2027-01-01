<script lang="ts">
  import type { AccountOption } from "#lib/api/accounts.ts";
  import * as Select from "$lib/components/ui/select";

  // Narrow view of the canonical account row — derived from the single source
  // so field renames break here at compile time too.
  type AccountOptionView = Pick<AccountOption, "id" | "code" | "name_en">;

  interface Props {
    accounts: AccountOptionView[];
    contentClass?: string;
  }

  let { accounts, contentClass = "max-h-64" }: Props = $props();
</script>

<Select.Content class={contentClass}>
  {#each accounts as acct (acct.id)}
    <Select.Item value={acct.id} label={`${acct.code} · ${acct.name_en}`}>
      <span class="font-numeric text-muted-foreground mr-2 text-xs">{acct.code}</span>
      <span class="truncate">{acct.name_en}</span>
    </Select.Item>
  {/each}
</Select.Content>
