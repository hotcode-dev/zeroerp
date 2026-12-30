<script lang="ts">
  import * as Select from "$lib/components/ui/select";

  interface AccountOption {
    id: string;
    code: string;
    name_en: string;
  }

  interface Props {
    accounts: AccountOption[];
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
