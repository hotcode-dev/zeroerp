import { type FiscalDate, newUuidV7, type TaxRegime } from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";

export class TaxRegistrationService {
  async addRegistration(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      taxRegime: TaxRegime;
      effectiveFrom: FiscalDate;
      effectiveTo?: FiscalDate;
      registrationNumber?: string;
      branchCode?: string;
    },
  ): Promise<{ id: string }> {
    const id = newUuidV7();
    await tx
      .insertInto("ops.entity_tax_registrations")
      .values({
        id,
        org_id: input.orgId,
        entity_id: input.entityId,
        tax_regime: input.taxRegime,
        effective_from: input.effectiveFrom,
        effective_to: input.effectiveTo ?? null,
        registration_number: input.registrationNumber ?? null,
        branch_code: input.branchCode ?? "00000",
      })
      .execute();
    return { id };
  }

  async resolveRegimeOnDate(
    tx: DbTx,
    entityId: string,
    asOfDate: FiscalDate,
  ): Promise<{ taxRegime: TaxRegime; registrationNumber?: string; branchCode: string }> {
    const row = await tx
      .selectFrom("ops.entity_tax_registrations")
      .select(["tax_regime", "registration_number", "branch_code"])
      .where("entity_id", "=", entityId)
      .where("effective_from", "<=", asOfDate)
      .where((eb) => eb.or([eb("effective_to", "is", null), eb("effective_to", ">=", asOfDate)]))
      .executeTakeFirst();

    if (!row) {
      return { taxRegime: "non_vat", branchCode: "00000" };
    }
    return {
      taxRegime: row.tax_regime as TaxRegime,
      ...(row.registration_number ? { registrationNumber: row.registration_number } : {}),
      branchCode: row.branch_code,
    };
  }
}
