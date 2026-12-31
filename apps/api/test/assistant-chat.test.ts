import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AssistantChatMessage, AssistantChatOutput, ChatProvider } from "@zeroerp/ai";
import { newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { Hono } from "hono";
import { createApiApp } from "../src/app.ts";
import type { ApiEnv } from "../src/middleware/auth.ts";
import { createAssistantRoutes } from "../src/routes/assistant.ts";
import type { AuthenticatedPrincipal } from "../src/services/auth.service.ts";

const migratorUrl =
  process.env.DATABASE_MIGRATOR_URL ?? "postgres://zeroerp_migrator:***@localhost:5439/zeroerp";
const appUrl = process.env.DATABASE_URL ?? "postgres://zeroerp_app:***@localhost:5439/zeroerp";
const mcpUrl =
  process.env.DATABASE_MCP_URL ?? "postgres://zeroerp_mcp_ro_draft:***@localhost:5439/zeroerp";

const PUBLIC_ORIGIN = "http://localhost:3000";
const PASSWORD = "assistant-e2e-password-123";

// Module-scope DB handles shared by both describes (the loop contract tests
// reuse the migrator handle for their org/entity fixture rows).
let zdb: ZeroErpDb;
let migratorDb: ZeroErpDb;

describe("Built-In AI Assistant Increment 1 — POST /api/v1/assistant/chat (read-only, RBAC-scoped, quota-metered)", () => {
  let api: ReturnType<typeof createApiApp>["app"];
  const blobDir = join(tmpdir(), `zeroerp-assistant-e2e-${Date.now()}`);

  const orgId = newUuidV7();
  const suffix = orgId.slice(-12);
  const entityId = newUuidV7();
  const ownerId = newUuidV7();
  const memberId = newUuidV7();
  const restrictedId = newUuidV7();
  const ownerEmail = `owner-${suffix}@zeroerp.test`;
  const memberEmail = `member-${suffix}@zeroerp.test`;
  const restrictedEmail = `restricted-${suffix}@zeroerp.test`;

  // AC2 grounding fixtures: one open invoice (AR) + one open bill (AP) with
  // known base amounts, posted 45 days ago so aging picks them up.
  const arTotal = "1234.56";
  const apTotal = "999.99";
  let coaAccountId = "";
  let arDocId = "";
  let apDocId = "";

  let ownerCookie = "";
  let memberCookie = "";
  let restrictedCookie = "";

  const entityHeaders = (cookie: string): Record<string, string> => ({
    cookie,
    origin: PUBLIC_ORIGIN,
    "x-zeroerp-csrf": "1",
    "x-zeroerp-entity-id": entityId,
    "content-type": "application/json",
  });

  async function login(email: string): Promise<string> {
    const res = await api.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: PASSWORD, surface: "web_cookie" }),
    });
    expect(res.status).toBe(200);
    return (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  }

  async function assistantCount(): Promise<number> {
    const res = await sql<{ cnt: string }>`
      SELECT COUNT(*)::text AS cnt FROM sys.org_usage_ledger
      WHERE org_id = ${orgId} AND metric = 'assistant_chat'
    `.execute(migratorDb.db);
    return Number.parseInt(res.rows[0]?.cnt ?? "0", 10);
  }

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });

    const passwordHash = await Bun.password.hash(PASSWORD, { algorithm: "argon2id" });
    await sql`
      INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`assistant-${suffix}`}, 'Assistant E2E Org')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES
        (${ownerId}, ${ownerEmail}, ${ownerEmail}, ${passwordHash}, 'Owner'),
        (${memberId}, ${memberEmail}, ${memberEmail}, ${passwordHash}, 'Member'),
        (${restrictedId}, ${restrictedEmail}, ${restrictedEmail}, ${passwordHash}, 'Restricted')
    `.execute(migratorDb.db);
    await seedOrgMemberWithRole(migratorDb.db, orgId, ownerId, "owner");
    await seedOrgMemberWithRole(migratorDb.db, orgId, memberId, "member");

    // B1/AC5 fixture: custom role WITHOUT dashboard:read (preset roles all carry
    // it, so the negative case needs a deliberate role lacking it).
    const restrictedRoleId = newUuidV7();
    await sql`
      INSERT INTO sys.roles (id, org_id, slug, name, description, is_system, is_locked)
      VALUES (${restrictedRoleId}, ${orgId}, 'assistant_no_dashboard', 'No Dashboard', 'Contacts only', false, false)
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.role_permissions (org_id, role_id, permission)
      VALUES (${orgId}, ${restrictedRoleId}, 'contacts:read')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.org_memberships (id, org_id, user_id, is_active)
      VALUES (${newUuidV7()}, ${orgId}, ${restrictedId}, true)
    `.execute(migratorDb.db);
    const restrictedMem = await sql<{ id: string }>`
      SELECT id FROM sys.org_memberships WHERE org_id = ${orgId} AND user_id = ${restrictedId}
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id)
      VALUES (${newUuidV7()}, ${orgId}, ${restrictedMem.rows[0]!.id}, ${restrictedRoleId}, NULL)
    `.execute(migratorDb.db);

    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Assistant Pre-Inc', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
    });

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const seeded = await runtime.accounts.seedCoa(tx, {
        orgId,
        entityId,
        plan: thaiLocalizationPack.coaTemplate(),
        isVatRegistered: false,
      });
      coaAccountId = seeded["5210"]!;
      await runtime.periods.createPeriod(tx, {
        orgId,
        entityId,
        name: "2026-12",
        startDate: "2026-12-01",
        endDate: "2026-12-31",
      });
      await runtime.taxRegistrations.addRegistration(tx, {
        orgId,
        entityId,
        taxRegime: "non_vat",
        effectiveFrom: "2026-01-01",
      });
    });

    // AC2 fixtures via direct SQL (migrator role): customer contact + vendor
    // contact, minimal human-posted journal entries, posted invoice & bill.
    // Dates sit INSIDE the seeded 2026-12 fiscal period — DB triggers reject
    // documents/entries outside a known period.
    const contactId = newUuidV7();
    const vendorId = newUuidV7();
    await sql`
      INSERT INTO ops.contacts (id, org_id, entity_id, contact_type, legal_type, name)
      VALUES
        (${contactId}, ${orgId}, ${entityId}, 'customer', 'corporate', 'Assistant AR Customer'),
        (${vendorId}, ${orgId}, ${entityId}, 'vendor', 'corporate', 'Assistant AP Vendor')
    `.execute(migratorDb.db);

    const arJeId = newUuidV7();
    const apJeId = newUuidV7();
    arDocId = newUuidV7();
    apDocId = newUuidV7();
    // One transaction: the balance trigger on journal_entries is
    // DEFERRABLE INITIALLY DEFERRED (checked at commit), so entries, their
    // balanced lines, and the documents referencing them must commit together.
    await runInOrgTx(migratorDb.db, orgId, async (tx) => {
      await sql`
        INSERT INTO ledger.journal_entries (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
        VALUES
          (${arJeId}, ${orgId}, ${entityId}, '2026-12-01', 'standard', 'assistant-e2e', 'fixture', ${newUuidV7()}, 'human', ${ownerId}, 'assistant-e2e-ar'),
          (${apJeId}, ${orgId}, ${entityId}, '2026-12-01', 'standard', 'assistant-e2e', 'fixture', ${newUuidV7()}, 'human', ${ownerId}, 'assistant-e2e-ap')
      `.execute(tx);

      // Balanced two-line entries: the trigger rejects entries with <2 lines
      // or base_debit <> base_credit.
      await sql`
        INSERT INTO ledger.journal_lines (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate_date, base_debit, base_credit)
        VALUES
          (${newUuidV7()}, ${orgId}, ${entityId}, ${arJeId}, ${coaAccountId}, 'THB', ${arTotal}, 0, '2026-12-01', ${arTotal}, 0),
          (${newUuidV7()}, ${orgId}, ${entityId}, ${arJeId}, ${coaAccountId}, 'THB', 0, ${arTotal}, '2026-12-01', 0, ${arTotal}),
          (${newUuidV7()}, ${orgId}, ${entityId}, ${apJeId}, ${coaAccountId}, 'THB', ${apTotal}, 0, '2026-12-01', ${apTotal}, 0),
          (${newUuidV7()}, ${orgId}, ${entityId}, ${apJeId}, ${coaAccountId}, 'THB', 0, ${apTotal}, '2026-12-01', 0, ${apTotal})
      `.execute(tx);

      await sql`
        INSERT INTO ops.commercial_documents (id, org_id, entity_id, doc_type, doc_number, status, contact_id, issue_date, due_date, tax_date, currency, fx_rate_date, subtotal_tx, grand_total_tx, open_balance_tx, grand_total_base, open_balance_base, pack_id, pack_version, tax_regime, journal_entry_id, issuer_snapshot_jsonb)
        VALUES
          (${arDocId}, ${orgId}, ${entityId}, 'invoice', ${`AR-${suffix}`}, 'posted', ${contactId}, '2026-12-01', NULL, '2026-12-01', 'THB', '2026-12-01', ${arTotal}, ${arTotal}, ${arTotal}, ${arTotal}, ${arTotal}, 'pack.th', '1.0.0', 'non_vat', ${arJeId}, '{}'),
          (${apDocId}, ${orgId}, ${entityId}, 'bill', ${`AP-${suffix}`}, 'posted', ${vendorId}, '2026-12-01', NULL, '2026-12-01', 'THB', '2026-12-01', ${apTotal}, ${apTotal}, ${apTotal}, ${apTotal}, ${apTotal}, 'pack.th', '1.0.0', 'non_vat', ${apJeId}, '{}')
      `.execute(tx);
    });

    api = createApiApp({ runtime, config: { publicOrigin: PUBLIC_ORIGIN } }).app;
    ownerCookie = await login(ownerEmail);
    memberCookie = await login(memberEmail);
    restrictedCookie = await login(restrictedEmail);
  });

  afterAll(async () => {
    await zdb.close();
    await migratorDb.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("AC2/AC3: mock-mode grounded AR/AP aging answer carries the live dashboard figures", async () => {
    const dashRes = await api.request("/api/v1/dashboard/summary", {
      headers: { cookie: ownerCookie, "x-zeroerp-entity-id": entityId },
    });
    expect(dashRes.status).toBe(200);
    const dash = (await dashRes.json()) as {
      arAging: { totalBase: string };
      apAging: { totalBase: string };
    };
    expect(dash.arAging.totalBase).toBe(arTotal);
    expect(dash.apAging.totalBase).toBe(apTotal);

    const res = await api.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: entityHeaders(ownerCookie),
      body: JSON.stringify({ message: "What is my current AR/AP aging?" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      answer: string;
      toolCalls: string[];
      remaining: number;
    };
    // Grounded in the org's OWN live data — the exact dashboard figures.
    expect(body.answer).toContain(arTotal);
    expect(body.answer).toContain(apTotal);
    expect(body.toolCalls).toContain("get_dashboard_summary");
    // B2: the partial-data note never ships on a normally-terminated round.
    expect(body.answer).not.toContain("partial data");
    // AC: each turn is metered into sys.org_usage_ledger.
    expect(await assistantCount()).toBeGreaterThanOrEqual(1);
  });

  test("AC3: ZEROERP_AI_MODE=mock (default, zero API keys) answers deterministically", async () => {
    const post = async () => {
      const res = await api.request("/api/v1/assistant/chat", {
        method: "POST",
        headers: entityHeaders(ownerCookie),
        body: JSON.stringify({ message: "What is my current AR/AP aging?" }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { answer: string }).answer;
    };
    expect(await post()).toBe(await post());
  });

  test("B1/AC5: role without dashboard:read → 403 FORBIDDEN_PERMISSION; preset member passes; anon → 401", async () => {
    const forbidden = await api.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: entityHeaders(restrictedCookie),
      body: JSON.stringify({ message: "Show me the trial balance" }),
    });
    expect(forbidden.status).toBe(403);
    expect(((await forbidden.json()) as { code: string }).code).toBe("FORBIDDEN_PERMISSION");

    // The member preset carries dashboard:read → the gate is not a blanket deny.
    const allowed = await api.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: entityHeaders(memberCookie),
      body: JSON.stringify({ message: "Show me the trial balance" }),
    });
    expect(allowed.status).toBe(200);

    const anon = await api.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: { "x-zeroerp-entity-id": entityId, "content-type": "application/json" },
      body: JSON.stringify({ message: "hi" }),
    });
    expect(anon.status).toBe(401);
  });

  test("429: per-org monthly assistant cap enforced with a clear message", async () => {
    const cappedRuntime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      monthlyAssistantCap: 0,
    });
    const cappedApi = createApiApp({
      runtime: cappedRuntime,
      config: { publicOrigin: PUBLIC_ORIGIN },
    }).app;
    const res = await cappedApi.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: entityHeaders(ownerCookie),
      body: JSON.stringify({ message: "Bank account balances?" }),
    });
    expect(res.status).toBe(429);
    const body = (await res.json()) as { code: string; message: string };
    expect(body.code).toBe("QUOTA_EXCEEDED");
    expect(body.message.toLowerCase()).toContain("quota");
  });

  test("M1: gateway constructed first — missing MCP pool → 503 and NO quota burn", async () => {
    const zdbNoMcp = createZeroErpDb({ appUrl });
    const runtimeNoMcp = createZeroErpRuntime({
      db: zdbNoMcp,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
    });
    const noMcpApi = createApiApp({
      runtime: runtimeNoMcp,
      config: { publicOrigin: PUBLIC_ORIGIN },
    }).app;
    const before = await assistantCount();
    const res = await noMcpApi.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: entityHeaders(ownerCookie),
      body: JSON.stringify({ message: "Bank account balances?" }),
    });
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code: string }).code).toBe("UNAVAILABLE");
    // A degraded config must never consume the monthly cap.
    expect(await assistantCount()).toBe(before);
    await zdbNoMcp.close();
  });

  test("M3: history capped at 20 — 21 items → 400; 20 → 200", async () => {
    const history21 = Array.from({ length: 21 }, (_, i) => ({
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `turn ${i}`,
    }));
    const tooMany = await api.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: entityHeaders(ownerCookie),
      body: JSON.stringify({ message: "hi", history: history21 }),
    });
    // Schema-level validator failures keep Hono's default 400 shape (the
    // repo convention — canonical VALIDATION_ERROR codes are only asserted
    // where a handler explicitly maps them); the /assistant page sends
    // messages.slice(-20) so this can never fire mid-chat (M3).
    expect(tooMany.status).toBe(400);

    const atCap = await api.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: entityHeaders(ownerCookie),
      body: JSON.stringify({ message: "hi", history: history21.slice(0, 20) }),
    });
    expect(atCap.status).toBe(200);
  });

  test("AC: the route is OpenAPI-registered", () => {
    const doc = api.getOpenAPIDocument({
      openapi: "3.1.0",
      info: { title: "ZeroERP API", version: "1.0.0" },
    }) as { paths: Record<string, unknown> };
    expect(doc.paths["/api/v1/assistant/chat"]).toBeDefined();
  });
});

