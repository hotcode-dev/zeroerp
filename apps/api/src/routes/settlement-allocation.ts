import { z } from "@hono/zod-openapi";
import { DecimalStringSchema, TaxBorneBySchema } from "@zeroerp/contracts";
import type { PostSettlementAllocationInput } from "@zeroerp/runtime";

// Single source for the settlement-allocation request body (Ponytail Rung 2):
// previously inlined byte-identically in settlements.ts (PostSettlementBodySchema)
// and bank-accounts.ts (SettleStatementLineBodySchema). The wire schema is
// unchanged — both endpoints validate the exact same fields.
export const SettlementAllocationRequestSchema = z.object({
  documentId: z.string().uuid(),
  allocatedDocCcy: DecimalStringSchema,
  whtDeductedTx: DecimalStringSchema.optional(),
  whtIncomeType: z.string().min(1).max(64).optional(),
  taxBorneBy: TaxBorneBySchema.optional(),
});

// Maps validated request allocations onto the runtime posting payload,
// omitting unset optionals — identical semantics to the former inline copies
// in both settle handlers. Return type is pinned to the runtime's own input
// interface so any drift in PostSettlementAllocationInput fails typecheck here.
export function toRuntimeSettlementAllocations(
  allocations: readonly z.infer<typeof SettlementAllocationRequestSchema>[],
): PostSettlementAllocationInput[] {
  return allocations.map((a) => ({
    documentId: a.documentId,
    allocatedDocCcy: a.allocatedDocCcy,
    ...(a.whtDeductedTx !== undefined ? { whtDeductedTx: a.whtDeductedTx } : {}),
    ...(a.whtIncomeType ? { whtIncomeType: a.whtIncomeType } : {}),
    ...(a.taxBorneBy ? { taxBorneBy: a.taxBorneBy } : {}),
  }));
}
