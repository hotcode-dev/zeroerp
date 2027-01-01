import { describe, expect, test } from "bun:test";
import type { DecimalString, UUIDv7 } from "@zeroerp/contracts";
import {
  BankReconciliationService,
  type StatementImportContextInput,
} from "../src/bank-reconciliation.service.ts";

// Exact type equality via the conditional-type identity trick (same pattern as
// posting-context-type-guards.test.ts). The three statement-import signatures
// used to carry byte-identical inline copies of the 7-field context contract;
// they now reference the named StatementImportContextInput base (Ponytail
// Rung 2: code reuse). These guards pin each public method's input to the
// canonical base plus its own extra fields, so re-inlining a field or drifting
// any signature fails `bun run typecheck` (bun test erases types).
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails `bun run typecheck` with
// TS2344. (A `true as Equals<X, Y>` cast would enforce nothing — it is erased
// at runtime, and TypeScript permits `true as false`.)
type Assert<T extends true> = T;

// previewStatementImport must accept exactly the base contract + orgId.
type _GuardPreviewParam = Assert<
  Equals<
    StatementImportContextInput & { orgId: UUIDv7 },
    Parameters<BankReconciliationService["previewStatementImport"]>[0]
  >
>;

// commitStatementImport must accept exactly the base contract + orgId + the
// four commit-specific fields — never widened or narrowed.
type _GuardCommitParam = Assert<
  Equals<
    StatementImportContextInput & {
      orgId: UUIDv7;
      originalFilename: string;
      statementOpeningTx?: DecimalString;
      statementClosingTx?: DecimalString;
      importedByUserId: UUIDv7;
    },
    Parameters<BankReconciliationService["commitStatementImport"]>[0]
  >
>;

describe("statement-import context input — single source of truth", () => {
  test("BankReconciliationService still exposes the import methods after the type extraction", () => {
    // Type-only extraction: the runtime surface is unchanged. The methods live
    // on the prototype (the constructor only stores its dependencies), so no
    // instance construction is needed to check existence.
    const proto = BankReconciliationService.prototype;
    expect(typeof proto.previewStatementImport).toBe("function");
    expect(typeof proto.commitStatementImport).toBe("function");
  });
});
