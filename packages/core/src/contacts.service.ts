import { createHash } from "node:crypto";
import { type CounterpartyLegalType, newUuidV7 } from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";
import type { z } from "zod";

export function hashBankAccount(bankCode: string, accountNo: string): string {
  const normalized = `${bankCode.trim().toUpperCase()}:${accountNo.replace(/\D/g, "")}`;
  return createHash("sha256").update(normalized).digest("hex");
}

export class ContactService {
  async createContact(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      contactType: "customer" | "vendor" | "both";
      legalType: CounterpartyLegalType;
      name: string;
      nameLocal?: string;
      taxId?: string;
      subUnitCode?: string;
      bankCode?: string;
      bankAccountNo?: string;
      paymentTermsDays?: number;
      paymentTermsLabel?: string;
      ext?: Record<string, unknown>;
      extSchemas?: Readonly<Record<string, z.ZodType>>;
    },
  ): Promise<{ id: string }> {
    const validatedExt = this.validateExt(input.ext ?? {}, input.extSchemas);
    const id = newUuidV7();
    const digits = input.bankAccountNo?.replace(/\D/g, "");
    const bankLast4 = digits && digits.length >= 4 ? digits.slice(-4) : null;
    const bankHash = input.bankCode && digits ? hashBankAccount(input.bankCode, digits) : null;

    await tx
      .insertInto("ops.contacts")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        contact_type: input.contactType,
        legal_type: input.legalType,
        name: input.name,
        name_local: input.nameLocal ?? null,
        tax_id: input.taxId ?? null,
        sub_unit_code: input.subUnitCode ?? null,
        bank_code: input.bankCode ?? null,
        bank_account_last4: bankLast4,
        bank_account_hash: bankHash,
        payment_terms_days: input.paymentTermsDays ?? null,
        payment_terms_label: input.paymentTermsLabel ?? null,
        ext: JSON.stringify(validatedExt),
      })
      .execute();

    return { id };
  }

  async updateContactBankAccount(
    tx: DbTx,
    input: {
      entityId: string;
      contactId: string;
      bankCode: string;
      bankAccountNo: string;
    },
  ): Promise<{ bankAccountChanged: boolean }> {
    const existing = await tx
      .selectFrom("ops.contacts")
      .select(["bank_account_hash"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.contactId)
      .executeTakeFirstOrThrow();

    const digits = input.bankAccountNo.replace(/\D/g, "");
    const nextHash = hashBankAccount(input.bankCode, digits);
    const changed = existing.bank_account_hash !== null && existing.bank_account_hash !== nextHash;

    await tx
      .updateTable("ops.contacts")
      .set({
        bank_code: input.bankCode,
        bank_account_last4: digits.slice(-4),
        bank_account_hash: nextHash,
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.contactId)
      .execute();

    return { bankAccountChanged: changed };
  }

  async checkBankAccountWarning(
    tx: DbTx,
    entityId: string,
    contactId: string,
    bankCode: string,
    bankAccountNo: string,
  ): Promise<boolean> {
    const row = await tx
      .selectFrom("ops.contacts")
      .select("bank_account_hash")
      .where("entity_id", "=", entityId)
      .where("id", "=", contactId)
      .executeTakeFirst();
    if (!row) return true;
    const incoming = hashBankAccount(bankCode, bankAccountNo);
    return row.bank_account_hash === null || row.bank_account_hash !== incoming;
  }

  private validateExt(
    ext: Record<string, unknown>,
    schemas?: Readonly<Record<string, z.ZodType>>,
  ): Record<string, unknown> {
    if (!schemas) return ext;
    const out: Record<string, unknown> = { ...ext };
    for (const [moduleId, schema] of Object.entries(schemas)) {
      if (moduleId in out) {
        out[moduleId] = schema.parse(out[moduleId]);
      }
    }
    return out;
  }
}
