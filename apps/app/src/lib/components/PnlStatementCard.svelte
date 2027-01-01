<script lang="ts">
  import { Badge } from "#lib/components/ui/badge";
  import * as Card from "#lib/components/ui/card";
  import * as Table from "#lib/components/ui/table";
  import { translateCode } from "#lib/i18n/index.ts";
  import { workspace } from "#lib/state/workspace.svelte.ts";
  import { formatMoneyDisplay } from "#lib/utils.js";

  interface PnlRow {
    code: string;
    nameEn: string;
    accountType?: string;
    periodDebit?: string;
    periodCredit?: string;
  }

  interface PnlStatement {
    revenue: PnlRow[];
    expenses: PnlRow[];
    totalRevenue: string;
    totalExpenses: string;
    netIncome: string;
  }

  interface Props {
    statement: PnlStatement;
    fromDate: string;
    toDate: string;
  }

  const { statement, fromDate, toDate }: Props = $props();
</script>

<Card.Root>
  <Card.Header>
    <Card.Title class="text-base">{workspace.t.reports.tabPnl} ({fromDate} – {toDate})</Card.Title>
    <Card.Description>
      {workspace.t.reports.totalRevenue}
      <strong class="font-numeric">{formatMoneyDisplay(statement.totalRevenue)}</strong>
      · {workspace.t.reports.totalExpenses}
      <strong class="font-numeric">{formatMoneyDisplay(statement.totalExpenses)}</strong>
      · {workspace.t.reports.netIncome}
      <strong class="font-numeric">{formatMoneyDisplay(statement.netIncome)}</strong>
    </Card.Description>
  </Card.Header>
  <Card.Content class="flex flex-col gap-4">
    <div class="overflow-x-auto rounded-lg border">
      <Table.Root>
        <Table.Header>
          <Table.Row class="bg-muted/40 hover:bg-muted/40">
            <Table.Head class="w-28">{workspace.t.ledger.colCode}</Table.Head>
            <Table.Head>{workspace.t.reports.colAccount}</Table.Head>
            <Table.Head>{workspace.t.reports.colClass}</Table.Head>
            <Table.Head class="text-right">{workspace.t.reports.colPeriodDr}</Table.Head>
            <Table.Head class="text-right">{workspace.t.reports.colPeriodCr}</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each [...statement.revenue, ...statement.expenses] as r (r.code)}
            <Table.Row>
              <Table.Cell class="font-numeric font-medium">{r.code}</Table.Cell>
              <Table.Cell>{r.nameEn}</Table.Cell>
              <Table.Cell>
                <Badge variant="outline">
                  {r.accountType ? translateCode(workspace.t, r.accountType) : "—"}
                </Badge>
              </Table.Cell>
              <Table.Cell class="font-numeric text-right">
                {formatMoneyDisplay(r.periodDebit ?? "0.00")}
              </Table.Cell>
              <Table.Cell class="font-numeric text-right">
                {formatMoneyDisplay(r.periodCredit ?? "0.00")}
              </Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    </div>
  </Card.Content>
</Card.Root>