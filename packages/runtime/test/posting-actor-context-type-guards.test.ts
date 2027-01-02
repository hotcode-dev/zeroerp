import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  type ApproveDraftInput,
  type PostBankTransactionInput,
  type PostingActorContext,
  PostingOrchestrator,
  type PostSettlementInput,
} from "../src/posting.orchestrator.ts";

// Compile-time drift guards (enforced by `bun run typecheck`; bun test erases
// types). The 5-field actor/audit contract — actor, approverRole,
// varianceOverrideReason, correlationId, idempotencyKey — was copy-pasted 3x
// across the posting/approval input interfaces and is now single-sourced in
// PostingActorContext. Each consumer must keep exactly the canonical field
// set with exact optionality: re-inlining, dropping, or widening/narrowing a
// field fails these Assert<Equals<...>> guards with TS2344 at typecheck.
// (Same pattern as posting-context-type-guards.test.ts.)
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails `bun run typecheck`.
// (A `true as Equals<X, Y>` cast would enforce nothing — erased at runtime.)
type Assert<T extends true> = T;

type ActorContextFields =
  | "actor"
  | "approverRole"
  | "varianceOverrideReason"
  | "correlationId"
  | "idempotencyKey";

// postSettlement's input must carry exactly the canonical contract block.
type _GuardSettlementActorBlock = Assert<
  Equals<Pick<PostSettlementInput, ActorContextFields>, PostingActorContext>
>;

// approveAndPostDraft's input must carry exactly the canonical contract block.
type _GuardApproveActorBlock = Assert<
  Equals<Pick<ApproveDraftInput, ActorContextFields>, PostingActorContext>
>;

// postBankTransaction's input must carry exactly the canonical contract block.
type _GuardBankActorBlock = Assert<
  Equals<Pick<PostBankTransactionInput, ActorContextFields>, PostingActorContext>
>;

// Source-inspection guards: the contract block lives in exactly one place and
// the out-of-scope single-field annotations are untouched.
const SRC = readFileSync(new URL("../src/posting.orchestrator.ts", import.meta.url), "utf8");
const countOf = (needle: string): number => SRC.split(needle).length - 1;

describe("posting actor/audit context — single source of truth", () => {
  test("the contract block is declared exactly once, verbatim, in PostingActorContext", () => {
    expect(SRC).toContain(`export interface PostingActorContext {
  actor: HumanPostingActor;
  approverRole?: ProcurementActorRole;
  varianceOverrideReason?: string;
  correlationId: string;
  idempotencyKey?: string;
}`);
    // Distinctive markers of the block: one occurrence each (the base interface).
    expect(countOf("approverRole?: ProcurementActorRole;")).toBe(1);
    expect(countOf("varianceOverrideReason?: string;")).toBe(1);
  });

  test("all three input interfaces extend the base; no inline re-copy", () => {
    expect(countOf("export interface PostSettlementInput extends PostingActorContext {")).toBe(1);
    expect(countOf("export interface ApproveDraftInput extends PostingActorContext {")).toBe(1);
    expect(countOf("export interface PostBankTransactionInput extends PostingActorContext {")).toBe(
      1,
    );
    // The pre-refactor bare declarations are gone.
    expect(SRC).not.toContain("export interface PostSettlementInput {");
    expect(SRC).not.toContain("export interface ApproveDraftInput {");
    expect(SRC).not.toContain("export interface PostBankTransactionInput {");
  });

  test("standalone actor annotations outside the contract block are untouched", () => {
    // 9 single-field `actor: HumanPostingActor;` annotations remain in the file
    // (insertDomainEvent params + inline input shapes elsewhere + the
    // reverseAndMarkOriginal reversal ctx) + 1 inside the
    // base interface = 10. The task explicitly carved these out of scope.
    expect(countOf("actor: HumanPostingActor;")).toBe(10);
    // The sibling service keeps its own standalone annotations — no drive-by
    // edits into bank-reconciliation.service.ts.
    const RECON = readFileSync(
      new URL("../src/bank-reconciliation.service.ts", import.meta.url),
      "utf8",
    );
    expect((RECON.match(/actor: HumanPostingActor;/g) ?? []).length).toBe(3);
  });

  test("PostingOrchestrator still exposes the three consuming methods after the type extraction", () => {
    // Type-only extraction: the runtime surface is unchanged. The methods live
    // on the prototype (the constructor only stores its dependencies), so no
    // instance construction is needed to check existence.
    const proto = PostingOrchestrator.prototype;
    expect(typeof proto.postSettlement).toBe("function");
    expect(typeof proto.approveAndPostDraft).toBe("function");
    expect(typeof proto.postBankTransaction).toBe("function");
  });
});
