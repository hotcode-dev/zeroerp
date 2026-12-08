import { render, screen } from "@testing-library/svelte";
import type { DraftConflictDiff, DraftEnvelope, StructuredLedgerError } from "@zeroerp/contracts";
import { describe, expect, it, vi } from "vitest";
import BulkApprovalTable from "../src/lib/components/BulkApprovalTable.svelte";
import DraftCard from "../src/lib/components/DraftCard.svelte";
import StructuredErrorRecovery from "../src/lib/components/StructuredErrorRecovery.svelte";

function makeDraft(overrides: Partial<DraftEnvelope> = {}): DraftEnvelope {
  return {
    id: "01950000-0000-7000-8000-000000000001",
    orgId: "01950000-0000-7000-8000-000000000010",
    entityId: "01950000-0000-7000-8000-000000000020",
    moduleId: "core.expenses",
    kind: "core.expense",
    schemaVersion: 1,
    version: 1,
    status: "pending",
    riskTier: "routine",
    warnings: [],
    payload: {
      vendorName: "Acme Cloud",
      accountId: "5210-acct",
      amount: "1250.00",
      currency: "THB",
      docDate: "2026-12-15",
    },
    contentSha256: "a".repeat(64),
    sourceActor: "human",
    sourceChannel: "telegram",
    expiresAt: "2027-03-15T00:00:00Z",
    createdAt: "2026-12-15T00:00:00Z",
    updatedAt: "2026-12-15T00:00:00Z",
    ...overrides,
  };
}

describe("apps/app Svelte 5 inbox components", () => {
  it("renders Founder vs CPA view fields on DraftCard", () => {
    const draft = makeDraft();
    const { rerender } = render(DraftCard, { props: { draft, viewMode: "founder" } });
    expect(screen.getByText("Acme Cloud")).toBeTruthy();
    expect(screen.queryByText(/Account: 5210-acct/)).toBeNull();

    void rerender({ draft, viewMode: "cpa" });
    expect(screen.getByText(/Account: 5210-acct/)).toBeTruthy();
  });

  it("strictly excludes needs_attention drafts from BulkApprovalTable", () => {
    const routine = makeDraft({ id: "01950000-0000-7000-8000-000000000001" });
    const risky = makeDraft({
      id: "01950000-0000-7000-8000-000000000002",
      riskTier: "needs_attention",
      warnings: [{ code: "UNVERIFIED_QR_FALLBACK", message: "Verify visible amount" }],
    });

    render(BulkApprovalTable, {
      props: {
        drafts: [routine, risky],
        excludedCount: 1,
        onBulkApprove: vi.fn(),
      },
    });

    expect(screen.getByTestId(`bulk-row-${routine.id}`)).toBeTruthy();
    expect(screen.queryByTestId(`bulk-row-${risky.id}`)).toBeNull();
    expect(screen.getByTestId("bulk-excluded-notice").textContent).toContain("1 needs_attention");
  });

  it("renders 409 DraftConflictDiff and 422 StructuredLedgerError recovery CTAs", () => {
    const ledgerError: StructuredLedgerError = {
      code: "LEDGER_PERIOD_LOCKED",
      userMessage: "This fiscal period is locked.",
      technicalDetail: "Period 2026-11 is locked",
      recoveryHint: "Open a new period or post an adjustment.",
      fixTarget: "open_period_picker",
    };
    const conflict: DraftConflictDiff = {
      code: "DRAFT_VERSION_CONFLICT",
      draftId: "01950000-0000-7000-8000-000000000001",
      expectedVersion: 1,
      actualVersion: 2,
      actualContentSha256: "b".repeat(64),
      diffs: [{ field: "amount", expected: "100.00", actual: "120.00" }],
    };

    render(StructuredErrorRecovery, {
      props: {
        ledgerError,
        conflict,
        onAction: vi.fn(),
        onReloadDraft: vi.fn(),
      },
    });

    expect(screen.getByTestId("structured-ledger-error").textContent).toContain(
      "LEDGER_PERIOD_LOCKED",
    );
    expect(screen.getByTestId("fix-target-open_period_picker")).toBeTruthy();
    expect(screen.getByTestId("draft-conflict-diff").textContent).toContain(
      "expected v1, actual v2",
    );
  });
});