describe("Assistant chat loop contract (B2 termination, Major 2 full history, read-only allowlist)", () => {
  const orgId = newUuidV7();
  const entityId = newUuidV7();

  // requireEntity validates the header against sys.entities, so the loop tests
  // need a real (empty) org+entity row — the scripted provider exercises the
  // loop contract, not the auth middleware (covered in the E2E describe above).
  // Own migrator handle: the E2E describe's afterAll closes the shared ones.
  let loopDb: ZeroErpDb;
  beforeAll(async () => {
    loopDb = createZeroErpDb({ appUrl: migratorUrl });
    await sql`
      INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`loop-${orgId.slice(-12)}`}, 'Loop Org')
    `.execute(loopDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'Loop Pre-Inc', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(loopDb.db);
  });
  afterAll(async () => {
    await loopDb.close();
  });

  const fakePrincipal = {
    actorType: "human" as const,
    authSurface: "web_cookie" as const,
    orgId,
    userId: newUuidV7(),
    roleAssignments: [
      {
        roleId: newUuidV7(),
        roleSlug: "owner",
        roleName: "Owner",
        entityId: null,
        permissions: ["dashboard:read"],
      },
    ],
  } satisfies AuthenticatedPrincipal;

  function scriptedApp(
    runtime: ZeroErpRuntime,
    responses: AssistantChatOutput[],
    captured: AssistantChatMessage[][],
  ) {
    let idx = 0;
    const provider: ChatProvider = {
      async complete({ messages }) {
        captured.push([...messages]);
        const out = responses[Math.min(idx, responses.length - 1)]!;
        idx += 1;
        return out;
      },
    };
    const wrapper = new Hono<ApiEnv>();
    wrapper.use("*", async (c, next) => {
      c.set("principal", fakePrincipal);
      await next();
    });
    wrapper.route(
      "/api/v1/assistant",
      createAssistantRoutes(runtime, {
        aiMode: "mock",
        publicOrigin: PUBLIC_ORIGIN,
        chatProvider: provider,
      }),
    );
    return wrapper;
  }

  test("Major 2: round 2 receives the FULL history including round 1's TOOL_RESULT marker", async () => {
    const zdb = createZeroErpDb({ appUrl, mcpUrl });
    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(join(tmpdir(), `zeroerp-assistant-loop-${Date.now()}`)),
      packs: [thaiLocalizationPack],
    });
    const captured: AssistantChatMessage[][] = [];
    const app = scriptedApp(
      runtime,
      [
        { answer: "", toolCalls: [{ name: "get_trial_balance", args: {} }] },
        { answer: "Grounded trial balance." },
      ],
      captured,
    );
    const res = await app.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: { "x-zeroerp-entity-id": entityId, "content-type": "application/json" },
      body: JSON.stringify({ message: "Show me the trial balance" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer: string; toolCalls: string[] };
    expect(body.answer).toBe("Grounded trial balance.");
    expect(body.toolCalls).toEqual(["get_trial_balance"]);
    // Round 2's messages: [user, assistant TOOL_RESULT] — the marker carried the
    // executed tool's live result, not just the last user turn.
    expect(captured).toHaveLength(2);
    expect(captured[1]![1]!.content).toContain("TOOL_RESULT:");
    expect(captured[1]![1]!.content).toContain("get_trial_balance");
    await zdb.close();
  });

  test("B2: the partial-data note appears ONLY on actual MAX_TOOL_ROUNDS exhaustion", async () => {
    const zdb = createZeroErpDb({ appUrl, mcpUrl });
    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(join(tmpdir(), `zeroerp-assistant-cap-${Date.now()}`)),
      packs: [thaiLocalizationPack],
    });
    const captured: AssistantChatMessage[][] = [];
    const neverEnds: AssistantChatOutput = {
      answer: "",
      toolCalls: [{ name: "list_bank_accounts", args: {} }],
    };
    const app = scriptedApp(runtime, [neverEnds], captured);
    const res = await app.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: { "x-zeroerp-entity-id": entityId, "content-type": "application/json" },
      body: JSON.stringify({ message: "Bank account balances?" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer: string };
    expect(body.answer).toContain("answered from partial data");
    // Exactly MAX_TOOL_ROUNDS provider round-trips — no runaway.
    expect(captured).toHaveLength(6);
    await zdb.close();
  });

  test("read-only allowlist: write tools are advertised-as-unavailable and never executed", async () => {
    const zdb = createZeroErpDb({ appUrl, mcpUrl });
    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(join(tmpdir(), `zeroerp-assistant-w-${Date.now()}`)),
      packs: [thaiLocalizationPack],
    });
    const captured: AssistantChatMessage[][] = [];
    const app = scriptedApp(
      runtime,
      [{ answer: "", toolCalls: [{ name: "stage_invoice_draft", args: {} }] }, { answer: "Done." }],
      captured,
    );
    const res = await app.request("/api/v1/assistant/chat", {
      method: "POST",
      headers: { "x-zeroerp-entity-id": entityId, "content-type": "application/json" },
      body: JSON.stringify({ message: "Stage an invoice draft" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { toolCalls: string[] };
    // The write tool never entered the executed list.
    expect(body.toolCalls).toEqual([]);
    // The round-2 history tells the provider the tool is unavailable.
    expect(captured[1]![1]!.content).toContain("not available");
    await zdb.close();
  });
});
