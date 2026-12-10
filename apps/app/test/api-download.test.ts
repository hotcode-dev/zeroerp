import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClientError, apiDownload, setActiveEntityId } from "../src/lib/api/client.ts";

describe("apiDownload", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setActiveEntityId("");
  });

  it("attaches X-ZeroERP-Entity-Id and triggers a blob download", async () => {
    const entityId = "01950000-0000-7000-8000-000000000020";
    setActiveEntityId(entityId);

    const fetchMock = vi.fn().mockResolvedValue(
      new Response("col1,col2\n1,2\n", {
        status: 200,
        headers: {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": 'attachment; filename="pp30-2026-12.csv"',
        },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-csv");
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);

    const filename = await apiDownload(
      "/api/v1/reports/statutory/pp30?taxMonth=2026-12&format=csv",
      "fallback.csv",
    );

    expect(filename).toBe("pp30-2026-12.csv");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get("X-ZeroERP-Entity-Id")).toBe(entityId);
    expect(headers.get("X-ZeroERP-CSRF")).toBe("1");
    expect(headers.get("X-ZeroERP-Client-Version")).toMatch(/^web:/);
    expect(init.credentials).toBe("include");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toThrow();
  });

  it("throws ApiClientError with backend message when download fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            code: "ENTITY_HEADER_REQUIRED",
            message: "Header X-ZeroERP-Entity-Id (UUID) is required.",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      ),
    );

    await expect(
      apiDownload("/api/v1/reports/statutory/pp30?format=xlsx", "pp30.xlsx"),
    ).rejects.toThrow(ApiClientError);
  });
});
