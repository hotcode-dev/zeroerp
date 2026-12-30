import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { newUuidV7 } from "@zeroerp/contracts";
import type { EmailDeliveryPort, EmailMessage } from "@zeroerp/contracts/server";
import { createZeroErpDb, LocalFsBlobStore, runMigrations, sql } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { createApiApp } from "../src/app.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

// Regression pin for the sendDeliveryEmail helper shared by
// POST /users/invites and POST /users/:id/reset-password: provider gate,
// status/error bookkeeping, and the conditional deliveryError response key.
type StubMode = "sent" | "throw" | "failed-result";

describe("users routes: email delivery status bookkeeping", () => {
  let runtime: ZeroErpRuntime;
  let migratorDb: ReturnType<typeof createZeroErpDb>;
  let app: ReturnType<typeof createApiApp>["app"];
  let appNone: ReturnType<typeof createApiApp>["app"];

  const orgId = newUuidV7();
  const userId = newUuidV7();
  const ownerEmail = `dl-owner-${userId.slice(-8)}@test.local`;
  const invitedEmail = `dl-invitee-${userId.slice(-8)}@test.local`;
  const password = "DeliveryOwnerPassword#2026";

  const stubState = { mode: "sent" as StubMode, sent: [] as EmailMessage[] };
  const stubEmail: EmailDeliveryPort = {
    provider: "resend",
    async send(msg) {
      stubState.sent.push(msg);
      if (stubState.mode === "throw") throw new Error("smtp connection refused");
      if (stubState.mode === "failed-result") return { status: "failed", error: "SMTP_421" };
      return { status: "sent", messageId: "msg-delivery-001" };
    },
  };
  const noneEmail: EmailDeliveryPort = {
    provider: "none",
    async send() {
      throw new Error("send() must not be called when provider is none");
    },
  };

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
    });
    app = createApiApp({ runtime, emailDelivery: stubEmail }).app;
    appNone = createApiApp({ runtime, emailDelivery: noneEmail }).app;

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`dl-org-${orgId.slice(-12)}`}, 'Email Delivery Org')`.execute(
      migratorDb.db,
    );
    const roleId = newUuidV7();
    await sql`
      INSERT INTO sys.roles (id, org_id, slug, name, is_system, is_locked)
      VALUES (${roleId}, ${orgId}, 'owner', 'Owner', true, true)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.role_permissions (org_id, role_id, permission)
      VALUES (${orgId}, ${roleId}, '*')
    `.execute(migratorDb.db);
    const passwordHash = await Bun.password.hash(password, { algorithm: "argon2id" });
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES (${userId}, ${ownerEmail}, ${ownerEmail}, ${passwordHash}, 'Delivery Owner')
    `.execute(migratorDb.db);
    const membershipId = newUuidV7();
    await sql`
      INSERT INTO sys.org_memberships (id, org_id, user_id, is_active)
      VALUES (${membershipId}, ${orgId}, ${userId}, true)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id)
      VALUES (${newUuidV7()}, ${orgId}, ${membershipId}, ${roleId}, NULL)
    `.execute(migratorDb.db);
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  async function loginCookie(appInstance: ReturnType<typeof createApiApp>["app"]): Promise<string> {
    const res = await appInstance.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ownerEmail, password, surface: "web_cookie" }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  }

  test("provider=none: deliveryStatus skipped, no deliveryError key, send() never called", async () => {
    const cookie = await loginCookie(appNone);
    const headers = {
      "Content-Type": "application/json",
      Cookie: cookie,
      "X-ZeroERP-CSRF": "1",
    };

    const inviteRes = await appNone.request("/api/v1/users/invites", {
      method: "POST",
      headers,
      body: JSON.stringify({ email: invitedEmail }),
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as Record<string, unknown>;
    expect(inviteBody.deliveryStatus).toBe("skipped");
    expect("deliveryError" in inviteBody).toBe(false);

    const resetRes = await appNone.request(`/api/v1/users/${userId}/reset-password`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(resetRes.status).toBe(201);
    const resetBody = (await resetRes.json()) as Record<string, unknown>;
    expect(resetBody.deliveryStatus).toBe("skipped");
    expect("deliveryError" in resetBody).toBe(false);
  });

  test("provider=resend, successful send: sent, no deliveryError, email captured per route", async () => {
    stubState.mode = "sent";
    stubState.sent.length = 0;
    const cookie = await loginCookie(app);
    const headers = {
      "Content-Type": "application/json",
      Cookie: cookie,
      "X-ZeroERP-CSRF": "1",
    };

    const inviteRes = await app.request("/api/v1/users/invites", {
      method: "POST",
      headers,
      body: JSON.stringify({ email: invitedEmail, displayName: "Delivery Invitee" }),
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as {
      invite: { email: string };
      inviteUrl: string;
      token: string;
      deliveryStatus: string;
    };
    expect(inviteBody.deliveryStatus).toBe("sent");
    expect("deliveryError" in inviteBody).toBe(false);
    expect(inviteBody.inviteUrl).toContain("/invite/");
    expect(inviteBody.token).toBeTruthy();

    const sentInvite = stubState.sent.at(-1)!;
    expect(sentInvite.to).toBe(invitedEmail);
    expect(sentInvite.subject).toContain("You're invited to join Email Delivery Org on ZeroERP");
    expect(sentInvite.text).toContain(inviteBody.inviteUrl);

    const resetRes = await app.request(`/api/v1/users/${userId}/reset-password`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(resetRes.status).toBe(201);
    const resetBody = (await resetRes.json()) as {
      invite: { email: string };
      resetUrl: string;
      deliveryStatus: string;
    };
    expect(resetBody.deliveryStatus).toBe("sent");
    expect("deliveryError" in resetBody).toBe(false);
    expect(resetBody.invite.email).toBe(ownerEmail);

    const sentReset = stubState.sent.at(-1)!;
    expect(sentReset.to).toBe(ownerEmail);
    expect(sentReset.subject).toContain("Reset your ZeroERP password (Email Delivery Org)");
    expect(sentReset.text).toContain(resetBody.resetUrl);
  });

  test("provider throws: deliveryStatus failed with EMAIL_PROVIDER_ERROR on both routes", async () => {
    stubState.mode = "throw";
    const cookie = await loginCookie(app);
    const headers = {
      "Content-Type": "application/json",
      Cookie: cookie,
      "X-ZeroERP-CSRF": "1",
    };

    const inviteRes = await app.request("/api/v1/users/invites", {
      method: "POST",
      headers,
      body: JSON.stringify({ email: invitedEmail }),
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as Record<string, unknown>;
    expect(inviteBody.deliveryStatus).toBe("failed");
    expect(inviteBody.deliveryError).toBe("EMAIL_PROVIDER_ERROR");

    const resetRes = await app.request(`/api/v1/users/${userId}/reset-password`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(resetRes.status).toBe(201);
    const resetBody = (await resetRes.json()) as Record<string, unknown>;
    expect(resetBody.deliveryStatus).toBe("failed");
    expect(resetBody.deliveryError).toBe("EMAIL_PROVIDER_ERROR");
  });

  test("provider returns failed result: deliveryStatus failed, provider error passed through", async () => {
    stubState.mode = "failed-result";
    const cookie = await loginCookie(app);
    const headers = {
      "Content-Type": "application/json",
      Cookie: cookie,
      "X-ZeroERP-CSRF": "1",
    };

    const inviteRes = await app.request("/api/v1/users/invites", {
      method: "POST",
      headers,
      body: JSON.stringify({ email: invitedEmail }),
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = (await inviteRes.json()) as Record<string, unknown>;
    expect(inviteBody.deliveryStatus).toBe("failed");
    expect(inviteBody.deliveryError).toBe("SMTP_421");

    const resetRes = await app.request(`/api/v1/users/${userId}/reset-password`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(resetRes.status).toBe(201);
    const resetBody = (await resetRes.json()) as Record<string, unknown>;
    expect(resetBody.deliveryStatus).toBe("failed");
    expect(resetBody.deliveryError).toBe("SMTP_421");
  });
});
