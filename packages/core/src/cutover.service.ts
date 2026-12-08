import { type CurrencyCode, type FiscalDate, type TaxRegime, newUuidV7 } from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";
import type { TaxRegistrationService } from "./tax-registrations.service.ts";

export class TaxRegistrationOverlapError extends Error {
  readonly code = "TAX_REGISTRATION_OVERLAP" as const;

  constructor(entityId: string, effectiveFrom: string) {
    super(
      `TAX_REGISTRATION_OVERLAP: tax registration starting ${effectiveFrom} overlaps existing registration on entity ${entityId}`,
    );
    this.name = "TaxRegistrationOverlapError";
  }
}

function dayBefore(isoDate: FiscalDate): FiscalDate {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Handles Thai legal-entity cutovers:
 * 1. Pre-Incorporation (Entity A) -> Thai Co., Ltd. (Entity B): provisions new `entity_id`,
 *    selectively clones Contacts & Items without touching Entity A history.
 * 2. Mid-Year Non-VAT -> VAT 7% cutover: closes prior open-ended registration and inserts
 *    effective-dated `vat_registered` row (mapping PG GiST `23P01` to `TAX_REGISTRATION_OVERLAP`).
 */
export class EntityCutoverService {
  constructor(private readonly taxRegistrations: TaxRegistrationService) {}

  async incorporateEntity(
    tx: DbTx,
    input: {
      orgId: string;
      sourceEntityId: string;
      legalName: string;
      legalNameLocal?: string;
      legalType?: "thai_co_ltd" | "other_corporate";
      taxId: string;
      branchCode?: string;
      timezone?: string;
      functionalCurrency?: CurrencyCode;
      functionalCurrencyScale?: number;
      activePackId?: string;
      incorporationDate: FiscalDate;
      initialTaxRegime?: TaxRegime;
      cloneContactIds?: readonly string[];
      cloneItemIds?: readonly string[];
    },
  ): Promise<{
    newEntityId: string;
    clonedContacts: number;
    clonedItems: number;
  }> {
    const src = await tx
      .selectFrom("sys.entities")
      .selectAll()
      .where("id", "=", input.sourceEntityId)
      .executeTakeFirstOrThrow();

    const newEntityId = newUuidV7();
    const branchCode = input.branchCode ?? "00000";
    await tx
      .insertInto("sys.entities")
      .values({
        id: newEntityId,
        org_id: input.orgId,
        legal_name: input.legalName,
        legal_name_local: input.legalNameLocal ?? null,
        legal_type: input.legalType ?? "thai_co_ltd",
        timezone: input.timezone ?? src.timezone,
        functional_currency: input.functionalCurrency ?? src.functional_currency,
        functional_currency_scale: input.functionalCurrencyScale ?? src.functional_currency_scale,
        active_pack_id: input.activePackId ?? src.active_pack_id,
        tax_id: input.taxId,
        branch_code: branchCode,
        is_active: true,
      })
      .execute();

    // Seed initial effective-dated tax registration on new entity
    await this.taxRegistrations.addRegistration(tx, {
      orgId: input.orgId,
      entityId: newEntityId,
      taxRegime: input.initialTaxRegime ?? "non_vat",
      effectiveFrom: input.incorporationDate,
      registrationNumber: input.taxId,
      branchCode,
    });

    // Selectively clone Contacts from Entity A -> Entity B
    let clonedContacts = 0;
    if (input.cloneContactIds && input.cloneContactIds.length > 0) {
      const srcContacts = await tx
        .selectFrom("ops.contacts")
        .selectAll()
        .where("entity_id", "=", input.sourceEntityId)
        .where("id", "in", [...input.cloneContactIds])
        .execute();

      for (const c of srcContacts) {
        await tx
          .insertInto("ops.contacts")
          .values({
            id: newUuidV7(),
            org_id: input.orgId,
            entity_id: newEntityId,
            contact_type: c.contact_type,
            legal_type: c.legal_type,
            name: c.name,
            name_local: c.name_local,
            tax_id: c.tax_id,
            sub_unit_code: c.sub_unit_code,
            bank_code: c.bank_code,
            bank_account_last4: c.bank_account_last4,
            bank_account_hash: c.bank_account_hash,
            ext: typeof c.ext === "string" ? c.ext : JSON.stringify(c.ext ?? {}),
            is_active: c.is_active,
          })
          .execute();
        clonedContacts++;
      }
    }

    // Selectively clone Items from Entity A -> Entity B (clearing source entity default_account_id)
    let clonedItems = 0;
    if (input.cloneItemIds && input.cloneItemIds.length > 0) {
      const srcItems = await tx
        .selectFrom("ops.items")
        .selectAll()
        .where("entity_id", "=", input.sourceEntityId)
        .where("id", "in", [...input.cloneItemIds])
        .execute();

      for (const item of srcItems) {
        await tx
          .insertInto("ops.items")
          .values({
            id: newUuidV7(),
            org_id: input.orgId,
            entity_id: newEntityId,
            sku: item.sku,
            name: item.name,
            name_local: item.name_local,
            default_tax_point: item.default_tax_point,
            default_account_id: null,
            unit_price: item.unit_price,
            currency: item.currency,
            ext: typeof item.ext === "string" ? item.ext : JSON.stringify(item.ext ?? {}),
            is_active: item.is_active,
          })
          .execute();
        clonedItems++;
      }
    }

    return { newEntityId, clonedContacts, clonedItems };
  }

  /**
   * Registers an effective-dated VAT/Non-VAT transition. If `closePriorOpenEnded` is true,
   * automatically closes an existing open-ended registration on `dayBefore(effectiveFrom)`.
   * Rejects overlapping date ranges with `TAX_REGISTRATION_OVERLAP` (HTTP 409).
   */
  async registerTaxRegimeTransition(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      taxRegime: TaxRegime;
      effectiveFrom: FiscalDate;
      effectiveTo?: FiscalDate;
      registrationNumber?: string;
      branchCode?: string;
      closePriorOpenEnded?: boolean;
    },
  ): Promise<{ id: string }> {
    if (input.closePriorOpenEnded) {
      const priorEnd = dayBefore(input.effectiveFrom);
      await tx
        .updateTable("ops.entity_tax_registrations")
        .set({ effective_to: priorEnd })
        .where("entity_id", "=", input.entityId)
        .where("effective_to", "is", null)
        .where("effective_from", "<", input.effectiveFrom)
        .execute();
    }

    try {
      return await this.taxRegistrations.addRegistration(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        taxRegime: input.taxRegime,
        effectiveFrom: input.effectiveFrom,
        ...(input.effectiveTo ? { effectiveTo: input.effectiveTo } : {}),
        ...(input.registrationNumber ? { registrationNumber: input.registrationNumber } : {}),
        ...(input.branchCode ? { branchCode: input.branchCode } : {}),
      });
    } catch (err) {
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === "23P01") {
        throw new TaxRegistrationOverlapError(input.entityId, input.effectiveFrom);
      }
      throw err;
    }
  }
}
