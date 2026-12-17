import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import SettingsPage from "../src/routes/settings/+page.svelte";

describe("Settings workspace & Legal Entity Settings", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps active pack metadata and lets admins toggle optional modules", async () => {
    const entityId = "01950000-0000-7000-8000-000000000001";
    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/v1/modules" || url.startsWith("/api/v1/modules?")) {
        return Promise.resolve(
          Response.json({
            items: [
              {
                moduleId: "ext.crm",
                description: "Manage customer pipelines and sales leads.",
                version: "1.0.0",
                kind: "feature",
                enabled: false,
                builtin: false,
                requires: {},
              },
            ],
          }),
        );
      }
      if (url === "/api/v1/modules/ext.crm" && init?.method === "PATCH") {
        return Promise.resolve(Response.json({ changedModules: ["ext.crm"] }));
      }
      if (url === "/api/v1/entities" && (!init?.method || init.method === "GET")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                {
                  id: entityId,
                  legal_name: "ZeroERP Demo Co., Ltd.",
                  legal_name_local: "บริษัท ซีโร่อีอาร์พี เดโม จำกัด",
                  legal_type: "thai_co_ltd",
                  timezone: "Asia/Bangkok",
                  functional_currency: "THB",
                  functional_currency_scale: 2,
                  active_pack_id: "pack.th",
                  activePackVersion: "0.1.0",
                  tax_id: "0105560000018",
                  branch_code: "00000",
                  address_jsonb: {},
                  is_active: true,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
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

    expect(await screen.findByText("v0.1.0")).toBeTruthy();
    await fireEvent.click(screen.getByRole("tab", { name: "Modules" }));
    expect(await screen.findByText("Manage customer pipelines and sales leads.")).toBeTruthy();
    await fireEvent.click(await screen.findByRole("switch", { name: "Toggle ext.crm" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/modules/ext.crm",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({
            enabled: true,
            enableWithDependencies: true,
            cascadeDisable: false,
          }),
        }),
      ),
    );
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

  it("displays MCP tab title, client setup instructions, and live MCP tools catalog", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url === "/runtime-config.json") {
        return Promise.resolve(
          Response.json({
            apiBaseUrl: "/api/v1",
            publicOrigin: "https://erp.example.com",
            minWebVersion: "0.1.0",
            aiMode: "mock",
          }),
        );
      }
      if (url === "/api/v1/mcp/tools") {
        return Promise.resolve(
          Response.json({
            items: [
              {
                name: "get_trial_balance",
                description: "Read-only Trial Balance for the session-bound entity and date range.",
                readOnly: true,
                source: "core",
                category: "read",
              },
              {
                name: "stage_invoice_draft",
                description:
                  "Stages a pending sales invoice draft in sys.drafts for human approval.",
                readOnly: false,
                source: "core",
                category: "draft",
              },
              {
                name: "list_budgets",
                description: "Read-only list of monthly budgets.",
                readOnly: true,
                source: "ext.budgets",
                category: "module",
              },
            ],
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

    const mcpTab = await screen.findByRole("tab", { name: "MCP" });
    await fireEvent.click(mcpTab);

    expect(await screen.findByText("Connect AI Clients")).toBeTruthy();
    expect(
      await screen.findByText(
        'npx add-mcp https://erp.example.com/mcp --name zeroerp --header "Authorization: Bearer <YOUR_API_KEY>"',
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'claude mcp add --transport http --header "Authorization: Bearer <YOUR_API_KEY>" zeroerp https://erp.example.com/mcp',
      ),
    ).toBeTruthy();

    await fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
    expect(
      await screen.findByText(/codex mcp add zeroerp --url https:\/\/erp\.example\.com\/mcp/),
    ).toBeTruthy();

    await fireEvent.click(screen.getByRole("tab", { name: "Antigravity" }));
    expect(
      await screen.findByText(
        'agy mcp add --type http -H "Authorization: Bearer <YOUR_API_KEY>" zeroerp https://erp.example.com/mcp',
      ),
    ).toBeTruthy();

    expect(await screen.findByText("Available MCP Tools")).toBeTruthy();
    expect(await screen.findByText("get_trial_balance")).toBeTruthy();
    expect(screen.getByText("stage_invoice_draft")).toBeTruthy();
    expect(screen.getByText("list_budgets")).toBeTruthy();

    const searchInput = screen.getByPlaceholderText(
      "Filter tools by name, module, or description…",
    );
    await fireEvent.input(searchInput, { target: { value: "ext.budgets" } });
    expect(screen.getByText("list_budgets")).toBeTruthy();
    expect(screen.queryByText("get_trial_balance")).toBeNull();
  });
});
