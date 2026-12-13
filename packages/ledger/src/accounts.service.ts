import {
  type CurrencyCode,
  newUuidV7,
  type SystemAccountRole,
  type TaxRegime,
} from "@zeroerp/contracts";
import type { CoaSeedPlan } from "@zeroerp/contracts/server";
import type { DbTx } from "@zeroerp/db";

/**
 * Owns mutable Chart of Accounts operations (seeding, activation on VAT cutover, soft-archiving),
 * separated from read-only `LedgerQueryPort`.
 */
export class AccountService {
  async seedCoa(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      plan: CoaSeedPlan;
      isVatRegistered: boolean;
      taxRegime?: TaxRegime;
    },
  ): Promise<Record<string, string>> {
    const codeToId: Record<string, string> = {};
    const regime: TaxRegime =
      input.taxRegime ?? (input.isVatRegistered ? "vat_registered" : "non_vat");

    for (const acct of input.plan.accounts) {
      const existing = await tx
        .selectFrom("ledger.accounts")
        .select("id")
        .where("entity_id", "=", input.entityId)
        .where("code", "=", acct.code)
        .executeTakeFirst();

      const id = existing?.id ?? newUuidV7();
      const keepActiveForSalesTax = regime === "sales_tax" && acct.systemRole === "VAT_OUTPUT";
      const isActive =
        !(acct.inactiveInNonVat && regime !== "vat_registered") || keepActiveForSalesTax;

      if (!existing) {
        await tx
          .insertInto("ledger.accounts")
          .values({
            id,
            org_id: input.orgId,
            entity_id: input.entityId,
            code: acct.code,
            name_en: acct.nameEn,
            name_local: acct.nameLocal ?? null,
            account_type: acct.accountType,
            normal_balance: acct.normalBalance,
            is_control_account: acct.isControlAccount ?? false,
            is_active: isActive,
          })
          .execute();
      }
      codeToId[acct.code] = id;

      if (acct.systemRole) {
        await tx
          .insertInto("ledger.entity_system_accounts")
          .values({
            org_id: input.orgId,
            entity_id: input.entityId,
            role: acct.systemRole,
            account_id: id,
          })
          .onConflict((oc) => oc.columns(["entity_id", "role"]).doNothing())
          .execute();
      }
    }

    return codeToId;
  }

  async activateSystemAccounts(
    tx: DbTx,
    entityId: string,
    roles: readonly SystemAccountRole[],
  ): Promise<void> {
    if (roles.length === 0) return;
    const rows = await tx
      .selectFrom("ledger.entity_system_accounts")
      .select("account_id")
      .where("entity_id", "=", entityId)
      .where("role", "in", [...roles])
      .execute();

    const ids = rows.map((r) => r.account_id);
    if (ids.length === 0) return;

    await tx
      .updateTable("ledger.accounts")
      .set({ is_active: true, archived_at: null })
      .where("entity_id", "=", entityId)
      .where("id", "in", ids)
      .execute();
  }

  async createAccount(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      code: string;
      nameEn: string;
      nameLocal?: string;
      accountType: "asset" | "liability" | "equity" | "revenue" | "expense";
      normalBalance: "debit" | "credit";
      isControlAccount?: boolean;
      lockedCurrency?: CurrencyCode;
    },
  ): Promise<{ id: string }> {
    const id = newUuidV7();
    await tx
      .insertInto("ledger.accounts")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        code: input.code,
        name_en: input.nameEn,
        name_local: input.nameLocal ?? null,
        account_type: input.accountType,
        normal_balance: input.normalBalance,
        is_control_account: input.isControlAccount ?? false,
        locked_currency: input.lockedCurrency ?? null,
        is_active: true,
      })
      .execute();
    return { id };
  }

  async softArchiveAccount(tx: DbTx, entityId: string, accountId: string): Promise<void> {
    await tx
      .updateTable("ledger.accounts")
      .set({ is_active: false, archived_at: new Date() })
      .where("entity_id", "=", entityId)
      .where("id", "=", accountId)
      .execute();
  }

  async restoreAccount(tx: DbTx, entityId: string, accountId: string): Promise<void> {
    await tx
      .updateTable("ledger.accounts")
      .set({ is_active: true, archived_at: null })
      .where("entity_id", "=", entityId)
      .where("id", "=", accountId)
      .execute();
  }
}
