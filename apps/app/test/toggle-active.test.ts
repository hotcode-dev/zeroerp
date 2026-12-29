import { beforeEach, describe, expect, it, vi } from "vitest";

import { toggleActiveFlag } from "../src/lib/toggle-active.ts";

const { apiFetchMock, toastSuccessMock, toastErrorMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

vi.mock("#lib/api/client.ts", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

vi.mock("svelte-sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
  },
}));

const ACTIVE_ROW = { id: "r1", name: "Acme Co", is_active: true };
const ARCHIVED_ROW = { id: "r1", name: "Acme Co", is_active: false };

describe("toggleActiveFlag (shared archive/restore toggle)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiFetchMock.mockResolvedValue({});
  });

  it("restores an archived row: PATCH isActive=true, restored toast, reload, busy cleared", async () => {
    const busyCalls: string[] = [];
    const reload = vi.fn(async () => {});

    await toggleActiveFlag({
      url: "/api/v1/contacts/r1",
      row: ARCHIVED_ROW,
      setBusy: (id) => {
        busyCalls.push(id);
      },
      reload,
    });

    expect(apiFetchMock).toHaveBeenCalledWith("/api/v1/contacts/r1", {
      method: "PATCH",
      body: JSON.stringify({ isActive: true }),
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Restored Acme Co");
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(busyCalls).toEqual(["r1", ""]);
  });

  it("archives an active row: PATCH isActive=false, archived toast, reload", async () => {
    const reload = vi.fn(async () => {});

    await toggleActiveFlag({
      url: "/api/v1/items/r1",
      row: ACTIVE_ROW,
      setBusy: () => {},
      reload,
    });

    expect(apiFetchMock).toHaveBeenCalledWith("/api/v1/items/r1", {
      method: "PATCH",
      body: JSON.stringify({ isActive: false }),
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Archived Acme Co");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("toasts the Error message and skips reload when the PATCH fails; busy still cleared", async () => {
    apiFetchMock.mockRejectedValue(new Error("boom"));
    const busyCalls: string[] = [];
    const reload = vi.fn(async () => {});

    await toggleActiveFlag({
      url: "/api/v1/contacts/r1",
      row: ACTIVE_ROW,
      setBusy: (id) => {
        busyCalls.push(id);
      },
      reload,
    });

    expect(toastErrorMock).toHaveBeenCalledWith("boom");
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(busyCalls).toEqual(["r1", ""]);
  });

  it("falls back to the generic update-failed copy on a non-Error rejection", async () => {
    apiFetchMock.mockRejectedValue("boom");

    await toggleActiveFlag({
      url: "/api/v1/items/r1",
      row: ACTIVE_ROW,
      setBusy: () => {},
      reload: async () => {},
    });

    expect(toastErrorMock).toHaveBeenCalledWith("Failed to update record.");
  });

  it("toasts when the post-PATCH reload fails (reload runs inside the try, as in the original flows)", async () => {
    const reload = vi.fn(async () => {
      throw new Error("reload failed");
    });

    await toggleActiveFlag({
      url: "/api/v1/contacts/r1",
      row: ACTIVE_ROW,
      setBusy: () => {},
      reload,
    });

    expect(toastSuccessMock).toHaveBeenCalledWith("Archived Acme Co");
    expect(toastErrorMock).toHaveBeenCalledWith("reload failed");
  });

  it("marks the row busy synchronously before the request and clears it after settle", async () => {
    let settlePatch: (value: unknown) => void = () => {};
    apiFetchMock.mockReturnValue(
      new Promise((resolve) => {
        settlePatch = resolve;
      }),
    );
    const busyCalls: string[] = [];

    const pending = toggleActiveFlag({
      url: "/api/v1/items/r1",
      row: ACTIVE_ROW,
      setBusy: (id) => {
        busyCalls.push(id);
      },
      reload: async () => {},
    });

    expect(busyCalls).toEqual(["r1"]); // set before any await — button disables immediately
    settlePatch({});
    await pending;
    expect(busyCalls).toEqual(["r1", ""]);
  });
});
