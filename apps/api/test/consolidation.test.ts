import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAPIHono } from "@hono/zod-openapi";
import { newUuidV7 } from "@zeroerp/contracts";
import { CONSOLIDATION_PACK_ACCOUNT_MAP, CONSOLIDATION_TREE_ID } from "@zeroerp/contracts/server";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  seedOrgMemberWithRole,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { AccountService, FiscalPeriodService, LedgerPostingService } from "@zeroerp/ledger";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import { createApiApp } from "../src/app.ts";
import type { ApiEnv } from "../src/middleware/auth.ts";
import { createConsolidationRoutes } from "../src/routes/consolidation.ts";
import type { AuthenticatedPrincipal } from "../src/services/auth.service.ts";

const APP_DB_URL = process.env.DATABASE_URL ?? "postgres://zeroerp_app:***@localhost:5432/zeroerp";
const MIGRATOR_DB_URL =
  process.env.DATABASE_MIGRATOR_URL ?? "postgres://zeroerp_migrator:***@localhost:5432/zeroerp";

const PUBLIC_ORIGIN = "http://localhost:3000";
const FROM = "2026-12-01";
const TO = "2026-12-31";

// Login rate limiting is per email/IP within a time window (security.ts); with
// a dozen tests each logging in, the window overflows. Cache one cookie per
// email for the whole file — assertions are unchanged, logins drop to one per user.
const cookieCache = new Map<string, string>();

async function loginCookie(
  app: ReturnType<typeof createApiApp>["app"],
  email: string,
  password: string,
): Promise<string> {
  const cached = cookieCache.get(email);
  if (cached) return cached;
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, surface: "web_cookie" }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(";")[0]!;
  cookieCache.set(email, cookie);
  return cookie;
}

