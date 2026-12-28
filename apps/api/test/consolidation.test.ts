import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { AccountService, FiscalPeriodService, LedgerPostingService } from "@zeroerp/ledger";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime } from "@zeroerp/runtime";
import Decimal from "decimal.js";
import { createApiApp } from "../src/app.ts";

const APP_DB_URL = process.env.DATABASE_URL ?? "postgres://zeroerp_app:***@localhost:5432/zeroerp";
const MIGRATOR_DB_URL =
  process.env.DATABASE_MIGRATOR_URL ?? "postgres://zeroerp_migrator:***@localhost:5432/zeroerp";

const PUBLIC_ORIGIN = "http://localhost:3000";
const FROM = "2026-12-01";
const TO = "2026-12-31";

async function loginCookie(
  app: ReturnType<typeof createApiApp>["app"],
  email: string,
  password: string,
): Promise<string> {
  const res = await app.request("/api/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, surface: "web_cookie" }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("set-cookie") ?? "";
  return setCookie.split(";")[0]!;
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
  const entityE = newUuidV7(); // org1, pack-global
  const ownerEmail = `consol-owner-${suffix}@zeroerp.local`;
  const ownerPassword = "ConsolOwnerPassword123!";
  const readerEmail = `consol-reader-${suffix}@zeroerp.local`;
  const readerPassword = "ConsolReaderPassword123!";
  const ownerUserId = newUuidV7();
  const readerUserId = newUuidV7();

  const accountIdsA: Record<string, string> = {};
  const accountIdsB: Record<string, string> = {};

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
        (${entityE}, ${orgId}, 'Consol API Entity E', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack-global'),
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
          code: "2100",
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
          code: "5110",
          nameEn: "Expense",
          accountType: "expense" as const,
          normalBalance: "debit" as const,
        },
      ],
    };
    const thbLine = (accountId: string, debit: string, credit: string) => ({
      accountId,
      txCurrency: "THB" as const,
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
      lines: ReturnType<typeof thbLine>[],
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
        thbLine(accountIdsA["1110"]!, "1000.00", "0"),
        thbLine(accountIdsA["4100"]!, "0", "1000.00"),
      ]);
      await post(tx, entityA, "2026-12-06", [
        thbLine(accountIdsA["1110"]!, "500.00", "0"),
        thbLine(accountIdsA["2100"]!, "0", "300.00"),
        thbLine(accountIdsA["3100"]!, "0", "200.00"),
      ]);
      await post(tx, entityB, "2026-12-07", [
        thbLine(accountIdsB["1110"]!, "2500.50", "0"),
        thbLine(accountIdsB["4100"]!, "0", "2500.50"),
      ]);
      await post(tx, entityB, "2026-12-08", [
        thbLine(accountIdsB["5110"]!, "120.25", "0"),
        thbLine(accountIdsB["1110"]!, "0", "120.25"),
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
      rows: Array<{
        code: string;
        periodDebit: string;
        periodCredit: string;
        closingDebit: string;
      }>;
      entities: Array<{ entityId: string }>;
    };
    expect(cons.entities.map((e) => e.entityId)).toEqual([entityA, entityB]);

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

    for (const consRow of cons.rows) {
      const rowA = rowsA.find((r) => r.code === consRow.code)!;
      const rowB = rowsB.find((r) => r.code === consRow.code)!;
      for (const field of ["periodDebit", "periodCredit", "closingDebit"] as const) {
        const expected = new Decimal(rowA[field]!).plus(rowB[field]!);
        expect(new Decimal(consRow[field]).equals(expected), `${consRow.code}.${field}`).toBe(true);
      }
    }
    const cash = cons.rows.find((r) => r.code === "1110")!;
    expect(cash.periodDebit).toBe("4000.50");
    expect(cash.closingDebit).toBe("3880.25");
  });

  test("AC2: currency or pack mismatch returns typed 409 CONSOLIDATION_SCOPE_MISMATCH with exclusion reasons", async () => {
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

    const packRes = await app.request(
      `/api/v1/ledger/consolidation/trial-balance?entityIds=${entityA},${entityE}`,
      { headers: { cookie: ownerCookie } },
    );
    expect(packRes.status).toBe(409);
    const packBody = (await packRes.json()) as {
      code: string;
      context?: { exclusions?: Array<{ entityId: string; legalName?: string; reason: string }> };
    };
    expect(packBody.code).toBe("CONSOLIDATION_SCOPE_MISMATCH");
    expect(packBody.context?.exclusions).toEqual([
      { entityId: entityE, legalName: "Consol API Entity E", reason: "PACK_MISMATCH" },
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
});
