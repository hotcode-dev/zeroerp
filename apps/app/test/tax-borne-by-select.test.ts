import { cleanup, fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import TaxBorneBySelectHost from "./stubs/tax-borne-by-select-host.svelte";

vi.mock("#lib/api/client.ts", () => ({
  apiFetch: vi.fn(() => Promise.resolve({ items: [] })),
  signOutClient: vi.fn(),
  getActiveEntityId: vi.fn(() => ""),
  setActiveEntityId: vi.fn(),
}));
vi.mock("#lib/platform/bridge.ts", () => ({ isNativePlatform: () => false }));

// Labels come from the default "en" dictionary (workspace.locale defaults to "en").
const LABEL = "WHT Borne By";
const PAYEE = "Withheld from Payee";
const PAYER_ONE_TIME = "Payer Absorbed (One-Time Gross-Up)";

describe("TaxBorneBySelect (deduped WHT tax-borne-by control)", () => {
  afterEach(cleanup);

  it("renders the field label and trigger under the given DOM id", () => {
    render(TaxBorneBySelectHost);
    expect(screen.getByText(LABEL)).toBeTruthy();
    const trigger = document.getElementById("doc-tax-borne");
    expect(trigger).toBeTruthy();
    expect(trigger?.getAttribute("data-slot")).toBe("select-trigger");
  });

  it("shows the payee label by default and reflects the initial bound value", () => {
    render(TaxBorneBySelectHost);
    const trigger = document.getElementById("doc-tax-borne");
    expect(trigger?.textContent).toContain(PAYEE);
    expect(screen.getByTestId("bound-value").textContent).toBe("payee");
  });

  it("writes the selected option back through bind:value", async () => {
    render(TaxBorneBySelectHost);
    await fireEvent.click(document.getElementById("doc-tax-borne")!);
    // bits-ui selects on pointerdown+pointerup, not click.
    const option = screen.getByText(PAYER_ONE_TIME);
    await fireEvent.pointerDown(option);
    await fireEvent.pointerUp(option);
    expect(screen.getByTestId("bound-value").textContent).toBe("payer_one_time");
    expect(document.getElementById("doc-tax-borne")?.textContent).toContain(PAYER_ONE_TIME);
  });
});
