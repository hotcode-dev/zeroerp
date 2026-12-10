import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "../src/routes/settings/+page.svelte";

describe("Settings module manager", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reverts switch state and avoids duplicate error prefix when module disable is blocked", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/modules" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  moduleId: "pack.th",
                  version: "0.1.0",
                  kind: "localization",
                  builtin: false,
                  enabled: true,
                  requires: {},
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }

      if (url === "/api/v1/modules/pack.th" && init?.method === "PATCH") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              code: "MODULE_IN_USE_BY_ENTITY",
              message:
                "MODULE_IN_USE_BY_ENTITY: Cannot disable localization module in use by active entities",
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }

      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(SettingsPage);

    const toggle = await screen.findByRole("switch", { name: "Toggle pack.th" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    await fireEvent.click(toggle);

    const alertText = await screen.findByText(
      "MODULE_IN_USE_BY_ENTITY: Cannot disable localization module in use by active entities",
    );
    expect(alertText).toBeTruthy();

    await waitFor(() => {
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });

    const patchCall = fetchMock.mock.calls.find(
      ([url, init]) => url === "/api/v1/modules/pack.th" && init?.method === "PATCH",
    );
    expect(patchCall).toBeTruthy();
    expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
      enabled: false,
      enableWithDependencies: false,
      cascadeDisable: true,
    });
  });
});
