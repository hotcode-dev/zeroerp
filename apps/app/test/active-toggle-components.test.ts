import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import ActiveStatusBadge from "../src/lib/components/ActiveStatusBadge.svelte";
import ActiveToggleButton from "../src/lib/components/ActiveToggleButton.svelte";

// Labels come from the default "en" dictionary (workspace.locale defaults to "en").
const ACTIVE_LABEL = "Active";
const ARCHIVED_LABEL = "Archived";
const ARCHIVE_LABEL = "Archive";
const RESTORE_LABEL = "Restore";

describe("ActiveStatusBadge (deduped is_active status cell)", () => {
  afterEach(cleanup);

  function badgeOf(isActive: boolean) {
    const { container } = render(ActiveStatusBadge, { props: { isActive } });
    const badge = container.querySelector('[data-slot="badge"]');
    expect(badge).toBeTruthy();
    return badge!;
  }

  it("renders the success variant with the Active label for an active row", () => {
    const badge = badgeOf(true);
    expect(badge.textContent?.trim()).toBe(ACTIVE_LABEL);
    expect(badge.className).toContain("bg-success-surface");
  });

  it("renders the secondary variant with the Archived label for an archived row", () => {
    const badge = badgeOf(false);
    expect(badge.textContent?.trim()).toBe(ARCHIVED_LABEL);
    expect(badge.className).toContain("bg-secondary");
    expect(badge.className).not.toContain("bg-success-surface");
  });
});

describe("ActiveToggleButton (deduped archive/restore row button)", () => {
  afterEach(cleanup);

  function buttonOf(
    isActive: boolean,
    opts: { busy?: boolean; onToggle?: () => void; attrs?: Record<string, string> } = {},
  ) {
    const { container } = render(ActiveToggleButton, {
      props: {
        isActive,
        busy: opts.busy ?? false,
        onToggle: opts.onToggle ?? (() => {}),
        ...opts.attrs,
      },
    });
    const button = container.querySelector("button");
    expect(button).toBeTruthy();
    return button!;
  }

  it("active row: Archive label + icon, enabled", () => {
    const button = buttonOf(true);
    expect(button.textContent?.trim()).toBe(ARCHIVE_LABEL);
    expect(button.querySelector("svg")).toBeTruthy();
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("archived row: Restore label + icon, enabled", () => {
    const button = buttonOf(false);
    expect(button.textContent?.trim()).toBe(RESTORE_LABEL);
    expect(button.querySelector("svg")).toBeTruthy();
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  it("swaps the glyph with the row state (archive vs restore icon)", () => {
    const { container: activeContainer } = render(ActiveToggleButton, {
      props: { isActive: true, busy: false, onToggle: () => {} },
    });
    const activeGlyph = activeContainer.querySelector("svg")?.innerHTML;
    cleanup();
    const { container: archivedContainer } = render(ActiveToggleButton, {
      props: { isActive: false, busy: false, onToggle: () => {} },
    });
    const archivedGlyph = archivedContainer.querySelector("svg")?.innerHTML;
    expect(activeGlyph).toBeTruthy();
    expect(archivedGlyph).toBeTruthy();
    expect(activeGlyph).not.toBe(archivedGlyph);
  });

  it("busy row renders disabled", () => {
    const button = buttonOf(true, { busy: true });
    expect(button.hasAttribute("disabled")).toBe(true);
  });

  it("click invokes onToggle exactly once", async () => {
    const onToggle = vi.fn();
    const button = buttonOf(true, { onToggle });
    await fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("passes extra attrs (data-testid, row id) through to the button element", () => {
    const button = buttonOf(true, {
      attrs: { "data-testid": "contacts-archive-btn", "data-contact-id": "c-1" },
    });
    expect(button.getAttribute("data-testid")).toBe("contacts-archive-btn");
    expect(button.getAttribute("data-contact-id")).toBe("c-1");
  });
});
