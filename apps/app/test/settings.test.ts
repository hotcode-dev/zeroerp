import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "../src/routes/settings/+page.svelte";

describe("Settings module manager", () => {
  afterEach(() => {
    cleanup();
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

  it("loads Legal Entity Settings and saves updates via PATCH /api/v1/entities/:id", async () => {
    const entityId = "01950000-0000-7000-8000-000000000001";
    const entityRow = {
      id: entityId,
      legal_name: "ZeroERP Demo Co., Ltd.",
      legal_name_local: "บริษัท ซีโร่อีอาร์พี เดโม จำกัด",
      legal_type: "thai_co_ltd",
      timezone: "Asia/Bangkok",
      functional_currency: "THB",
      functional_currency_scale: 2,
      active_pack_id: "pack.th",
      tax_id: "0105560000018",
      branch_code: "00000",
      address_jsonb: {
        line1: "99 Rama IX Rd",
        province: "Bangkok",
        postalCode: "10310",
        country: "Thailand",
      },
      is_active: true,
    };

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/entities" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(
          new Response(JSON.stringify({ items: [entityRow] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url === `/api/v1/entities/${entityId}` && init?.method === "PATCH") {
        return Promise.resolve(
          new Response(JSON.stringify({ id: entityId, ok: true, entity: entityRow }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(SettingsPage);

    const entitiesTab = await screen.findByRole("tab", { name: "Entities" });
    await fireEvent.click(entitiesTab);

    const nameInput = (await screen.findByLabelText("Legal Name (EN)")) as HTMLInputElement;
    expect(nameInput.value).toBe("ZeroERP Demo Co., Ltd.");

    const addrLine1 = screen.getByLabelText("Address Line 1") as HTMLInputElement;
    expect(addrLine1.value).toBe("99 Rama IX Rd");

    await fireEvent.input(nameInput, { target: { value: "ZeroERP Holdings Co., Ltd." } });
    await fireEvent.input(addrLine1, { target: { value: "100 Sukhumvit Rd" } });
    await fireEvent.input(screen.getByLabelText("Phone"), { target: { value: "+66-2-000-0000" } });

    await fireEvent.click(screen.getByRole("button", { name: "Save Entity Settings" }));

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([url, init]) => url === `/api/v1/entities/${entityId}` && init?.method === "PATCH",
      );
      expect(patchCall).toBeTruthy();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        legalName: "ZeroERP Holdings Co., Ltd.",
        legalNameLocal: "บริษัท ซีโร่อีอาร์พี เดโม จำกัด",
        legalType: "thai_co_ltd",
        timezone: "Asia/Bangkok",
        taxId: "0105560000018",
        branchCode: "00000",
        addressJsonb: {
          line1: "100 Sukhumvit Rd",
          province: "Bangkok",
          postalCode: "10310",
          country: "Thailand",
          phone: "+66-2-000-0000",
        },
      });
    });
  });
});