describe("Multi-Entity Consolidation API — /api/v1/ledger/consolidation/*", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  let blobDir: string;
  let app: ReturnType<typeof createApiApp>["app"];

  const suffix = newUuidV7().slice(-10);
  const orgId = newUuidV7();
  const otherOrgId = newUuidV7();
  const entityA = newUuidV7();
  const entityB = newUuidV7();
  const entityC = newUuidV7(); // other org
  const entityD = newUuidV7(); // org1, USD
  const entityE = newUuidV7(); // org1, pack.global (cross-pack happy path, Increment 3)
  const entityF = newUuidV7(); // org1, pack.th with an unmapped custom code 9999 (dedicated fail-closed fixture — review nit 1)
  const ownerEmail = `consol-owner-${suffix}@zeroerp.local`;
  const ownerPassword = "ConsolOwnerPassword123!";
  const readerEmail = `consol-reader-${suffix}@zeroerp.local`;
  const readerPassword = "ConsolReaderPassword123!";
  const ownerUserId = newUuidV7();
  const readerUserId = newUuidV7();

  const accountIdsA: Record<string, string> = {};
  const accountIdsB: Record<string, string> = {};
  const accountIdsD: Record<string, string> = {};
  const accountIdsE: Record<string, string> = {};
  const accountIdsF: Record<string, string> = {};

  beforeAll(async () => {
    await runMigrations(MIGRATOR_DB_URL);
    blobDir = await mkdtemp(join(tmpdir(), "zeroerp-consol-"));
    zdb = createZeroErpDb({ appUrl: APP_DB_URL });
    migratorDb = createZeroErpDb({ appUrl: MIGRATOR_DB_URL });

    const ownerHash = await Bun.password.hash(ownerPassword, { algorithm: "argon2id" });
    const readerHash = await Bun.password.hash(readerPassword, { algorithm: "argon2id" });
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`consol-${suffix}`}, 'Consol API Org')`.execute(
      migratorDb.db,
    );
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${otherOrgId}, ${`consol2-${suffix}`}, 'Consol API Other Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
      VALUES
        (${ownerUserId}, ${ownerEmail}, ${ownerEmail}, ${ownerHash}, 'Consol Owner'),
        (${readerUserId}, ${readerEmail}, ${readerEmail}, ${readerHash}, 'Consol Reader A')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES
        (${entityA}, ${orgId}, 'Consol API Entity A', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
        (${entityB}, ${orgId}, 'Consol API Entity B', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
        (${entityD}, ${orgId}, 'Consol API Entity D', 'thai_co_ltd', 'Asia/Bangkok', 'USD', 2, 'pack.th'),
        (${entityE}, ${orgId}, 'Consol API Entity E', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.global'),
        (${entityF}, ${orgId}, 'Consol API Entity F', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
        (${entityC}, ${otherOrgId}, 'Consol API Entity C', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    // owner: org-wide "*" (satisfies ledger:read for ANY entity, incl. foreign-org)
    await seedOrgMemberWithRole(migratorDb.db, orgId, ownerUserId, "owner");
    // reader: accountant preset scoped to entityA only (ledger:read on A, nowhere else)
    await seedOrgMemberWithRole(migratorDb.db, orgId, readerUserId, "accountant", entityA);

    const posting = new LedgerPostingService();
    const accounts = new AccountService();
    const periods = new FiscalPeriodService();
    const coaPlan = {
      accounts: [
        {
          code: "1110",
          nameEn: "Cash",
          accountType: "asset" as const,
          normalBalance: "debit" as const,
        },
        {
          code: "2110",
          nameEn: "AP",
          accountType: "liability" as const,
          normalBalance: "credit" as const,
        },
        {
          code: "3100",
          nameEn: "Equity",
          accountType: "equity" as const,
          normalBalance: "credit" as const,
        },
        {
          code: "4100",
          nameEn: "Revenue",
          accountType: "revenue" as const,
          normalBalance: "credit" as const,
        },
        {
          code: "5100",
          nameEn: "Expense",
          accountType: "expense" as const,
          normalBalance: "debit" as const,
        },
      ],
    };
    // Global-template code subset for entityE (pack.global) — Increment 3
    // cross-pack happy path (mirrors the ledger-package fixture).
    const globalCoaPlan = {
      accounts: [
        {
          code: "1010",
          nameEn: "Cash (Global)",
          accountType: "asset" as const,
          normalBalance: "debit" as const,
        },
        {
          code: "4000",
          nameEn: "Revenue (Global)",
          accountType: "revenue" as const,
          normalBalance: "credit" as const,
        },
      ],
    };
    // Journal line helper. `currency` defaults to THB; entityD (USD functional)
    // posts native USD lines — the LEDGER_FUNCTIONAL_IDENTITY_MISMATCH trigger
    // (0003_ledger_schema.sql) requires fx_rate = 1 when tx_currency = the
    // entity's functional currency, so the same shape works for both.
    const glLine = (
      accountId: string,
      debit: string,
      credit: string,
      currency: "THB" | "USD" = "THB",
    ) => ({
      accountId,
      txCurrency: currency,
      txDebit: debit,
      txCredit: credit,
      fxRate: "1",
      fxRateType: "identity" as const,
      fxRateSource: "manual",
      fxRateDate: TO,
      baseDebit: debit,
      baseCredit: credit,
      isFunctionalAdjustment: false,
    });
    const post = async (
      tx: Parameters<typeof posting.postEntry>[0],
      entityId: string,
      entryDate: string,
      lines: ReturnType<typeof glLine>[],
    ) =>
      posting.postEntry(tx, {
        entryId: newUuidV7(),
        orgId,
        entityId,
        entryDate,
        entryType: "standard",
        sourceModule: "core.ledger",
        sourceType: "ManualJournalPosted",
        sourceEventId: newUuidV7(),
        postedByActorType: "human",
        postedByUserId: ownerUserId,
        traceId: "t-consol-api",
        orchestratorAuthorized: false,
        lines,
      });

    await runInOrgTx(zdb.db, orgId, async (tx) => {
      Object.assign(
        accountIdsA,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityA,
          isVatRegistered: false,
          plan: coaPlan,
        }),
      );
      Object.assign(
        accountIdsB,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityB,
          isVatRegistered: false,
          plan: coaPlan,
        }),
      );
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityA,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityB,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      await post(tx, entityA, "2026-12-05", [
        glLine(accountIdsA["1110"]!, "1000.00", "0"),
        glLine(accountIdsA["4100"]!, "0", "1000.00"),
      ]);
      await post(tx, entityA, "2026-12-06", [
        glLine(accountIdsA["1110"]!, "500.00", "0"),
        glLine(accountIdsA["2110"]!, "0", "300.00"),
        glLine(accountIdsA["3100"]!, "0", "200.00"),
      ]);
      await post(tx, entityB, "2026-12-07", [
        glLine(accountIdsB["1110"]!, "2500.50", "0"),
        glLine(accountIdsB["4100"]!, "0", "2500.50"),
      ]);
      await post(tx, entityB, "2026-12-08", [
        glLine(accountIdsB["5100"]!, "120.25", "0"),
        glLine(accountIdsB["1110"]!, "0", "120.25"),
      ]);

      // Entity D (USD functional): COA + fiscal period + native USD entries so the
      // mixed-currency translation tests translate real rows (review Major 2).
      // Lines use txCurrency USD + fxRate 1 per the LEDGER_FUNCTIONAL_IDENTITY_MISMATCH
      // trigger (0003_ledger_schema.sql:258-263).
      Object.assign(
        accountIdsD,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityD,
          isVatRegistered: false,
          plan: coaPlan,
        }),
      );
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityD,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      await post(tx, entityD, "2026-12-09", [
        glLine(accountIdsD["1110"]!, "100.00", "0", "USD"),
        glLine(accountIdsD["4100"]!, "0", "100.00", "USD"),
      ]);
      await post(tx, entityD, "2026-12-10", [
        glLine(accountIdsD["5100"]!, "40.00", "0", "USD"),
        glLine(accountIdsD["1110"]!, "0", "40.00", "USD"),
      ]);
      // Period-end USD→THB rate for entityD. Pair direction mirrors the posting
      // flow: base_currency = entity functional (USD), quote_currency = reporting
      // (THB); rate = units of quote per 1 unit of base, so translation is × rate.
      // Only this directional row exists — an inverted (THB→USD) lookup would find
      // nothing and fail closed with CONSOLIDATION_FX_RATE_MISSING.
      await sql`
        INSERT INTO ledger.fx_rates (id, org_id, entity_id, base_currency, quote_currency, rate_date, rate_type, rate, source)
        VALUES (${newUuidV7()}, ${orgId}, ${entityD}, 'USD', 'THB', ${TO}, 'mid', '35.0000000000', 'period-end-api-test')
      `.execute(tx);

      // Entity E (pack.global): Global-template COA + period + entries — the
      // Increment 3 cross-pack happy path (1010 merges with A's 1110 → 1010).
      Object.assign(
        accountIdsE,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityE,
          isVatRegistered: false,
          plan: globalCoaPlan,
        }),
      );
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityE,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      await post(tx, entityE, "2026-12-11", [
        glLine(accountIdsE["1010"]!, "600.00", "0"),
        glLine(accountIdsE["4000"]!, "0", "600.00"),
      ]);

      // Entity F: dedicated fail-closed fixture (review nit 1) — custom code
      // 9999 with no tree mapping + a posted entry. Orthogonal: no happy-path
      // test reads entityF's TB.
      Object.assign(
        accountIdsF,
        await accounts.seedCoa(tx, {
          orgId,
          entityId: entityF,
          isVatRegistered: false,
          plan: {
            accounts: [
              {
                code: "1110",
                nameEn: "Cash",
                accountType: "asset" as const,
                normalBalance: "debit" as const,
              },
              {
                code: "9999",
                nameEn: "Unmapped Suspense",
                accountType: "asset" as const,
                normalBalance: "debit" as const,
              },
            ],
          },
        }),
      );
      await periods.createPeriod(tx, {
        orgId,
        entityId: entityF,
        name: "2026-12",
        startDate: FROM,
        endDate: TO,
      });
      await post(tx, entityF, "2026-12-12", [
        glLine(accountIdsF["9999"]!, "50.00", "0"),
        glLine(accountIdsF["1110"]!, "0", "50.00"),
      ]);
    });

    const runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
    });
    app = createApiApp({
      runtime,
      config: {
        publicOrigin: PUBLIC_ORIGIN,
        jwtSecret: "consolidation-api-test-jwt-secret-32!",
      },
    }).app;
  });

  afterAll(async () => {
    await zdb.close();
    await migratorDb.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  test("AC1 + mount-order regression: consolidated TB totals equal per-entity TB sums, served WITHOUT entity header (Major 1)", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    // Mount-order regression: the ledger sub-app's `use("*")` middleware must NOT
    // intercept /api/v1/ledger/consolidation/* (would 400 ENTITY_HEADER_REQUIRED).
    const consRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityB}&fromDate=${FROM}&toDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(consRes.status).toBe(200);
    const cons = (await consRes.json()) as {
      accountTreeId: string;
      rows: Array<{
        code: string;
        periodDebit: string;
        periodCredit: string;
        closingDebit: string;
      }>;
      entities: Array<{ entityId: string }>;
    };
    expect(cons.entities.map((e) => e.entityId)).toEqual([entityA, entityB]);
    expect(cons.accountTreeId).toBe(CONSOLIDATION_TREE_ID);

    const tbA = await app.request(`/api/v1/ledger/trial-balance?fromDate=${FROM}&toDate=${TO}`, {
      headers: { cookie: ownerCookie, "x-zeroerp-entity-id": entityA },
    });
    expect(tbA.status).toBe(200);
    const tbB = await app.request(`/api/v1/ledger/trial-balance?fromDate=${FROM}&toDate=${TO}`, {
      headers: { cookie: ownerCookie, "x-zeroerp-entity-id": entityB },
    });
    expect(tbB.status).toBe(200);
    const rowsA = ((await tbA.json()) as { rows: Array<Record<string, string>> }).rows;
    const rowsB = ((await tbB.json()) as { rows: Array<Record<string, string>> }).rows;

    // Increment 3: consolidated rows are keyed on shared tree nodes — compare
    // against each entity's own TB rows mapped through the pack map.
    const packMap = CONSOLIDATION_PACK_ACCOUNT_MAP["pack.th"]!;
    for (const consRow of cons.rows) {
      const rowA = rowsA.find((r) => packMap[r.code!] === consRow.code)!;
      const rowB = rowsB.find((r) => packMap[r.code!] === consRow.code)!;
      for (const field of ["periodDebit", "periodCredit", "closingDebit"] as const) {
        const expected = new Decimal(rowA[field]!).plus(rowB[field]!);
        expect(new Decimal(consRow[field]).equals(expected), `${consRow.code}.${field}`).toBe(true);
      }
    }
    const cash = cons.rows.find((r) => r.code === "1010")!;
    expect(cash.periodDebit).toBe("4000.50");
    expect(cash.closingDebit).toBe("3880.25");
  });

  test("AC2: currency mismatch returns typed 409 CONSOLIDATION_SCOPE_MISMATCH; cross-pack selection consolidates 200 with tree-node rows (Increment 3)", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    const currencyRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityD}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(currencyRes.status).toBe(409);
    const currencyBody = (await currencyRes.json()) as {
      code: string;
      fixTarget: string;
      context?: { exclusions?: Array<{ entityId: string; legalName?: string; reason: string }> };
    };
    expect(currencyBody.code).toBe("CONSOLIDATION_SCOPE_MISMATCH");
    expect(currencyBody.fixTarget).toBe("none");
    expect(currencyBody.context?.exclusions).toEqual([
      { entityId: entityD, legalName: "Consol API Entity D", reason: "CURRENCY_MISMATCH" },
    ]);

    // Increment 3: the PACK_MISMATCH 409 is gone — a Thai + Global selection
    // consolidates: both cash accounts merge onto tree node 1010 (the
    // CASH_DEFAULT role anchor), with per-contribution pack/code disclosure.
    const crossPackRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityE}&fromDate=${FROM}&toDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(crossPackRes.status).toBe(200);
    const crossPack = (await crossPackRes.json()) as {
      accountTreeId: string;
      entities: Array<{ entityId: string; activePackId: string }>;
      rows: Array<{
        code: string;
        nameEn: string;
        periodDebit: string;
        contributions: Array<{
          entityId: string;
          sourcePackId: string;
          mappedFromCode: string;
          periodDebit: string;
        }>;
      }>;
    };
    expect(crossPack.accountTreeId).toBe(CONSOLIDATION_TREE_ID);
    expect(crossPack.entities.map((e) => e.activePackId)).toEqual(["pack.th", "pack.global"]);
    const cash = crossPack.rows.find((r) => r.code === "1010")!;
    expect(cash.nameEn).toBe("Cash & Bank (Default)");
    expect(cash.periodDebit).toBe("2100.00"); // A 1500.00 + E 600.00
    const contribA = cash.contributions.find((x) => x.entityId === entityA)!;
    const contribE = cash.contributions.find((x) => x.entityId === entityE)!;
    expect(contribA.sourcePackId).toBe("pack.th");
    expect(contribA.mappedFromCode).toBe("1110");
    expect(contribE.sourcePackId).toBe("pack.global");
    expect(contribE.mappedFromCode).toBe("1010");
  });

  test("AC3: an unmapped account code fails closed with 422 CONSOLIDATION_ACCOUNT_UNMAPPED naming entity/pack/code (no partial rows)", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    // entityF carries custom code 9999 with no tree mapping — the mapping
    // pre-pass throws before any merging.
    const res = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityF}&fromDate=${FROM}&toDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      code: string;
      fixTarget: string;
      context?: {
        unmappedAccounts?: Array<{
          entityId: string;
          legalName: string;
          packId: string;
          code: string;
        }>;
      };
    };
    expect(body.code).toBe("CONSOLIDATION_ACCOUNT_UNMAPPED");
    expect(body.fixTarget).toBe("account_mapper");
    expect(body.context?.unmappedAccounts).toEqual([
      {
        entityId: entityF,
        legalName: "Consol API Entity F",
        packId: "pack.th",
        code: "9999",
      },
    ]);
  });

  test("AC3(d): org-wide permission holder selecting a foreign-org entity gets 409 NOT_IN_ORG (Major 2 fixture)", async () => {
    // The owner holds an ORG-WIDE ledger:read (via "*"), so the per-entity permission
    // loop passes and the request reaches the org-RLS scope check → 409.
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    const res = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityC}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      code: string;
      context?: { exclusions?: Array<{ entityId: string; reason: string }> };
    };
    expect(body.code).toBe("CONSOLIDATION_SCOPE_MISMATCH");
    expect(body.context?.exclusions).toEqual([{ entityId: entityC, reason: "NOT_IN_ORG" }]);
  });

  test("AC3: entity-scoped user lacking ledger:read on a selected entity gets 403 (never partial rows)", async () => {
    const readerCookie = await loginCookie(app, readerEmail, readerPassword);

    // reader holds ledger:read on entityA only → selecting A+B fails on B with 403.
    const mixedRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityB}`,
      { headers: { cookie: readerCookie } },
    );
    expect(mixedRes.status).toBe(403);
    expect(((await mixedRes.json()) as { code: string }).code).toBe("FORBIDDEN_PERMISSION");

    // Foreign-org entity for an entity-scoped user: the permission loop 403s BEFORE
    // the RLS scope check (documents the Major 2 ordering: 403, not 409).
    const foreignRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityC}`,
      { headers: { cookie: readerCookie } },
    );
    expect(foreignRes.status).toBe(403);
    expect(((await foreignRes.json()) as { code: string }).code).toBe("FORBIDDEN_PERMISSION");

    // Same user on their own entity: 200 (no rows leak for unreadable entities).
    const ownRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA}`,
      { headers: { cookie: readerCookie } },
    );
    expect(ownRes.status).toBe(200);
  });

  test("unauthenticated callers get 401; non-human actors get 403 HUMAN_ACTOR_REQUIRED", async () => {
    const anonRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA}`,
    );
    expect(anonRes.status).toBe(401);

    // Owner mints an agent_mcp API key, then calls with a Bearer token.
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    const keyRes = await app.request("/api/v1/auth/api-keys", {
      method: "POST",
      headers: {
        cookie: ownerCookie,
        origin: PUBLIC_ORIGIN,
        "x-zeroerp-csrf": "1",
        "content-type": "application/json",
        "x-zeroerp-entity-id": entityA,
      },
      body: JSON.stringify({ name: "consol-test-key", actorType: "agent_mcp" }),
    });
    expect(keyRes.status).toBe(201);
    const { plaintextKey } = (await keyRes.json()) as { plaintextKey: string };

    const agentRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA}`,
      { headers: { authorization: `Bearer ${plaintextKey}` } },
    );
    expect(agentRes.status).toBe(403);
    expect(((await agentRes.json()) as { code: string }).code).toBe("HUMAN_ACTOR_REQUIRED");
  });

  test("invalid entityIds contracts: missing, non-UUID, and empty segments all 400 (Major 2 nit)", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    const missingRes = await app.request("/api/v1/ledger/consolidation/trial-balance", {
      headers: { cookie: ownerCookie },
    });
    expect(missingRes.status).toBe(400);

    const badUuidRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=not-a-uuid`,
      { headers: { cookie: ownerCookie } },
    );
    expect(badUuidRes.status).toBe(400);
    expect(((await badUuidRes.json()) as { code: string }).code).toBe("INVALID_ENTITY_IDS");

    // Empty trailing segment (`a,`) fails UuidSchema → 400, never a silent partial scope.
    const emptySegmentRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},`,
      { headers: { cookie: ownerCookie } },
    );
    expect(emptySegmentRes.status).toBe(400);
    expect(((await emptySegmentRes.json()) as { code: string }).code).toBe("INVALID_ENTITY_IDS");
  });

  test("duplicate entityIds in the query string are deduplicated — no double-counting (Major 3)", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    const dedupRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityA},${entityB}&fromDate=${FROM}&toDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(dedupRes.status).toBe(200);
    const dedup = (await dedupRes.json()) as {
      entities: Array<{ entityId: string }>;
      rows: Array<{ code: string; closingDebit: string }>;
      sha256Digest: string;
    };
    expect(dedup.entities).toHaveLength(2);

    const onceRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityB}&fromDate=${FROM}&toDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    const once = (await onceRes.json()) as {
      rows: Array<{ code: string; closingDebit: string }>;
      sha256Digest: string;
    };
    expect(dedup.rows).toEqual(once.rows);
    expect(dedup.sha256Digest).toBe(once.sha256Digest);
  });

  test("AC4: consolidated P&L and balance sheet reconcile internally via the API", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    const pnlRes = await app.request(
      `/api/v1/ledger/consolidation/pnl?entityIds=${entityA},${entityB}&fromDate=${FROM}&toDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(pnlRes.status).toBe(200);
    const pnl = (await pnlRes.json()) as {
      totalRevenue: string;
      totalExpenses: string;
      netIncome: string;
    };
    expect(pnl.totalRevenue).toBe("3500.50");
    expect(pnl.totalExpenses).toBe("120.25");
    expect(pnl.netIncome).toBe("3380.25");
    expect(new Decimal(pnl.totalRevenue).minus(pnl.totalExpenses).equals(pnl.netIncome)).toBe(true);

    const bsRes = await app.request(
      `/api/v1/ledger/consolidation/balance-sheet?entityIds=${entityA},${entityB}&asOfDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(bsRes.status).toBe(200);
    const bs = (await bsRes.json()) as {
      totalAssets: string;
      totalLiabilities: string;
      totalEquity: string;
    };
    expect(bs.totalAssets).toBe("3880.25");
    expect(bs.totalLiabilities).toBe("300.00");
    expect(bs.totalEquity).toBe("3580.25");
    expect(new Decimal(bs.totalLiabilities).plus(bs.totalEquity).equals(bs.totalAssets)).toBe(true);
  });

  test("AC1: reportingCurrency translates the USD entity into THB with full per-contribution fx disclosure", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    const res = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityB},${entityD}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=THB`,
      { headers: { cookie: ownerCookie } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      reportingCurrency?: string;
      functionalCurrency: string;
      rows: Array<{
        code: string;
        periodDebit: string;
        periodCredit: string;
        closingDebit: string;
        contributions: Array<{
          entityId: string;
          periodDebit: string;
          sourcePackId: string;
          mappedFromCode: string;
          fx?: { rate: string; rateDate: string; source: string; rateType: string };
        }>;
      }>;
    };
    expect(body.reportingCurrency).toBe("THB");
    expect(body.functionalCurrency).toBe("THB");

    // Directional math: entityD USD 100.00 × 35 = 3500.00 THB cash debit;
    // USD 40.00 × 35 = 1400.00 THB cash credit. Only the base=USD/quote=THB row
    // exists, so an inverted lookup would 422 — never silently yield 1/35.
    const cash = body.rows.find((r) => r.code === "1010")!;
    expect(cash.periodDebit).toBe("7500.50"); // A 1500.00 + B 2500.50 + D 3500.00
    expect(cash.periodCredit).toBe("1520.25"); // B 120.25 + D 1400.00
    expect(cash.closingDebit).toBe("5980.25"); // A 1500.00 + B 2380.25 + D 2100.00

    // Row total equals the sum of the displayed contributions exactly.
    const sum = cash.contributions
      .map((x) => new Decimal(x.periodDebit))
      .reduce((acc, v) => acc.plus(v), new Decimal(0));
    expect(sum.toFixed(2)).toBe(cash.periodDebit);

    // Translated contribution discloses rate/rateDate/source/rateType; the
    // same-currency contributions carry no fx. Increment 3: every contribution
    // also discloses its source pack + source code.
    const contribD = cash.contributions.find((x) => x.entityId === entityD)!;
    expect(contribD.fx).toEqual({
      rate: "35.0000000000",
      rateDate: TO,
      source: "period-end-api-test",
      rateType: "mid",
    });
    expect(contribD.sourcePackId).toBe("pack.th");
    expect(contribD.mappedFromCode).toBe("1110");
    expect(cash.contributions.find((x) => x.entityId === entityA)!.fx).toBeUndefined();
    expect(cash.contributions.find((x) => x.entityId === entityB)!.fx).toBeUndefined();
  });

  test("AC4: P&L and balance sheet forward reportingCurrency translation with exact decimal totals", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    const pnlRes = await app.request(
      `/api/v1/ledger/consolidation/pnl?entityIds=${entityA},${entityB},${entityD}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=THB`,
      { headers: { cookie: ownerCookie } },
    );
    expect(pnlRes.status).toBe(200);
    const pnl = (await pnlRes.json()) as {
      totalRevenue: string;
      totalExpenses: string;
      netIncome: string;
    };
    expect(pnl.totalRevenue).toBe("7000.50"); // 1000.00 + 2500.50 + 3500.00
    expect(pnl.totalExpenses).toBe("1520.25"); // 120.25 + 1400.00
    expect(pnl.netIncome).toBe("5480.25");

    const bsRes = await app.request(
      `/api/v1/ledger/consolidation/balance-sheet?entityIds=${entityA},${entityB},${entityD}&asOfDate=${TO}&reportingCurrency=THB`,
      { headers: { cookie: ownerCookie } },
    );
    expect(bsRes.status).toBe(200);
    const bs = (await bsRes.json()) as {
      totalAssets: string;
      totalLiabilities: string;
      totalEquity: string;
      currentEarnings: string;
    };
    expect(bs.totalAssets).toBe("5980.25");
    expect(bs.totalLiabilities).toBe("300.00");
    expect(bs.totalEquity).toBe("5680.25");
    expect(bs.currentEarnings).toBe("5480.25");
    expect(new Decimal(bs.totalLiabilities).plus(bs.totalEquity).equals(bs.totalAssets)).toBe(true);
  });

  test("AC3: a pair with no period-end rate fails closed with 422 CONSOLIDATION_FX_RATE_MISSING (no partial rows)", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    // USD→EUR has no fx_rates row on/before TO → structured 422 naming the
    // entity, currency pair, and as-of date.
    const res = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityD}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=EUR`,
      { headers: { cookie: ownerCookie } },
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      code: string;
      fixTarget: string;
      context?: {
        asOfDate?: string;
        missingRates?: Array<{
          entityId: string;
          legalName: string;
          baseCurrency: string;
          quoteCurrency: string;
          asOfDate: string;
        }>;
      };
    };
    expect(body.code).toBe("CONSOLIDATION_FX_RATE_MISSING");
    expect(body.fixTarget).toBe("fx_rate_input");
    expect(body.context?.missingRates).toEqual([
      {
        entityId: entityD,
        legalName: "Consol API Entity D",
        baseCurrency: "USD",
        quoteCurrency: "EUR",
        asOfDate: TO,
      },
    ]);
    expect(body.context?.asOfDate).toBe(TO);
  });

  test("AC6: invalid reportingCurrency (lowercase, 2-letter, 4-letter, empty) 400 INVALID_REPORTING_CURRENCY on all three endpoints", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    for (const bad of ["thb", "XX", "THBX", ""]) {
      const tbRes = await app.request(
        `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA}&reportingCurrency=${bad}`,
        { headers: { cookie: ownerCookie } },
      );
      expect(tbRes.status, JSON.stringify(bad)).toBe(400);
      expect(((await tbRes.json()) as { code: string }).code).toBe("INVALID_REPORTING_CURRENCY");

      // The same manual validation guards the P&L and BS endpoints.
      const pnlRes = await app.request(
        `/api/v1/ledger/consolidation/pnl?entityIds=${entityA}&reportingCurrency=${bad}`,
        { headers: { cookie: ownerCookie } },
      );
      expect(pnlRes.status, JSON.stringify(bad)).toBe(400);
      expect(((await pnlRes.json()) as { code: string }).code).toBe("INVALID_REPORTING_CURRENCY");

      const bsRes = await app.request(
        `/api/v1/ledger/consolidation/balance-sheet?entityIds=${entityA}&reportingCurrency=${bad}`,
        { headers: { cookie: ownerCookie } },
      );
      expect(bsRes.status, JSON.stringify(bad)).toBe(400);
      expect(((await bsRes.json()) as { code: string }).code).toBe("INVALID_REPORTING_CURRENCY");
    }
  });

  test("dedup regression: the shared guard + error-mapping helpers behave identically on ALL three routes (400/403/409/422)", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);
    const readerCookie = await loginCookie(app, readerEmail, readerPassword);

    // The preamble guard and the LedgerDomainError mapping are file-local
    // shared code (Ponytail Rung 2 dedup), so every branch must hold on
    // every route — not just the trial-balance one.
    const routes = [
      {
        path: "trial-balance",
        mismatch: `entityIds=${entityA},${entityD}`,
        fx: `entityIds=${entityD}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=EUR`,
        // Review Major 1: entityF has BOTH an unmapped code (9999) and — with
        // reportingCurrency=EUR — a missing period-end rate. The mapping
        // pre-pass runs on every request (before the FX pre-pass), so the
        // deterministic winner is CONSOLIDATION_ACCOUNT_UNMAPPED.
        combined: `entityIds=${entityF}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=EUR`,
        forbidden: `entityIds=${entityA},${entityB}`,
      },
      {
        path: "pnl",
        mismatch: `entityIds=${entityA},${entityD}`,
        fx: `entityIds=${entityD}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=EUR`,
        combined: `entityIds=${entityF}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=EUR`,
        forbidden: `entityIds=${entityA},${entityB}`,
      },
      {
        path: "balance-sheet",
        mismatch: `entityIds=${entityA},${entityD}`,
        fx: `entityIds=${entityD}&asOfDate=${TO}&reportingCurrency=EUR`,
        combined: `entityIds=${entityF}&asOfDate=${TO}&reportingCurrency=EUR`,
        forbidden: `entityIds=${entityA},${entityB}`,
      },
    ] as const;

    for (const route of routes) {
      const base = `/api/v1/ledger/consolidation/${route.path}`;

      // Guard branch: invalid entityIds → 400 INVALID_ENTITY_IDS.
      const badIdsRes = await app.request(`${base}?entityIds=not-a-uuid`, {
        headers: { cookie: ownerCookie },
      });
      expect(badIdsRes.status, route.path).toBe(400);
      expect(((await badIdsRes.json()) as { code: string }).code, route.path).toBe(
        "INVALID_ENTITY_IDS",
      );

      // Guard branch: entity-scoped reader lacking ledger:read on B → 403
      // FORBIDDEN_PERMISSION (never partial rows), on every route.
      const forbiddenRes = await app.request(`${base}?${route.forbidden}`, {
        headers: { cookie: readerCookie },
      });
      expect(forbiddenRes.status, route.path).toBe(403);
      expect(((await forbiddenRes.json()) as { code: string }).code, route.path).toBe(
        "FORBIDDEN_PERMISSION",
      );

      // Error mapping: currency mismatch → 409 CONSOLIDATION_SCOPE_MISMATCH.
      const mismatchRes = await app.request(`${base}?${route.mismatch}`, {
        headers: { cookie: ownerCookie },
      });
      expect(mismatchRes.status, route.path).toBe(409);
      expect(((await mismatchRes.json()) as { code: string }).code, route.path).toBe(
        "CONSOLIDATION_SCOPE_MISMATCH",
      );

      // Error mapping: missing period-end rate → 422 CONSOLIDATION_FX_RATE_MISSING.
      const fxRes = await app.request(`${base}?${route.fx}`, {
        headers: { cookie: ownerCookie },
      });
      expect(fxRes.status, route.path).toBe(422);
      expect(((await fxRes.json()) as { code: string }).code, route.path).toBe(
        "CONSOLIDATION_FX_RATE_MISSING",
      );

      // Error mapping (review Major 1): unmapped code + missing rate together →
      // the mapping pre-pass wins → 422 CONSOLIDATION_ACCOUNT_UNMAPPED.
      const combinedRes = await app.request(`${base}?${route.combined}`, {
        headers: { cookie: ownerCookie },
      });
      expect(combinedRes.status, route.path).toBe(422);
      expect(((await combinedRes.json()) as { code: string }).code, route.path).toBe(
        "CONSOLIDATION_ACCOUNT_UNMAPPED",
      );
    }
  });

  test("AC2 no-regression + review Major 1: reportingCurrency=THB includes a reporting-currency entity even when the reference entity is USD; same-currency rows stay byte-identical", async () => {
    const ownerCookie = await loginCookie(app, ownerEmail, ownerPassword);

    // scope = [entityD(USD), entityA(THB)] with reportingCurrency=THB: the
    // reference is entityD (USD ≠ THB), but entityA is in the reporting currency
    // and must be included untranslated — the CURRENCY_MISMATCH branch is
    // disabled entirely in translation mode.
    const edgeRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityD},${entityA}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=THB`,
      { headers: { cookie: ownerCookie } },
    );
    expect(edgeRes.status).toBe(200);
    const edge = (await edgeRes.json()) as {
      entities: Array<{ entityId: string }>;
      rows: Array<{
        code: string;
        periodDebit: string;
        contributions: Array<{ entityId: string; fx?: unknown }>;
      }>;
    };
    expect(edge.entities.map((e) => e.entityId)).toEqual([entityD, entityA]);
    const cash = edge.rows.find((r) => r.code === "1010")!;
    expect(cash.periodDebit).toBe("5000.00"); // D 3500.00 + A 1500.00
    expect(cash.contributions.find((x) => x.entityId === entityD)!.fx).toBeDefined();
    expect(cash.contributions.find((x) => x.entityId === entityA)!.fx).toBeUndefined();

    // Same-currency scope + reportingCurrency equal to the functional currency:
    // nothing translated, rows identical to the no-param Increment 1 run.
    const withParamRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityB}&fromDate=${FROM}&toDate=${TO}&reportingCurrency=THB`,
      { headers: { cookie: ownerCookie } },
    );
    expect(withParamRes.status).toBe(200);
    const withParam = (await withParamRes.json()) as {
      rows: Array<Record<string, unknown>>;
      sha256Digest: string;
    };
    const withoutParamRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityB}&fromDate=${FROM}&toDate=${TO}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(withoutParamRes.status).toBe(200);
    const withoutParam = (await withoutParamRes.json()) as {
      rows: Array<Record<string, unknown>>;
      sha256Digest: string;
    };
    expect(withParam.rows).toEqual(withoutParam.rows);
    expect(withParam.sha256Digest).toBe(withoutParam.sha256Digest);
  });
});

describe("Consolidation API — null-runtime guard branch (503 UNAVAILABLE)", () => {
  test("all three routes return 503 UNAVAILABLE when the runtime is unavailable, even for an authenticated human principal", async () => {
    // Hermetic: the guard's 503 branch only needs a principal to satisfy
    // requireHuman — no DB. Mirrors the production mount (app.ts routes the
    // consolidation sub-app on an OpenAPIHono<ApiEnv> parent).
    const parent = new OpenAPIHono<ApiEnv>();
    const principal: AuthenticatedPrincipal = {
      actorType: "human",
      authSurface: "web_cookie",
      orgId: newUuidV7(),
      userId: newUuidV7(),
      roleAssignments: [],
    };
    parent.use("*", async (c, next) => {
      c.set("principal", principal);
      await next();
    });
    parent.route("/", createConsolidationRoutes(null));

    for (const path of ["trial-balance", "pnl", "balance-sheet"]) {
      const res = await parent.request(`/${path}?entityIds=${newUuidV7()}`);
      expect(res.status, path).toBe(503);
      const body = (await res.json()) as { code: string; message: string };
      expect(body.code, path).toBe("UNAVAILABLE");
      expect(body.message, path).toBe("Runtime unavailable.");
    }
  });
});
