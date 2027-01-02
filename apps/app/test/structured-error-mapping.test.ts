import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { StructuredLedgerApiError } from "../src/lib/api/client.ts";
import { structuredApiErrorMessage } from "../src/lib/utils.ts";

// The "userMessage recoveryHint" rendering is a client-side contract with the
// API's StructuredLedgerError shape (@zeroerp/contracts). It is single-sourced
// in utils.ts as structuredApiErrorMessage; these tests pin both the behavior
// and the deduplication so no catch site can re-inline the mapping.
const STRUCTURED_ERROR = new StructuredLedgerApiError({
  code: "LEDGER_PERIOD_LOCKED",
  userMessage: "This fiscal period is locked.",
  technicalDetail: "Period 2026-12 is locked",
  recoveryHint: "Open a new period or post an adjustment.",
  fixTarget: "open_period_picker",
});

const INLINE_TEMPLATE = /\$\{err\.structured\.userMessage\} \$\{err\.structured\.recoveryHint\}/;

describe("structuredApiErrorMessage: behavior contract", () => {
  it("renders 'userMessage recoveryHint' for a StructuredLedgerApiError", () => {
    expect(structuredApiErrorMessage(STRUCTURED_ERROR, "fallback")).toBe(
      "This fiscal period is locked. Open a new period or post an adjustment.",
    );
  });

  it("renders Error.message for a generic Error", () => {
    expect(structuredApiErrorMessage(new Error("network down"), "fallback")).toBe("network down");
  });

  it("renders the fallback for a non-Error throw", () => {
    expect(structuredApiErrorMessage("boom", "fallback")).toBe("fallback");
  });
});

describe("structured-error mapping is single-sourced across apps/app", () => {
  // The 7 former inline sites + the component's 3 former local-helper call
  // sites; value = expected number of structuredApiErrorMessage( call sites.
  const DEDUPED_SOURCES: Record<string, number> = {
    "src/routes/+page.svelte": 1,
    "src/routes/reconciliation/+page.svelte": 2,
    "src/routes/ledger/+page.svelte": 1,
    "src/routes/settlements/+page.svelte": 2,
    "src/lib/state/new-document-flow.svelte.ts": 1,
    "src/lib/components/DocumentActionsDialogs.svelte": 3,
  };

  it("no deduped file re-inlines the userMessage+recoveryHint template", () => {
    for (const rel of Object.keys(DEDUPED_SOURCES)) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(INLINE_TEMPLATE.test(src), rel).toBe(false);
    }
  });

  it("every deduped file delegates the exact number of times", () => {
    for (const [rel, count] of Object.entries(DEDUPED_SOURCES)) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect((src.match(/structuredApiErrorMessage\(/g) ?? []).length, rel).toBe(count);
    }
  });

  it("the cockpit keeps its PERIOD_CONCURRENT_POSTING early-return branch", () => {
    const src = readFileSync(join(process.cwd(), "src/routes/+page.svelte"), "utf8");
    expect(src).toContain('err.structured.code === "PERIOD_CONCURRENT_POSTING"');
  });

  it("out-of-scope structured-error sites keep their different shapes", () => {
    // inbox/drafts assign the structured object (not a display string);
    // consolidation branches on a specific code. None may use the shared util.
    for (const rel of [
      "src/routes/inbox/+page.svelte",
      "src/routes/drafts/[id]/+page.svelte",
      "src/routes/consolidation/+page.svelte",
    ]) {
      const src = readFileSync(join(process.cwd(), rel), "utf8");
      expect(src, rel).not.toContain("structuredApiErrorMessage");
      expect(src, rel).toContain("err instanceof StructuredLedgerApiError");
    }
  });
});
