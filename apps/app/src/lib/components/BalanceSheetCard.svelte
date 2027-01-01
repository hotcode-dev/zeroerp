<script lang="ts">
  import { Badge } from "#lib/components/ui/badge";
  import * as Card from "#lib/components/ui/card";
  import * as Table from "#lib/components/ui/table";
  import { translateCode } from "#lib/i18n/index.ts";
  import { workspace } from "#lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "#lib/utils.js";

  interface BsRow {
    code: string;
    nameEn: string;
    accountType?: string;
    closingDebit: string;
    closingCredit: string;
  }

  interface BsStatement {
    asOfDate: string;
    assets: BsRow[];
    liabilities: BsRow[];
    equity: BsRow[];
    totalAssets: string;
    totalLiabilities: string;
    totalEquity: string;
  }

  interface Props {
    statement: BsStatement;
  }

  const { statement }: Props = $props();
</script>

<Card.Root>
  <Card.Header>
    <Card.Title class="text-base">
      {workspace.t.reports.tabBs} ({workspace.t.reports.asOfPrefix} {statement.asOfDate})
    </Card.Title>
    <Card.Description>
      {workspace.t.reports.assetsLabel}
      <strong class="font-numeric">{formatMoneyDisplay(statement.totalAssets)}</strong>
      · {workspace.t.reports.liabilitiesLabel}
      <strong class="font-numeric">{formatMoneyDisplay(statement.totalLiabilities)}</strong>
      · {workspace.t.reports.equityLabel}
      <strong class="font-numeric">{formatMoneyDisplay(statement.totalEquity)}</strong>
    </Card.Description>
  </Card.Header>
  <Card.Content>
    <div class="overflow-x-auto rounded-lg border">
      <Table.Root>
        <Table.Header>
          <Table.Row class="bg-muted/40 hover:bg-muted/40">
            <Table.Head class="w-28">{workspace.t.ledger.colCode}</Table.Head>
            <Table.Head>{workspace.t.reports.colAccount}</Table.Head>
            <Table.Head>{workspace.t.reports.colClass}</Table.Head>
            <Table.Head class="text-right">{workspace.t.reports.colClosingDr}</Table.Head>
            <Table.Head class="text-right">{workspace.t.reports.colClosingCr}</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each [...statement.assets, ...statement.liabilities, ...statement.equity] as r (r.code)}
            <Table.Row>
              <Table.Cell class="font-numeric font-medium">{r.code}</Table.Cell>
              <Table.Cell>{r.nameEn}</Table.Cell>
              <Table.Cell>
                <Badge variant="outline">
                  {r.accountType ? translateCode(workspace.t, r.accountType) : "—"}
                </Badge>
              </Table.Cell>
              <Table.Cell class="font-numeric text-right">
                {formatMoneyDisplay(r.closingDebit)}
              </Table.Cell>
              <Table.Cell class="font-numeric text-right">
                {formatMoneyDisplay(r.closingCredit)}
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    </div>
  </Card.Content>
</Card.Root>