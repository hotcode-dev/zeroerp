import { describe, expect, test } from "bun:test";
import {
  PostingOrchestrator,
  type ResolvedBankPostingContext,
  type ResolvedPostingContext,
} from "../src/posting.orchestrator.ts";

// Exact type equality via the conditional-type identity trick (same pattern as
// mcp-master-data-input-contracts.test.ts). TS method parameters are bivariant,
// so a re-inlined resolved-posting shape on any posting method could silently
// drift wider or narrower than the canonical named type with no error. These
// guards pin each method to the single source-of-truth type extracted in
// posting.orchestrator.ts (previously inlined 3x there).
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails `bun run typecheck` with
// TS2344. (A `true as Equals<X, Y>` cast would enforce nothing — it is erased
// at runtime, and TypeScript permits `true as false`.)
type Assert<T extends true> = T;

// postSettlementInTx must accept exactly the full resolved posting context.
type _GuardSettlementParam = Assert<
  Equals<ResolvedPostingContext, Parameters<PostingOrchestrator["postSettlementInTx"]>[2]>
>;

// resolveEntityAndFxPreTx must return exactly the full resolved posting context.
type _GuardResolveReturn = Assert<
  Equals<
    ResolvedPostingContext,
    Awaited<ReturnType<PostingOrchestrator["resolveEntityAndFxPreTx"]>>
  >
>;

// postBankTransactionInTx must accept exactly the narrow bank posting context
// (3-field entity subset + fx quartet) — never widened to the full entity.
type _GuardBankParam = Assert<
  Equals<ResolvedBankPostingContext, Parameters<PostingOrchestrator["postBankTransactionInTx"]>[2]>
>;

describe("resolved posting context — single source of truth", () => {
  test("PostingOrchestrator still exposes the posting methods after the type extraction", () => {
    // Type-only extraction: the runtime surface is unchanged. The methods live
    // on the prototype (the constructor only stores its dependencies), so no
    // instance construction is needed to check existence.
    const proto = PostingOrchestrator.prototype;
    expect(typeof proto.postSettlementInTx).toBe("function");
    expect(typeof proto.resolveEntityAndFxPreTx).toBe("function");
    expect(typeof proto.postBankTransactionInTx).toBe("function");
  });
});
