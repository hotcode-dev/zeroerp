import { afterEach, describe, expect, it, vi } from "vitest";
import { apiDownload, apiFetch, ClientUpgradeRequiredError } from "../src/lib/api/client.ts";

// The 426 client-upgrade error construction used to be duplicated verbatim in
// apiFetch and apiDownload (same default message, same minVersion string
// parsing, same upgradeTarget parsing). Both call sites now share the
// `clientUpgradeError` factory in lib/api/client.ts; these tests pin the
// contract at BOTH sites so a future edit at one site cannot drift.

const DEFAULT_MESSAGE = "Client upgrade required. Reload page.";

function stubJsonResponse(body: unknown, status = 426) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
}

async function captureUpgradeError(promise: Promise<unknown>): Promise<ClientUpgradeRequiredError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(ClientUpgradeRequiredError);
    return err as ClientUpgradeRequiredError;
  }
  expect.unreachable("Expected a ClientUpgradeRequiredError to be thrown");
}

describe("426 client-upgrade error — single construction site (apiFetch)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("maps a full 426 payload: message, minVersion, upgradeTarget=native", async () => {
    stubJsonResponse({
      code: "CLIENT_UPGRADE_REQUIRED",
      message: "Update from App Store",
      minVersion: "0.3.0",
      upgradeTarget: "native",
    });

    const err = await captureUpgradeError(apiFetch("/api/v1/auth/me"));
    expect(err.message).toBe("Update from App Store");
    expect(err.minVersion).toBe("0.3.0");
    expect(err.upgradeTarget).toBe("native");
    expect(err.status).toBe(426);
    expect(err.code).toBe("CLIENT_UPGRADE_REQUIRED");
  });

  it("falls back to the default message and web target on an empty 426 body", async () => {
    stubJsonResponse({});

    const err = await captureUpgradeError(apiFetch("/api/v1/auth/me"));
    expect(err.message).toBe(DEFAULT_MESSAGE);
    expect(err.minVersion).toBeUndefined();
    expect(err.upgradeTarget).toBe("web");
  });

  it("ignores a non-string minVersion and a non-native upgradeTarget", async () => {
    stubJsonResponse({ message: "Older client", minVersion: 3, upgradeTarget: "car" });

    const err = await captureUpgradeError(apiFetch("/api/v1/auth/me"));
    expect(err.message).toBe("Older client");
    expect(err.minVersion).toBeUndefined();
    expect(err.upgradeTarget).toBe("web");
  });
});

describe("426 client-upgrade error — single construction site (apiDownload)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("maps the same 426 payload as apiFetch (shared factory, no drift)", async () => {
    stubJsonResponse({
      code: "CLIENT_UPGRADE_REQUIRED",
      message: "Update from App Store",
      minVersion: "0.3.0",
      upgradeTarget: "native",
    });

    const err = await captureUpgradeError(
      apiDownload("/api/v1/reports/statutory/pp30?format=xlsx", "pp30.xlsx"),
    );
    expect(err.message).toBe("Update from App Store");
    expect(err.minVersion).toBe("0.3.0");
    expect(err.upgradeTarget).toBe("native");
    expect(err.status).toBe(426);
    expect(err.code).toBe("CLIENT_UPGRADE_REQUIRED");
  });

  it("falls back to the default message and web target on an empty 426 body", async () => {
    stubJsonResponse({});

    const err = await captureUpgradeError(
      apiDownload("/api/v1/reports/statutory/pp30?format=xlsx", "pp30.xlsx"),
    );
    expect(err.message).toBe(DEFAULT_MESSAGE);
    expect(err.minVersion).toBeUndefined();
    expect(err.upgradeTarget).toBe("web");
  });
});
