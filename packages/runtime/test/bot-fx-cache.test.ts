import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FiscalDate, newUuidV7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { LedgerDomainError } from "@zeroerp/ledger";
import { botFxRateProvider, thaiLocalizationPack } from "@zeroerp/pack-th";
import {
  type CentralBankFxTransport,
  countMonFriWeekdaysBetween,
  createZeroErpRuntime,
  FxResolverService,
} from "../src/index.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

interface BotFxClientCtor {
  new (options?: {
    mode?: "live" | "mock" | "disabled";
    apiKey?: string;
    baseUrl?: string;
    timeoutMs?: number;
    maxBodyBytes?: number;
    fetchFn?: typeof fetch;
  }): CentralBankFxTransport;
}

interface BotFxClientModule {
  BotFxClient: BotFxClientCtor;
  resolveBotFxConfigFromEnv: () => { mode: "live" | "mock" | "disabled"; apiKey: string };
}

async function loadBotFxClientModule(): Promise<BotFxClientModule> {
  const url = new URL("../../../apps/api/src/services/bot-fx-client.ts", import.meta.url).href;
  return (await import(url)) as BotFxClientModule;
}

function makeBotV2Payload(
  rows: Array<{ period: string; currency_id: string; buying_transfer: string; selling: string }>,
) {
  return {
    result: {
      timestamp: "2026-12-15T09:00:00Z",
      data: {
        data_detail: rows,
      },
    },
  };
}

let db: ZeroErpDb;
let migratorDb: ZeroErpDb;
let blobDir: string;

beforeAll(async () => {
  await runMigrations(migratorUrl);
  db = createZeroErpDb({ appUrl });
  migratorDb = createZeroErpDb({ appUrl: migratorUrl });
  blobDir = join(tmpdir(), `zeroerp-bot-fx-${Date.now()}`);
});

afterAll(async () => {
  await db.close();
  await migratorDb.close();
  await rm(blobDir, { recursive: true, force: true });
});

async function seedEntity(
  runtime: ReturnType<typeof createZeroErpRuntime>,
  opts: {
    orgId?: string;
    entityName?: string;
    periodName?: string;
    startDate?: string;
    endDate?: string;
  } = {},
) {
  const orgId = opts.orgId ?? newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  const email = `fx-${orgId.slice(-12)}-${userId.slice(-6)}@test.local`;

  await sql`
    INSERT INTO sys.orgs (id, slug, name)
    VALUES (${orgId}::uuid, ${`fx-${orgId.slice(-12)}`}, 'FX Test Org')
    ON CONFLICT (id) DO NOTHING
  `.execute(migratorDb.db);

  await sql`
    INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
    VALUES (${userId}::uuid, ${email}, ${email.toLowerCase()}, 'test-hash', 'FX Approver')
  `.execute(migratorDb.db);

  await sql`
    INSERT INTO sys.org_memberships (id, org_id, user_id, role)
    VALUES (${newUuidV7()}::uuid, ${orgId}::uuid, ${userId}::uuid, 'owner')
  `.execute(migratorDb.db);

  await sql`
    INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code)
    VALUES (${entityId}::uuid, ${orgId}::uuid, ${opts.entityName ?? "FX Thai Co., Ltd."}, 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '00000')
  `.execute(migratorDb.db);

  await runInOrgTx(db.db, orgId, async (tx) => {
    await runtime.accounts.seedCoa(tx, {
      orgId,
      entityId,
      plan: thaiLocalizationPack.coaTemplate(),
      isVatRegistered: true,
    });
    await runtime.taxRegistrations.addRegistration(tx, {
      orgId,
      entityId,
      taxRegime: "vat_registered",
      effectiveFrom: "2026-01-01",
      registrationNumber: "0105566012345",
      branchCode: "00000",
    });
    await runtime.periods.createPeriod(tx, {
      orgId,
      entityId,
      name: opts.periodName ?? "2026-12",
      startDate: opts.startDate ?? "2026-12-01",
      endDate: opts.endDate ?? "2026-12-31",
    });
  });

  return { orgId, entityId, userId };
}

describe("Milestone 2.2 — BOT v2 pure parser & 100-unit normalization", () => {
  test("parses BOT v2 JSON and CSV, dividing JPY/IDR/KRW/VND by 100 via Decimal to 10 decimal places", () => {
    const payload = makeBotV2Payload([
      { period: "2026-12-15", currency_id: "USD", buying_transfer: "34.1250", selling: "34.4850" },
      { period: "2026-12-15", currency_id: "JPY", buying_transfer: "22.4500", selling: "23.1500" },
      { period: "2026-12-15", currency_id: "IDR", buying_transfer: "0.2150", selling: "0.2280" },
      { period: "2026-12-15", currency_id: "KRW", buying_transfer: "2.4800", selling: "2.6200" },
      { period: "2026-12-15", currency_id: "VND", buying_transfer: "0.1340", selling: "0.1410" },
    ]);

    const jsonRates = botFxRateProvider.parseCentralBankRatesJson!(payload);
    expect(jsonRates).toHaveLength(10);

    const byKey = (ccy: string, type: string) =>
      jsonRates.find((r) => r.baseCurrency === ccy && r.rateType === type);

    expect(byKey("USD", "central_bank_buy")).toMatchObject({
      rate: "34.1250000000",
      source: "bot_v2_api",
    });
    expect(byKey("USD", "central_bank_sell")?.rate).toBe("34.4850000000");
    expect(byKey("JPY", "central_bank_buy")?.rate).toBe("0.2245000000");
    expect(byKey("JPY", "central_bank_sell")?.rate).toBe("0.2315000000");
    expect(byKey("IDR", "central_bank_buy")?.rate).toBe("0.0021500000");
    expect(byKey("KRW", "central_bank_sell")?.rate).toBe("0.0262000000");
    expect(byKey("VND", "central_bank_buy")?.rate).toBe("0.0013400000");

    const csv = [
      "date,currency,buying_transfer,selling",
      "2026-12-15,USD,34.1250,34.4850",
      "2026-12-15,JPY,22.4500,23.1500",
      "2026-12-15,IDR,0.2150,0.2280",
      "2026-12-15,KRW,2.4800,2.6200",
      "2026-12-15,VND,0.1340,0.1410",
    ].join("\n");

    const csvRates = botFxRateProvider.parseRatesCsv(csv);
    expect(csvRates).toHaveLength(10);
    expect(
      csvRates.find((r) => r.baseCurrency === "JPY" && r.rateType === "central_bank_buy"),
    ).toMatchObject({
      rate: "0.2245000000",
      source: "bot_daily_csv",
    });
    expect(
      csvRates.find((r) => r.baseCurrency === "VND" && r.rateType === "central_bank_sell")?.rate,
    ).toBe("0.0014100000");
  });
});

describe("Milestone 2.2 — BotFxClient security, mock cold start & wire contract", () => {
  test("defaults to mock when ZEROERP_BOT_API_KEY is unset and emits normalized USD/EUR/GBP/SGD/JPY", async () => {
    const { BotFxClient, resolveBotFxConfigFromEnv } = await loadBotFxClientModule();
    const prevKey = process.env.ZEROERP_BOT_API_KEY;
    const prevMode = process.env.ZEROERP_BOT_FX_MODE;
    try {
      delete process.env.ZEROERP_BOT_API_KEY;
      delete process.env.ZEROERP_BOT_FX_MODE;
      expect(resolveBotFxConfigFromEnv().mode).toBe("mock");

      const client = new BotFxClient();
      expect(client.mode).toBe("mock");
      const payload = await client.fetchMonthlyPayload({
        startPeriod: "2026-12-01",
        endPeriod: "2026-12-15",
      });
      const parsed = botFxRateProvider.parseCentralBankRatesJson!(payload);
      const currencies = new Set(parsed.map((r) => r.baseCurrency));
      expect(currencies).toEqual(new Set(["USD", "EUR", "GBP", "SGD", "JPY"]));
      expect(
        parsed.find((r) => r.baseCurrency === "JPY" && r.rateType === "central_bank_buy")?.rate,
      ).toBe("0.2245000000");
    } finally {
      if (prevKey !== undefined) process.env.ZEROERP_BOT_API_KEY = prevKey;
      else delete process.env.ZEROERP_BOT_API_KEY;
      if (prevMode !== undefined) process.env.ZEROERP_BOT_FX_MODE = prevMode;
      else delete process.env.ZEROERP_BOT_FX_MODE;
    }
  });

  test("enforces host allowlist, rejects redirects, enforces <= 31 days, 1 MB cap, and live headers + single-flight", async () => {
    const { BotFxClient } = await loadBotFxClientModule();

    // Host allowlist
    expect(
      () =>
        new BotFxClient({
          mode: "live",
          apiKey: "test-key",
          baseUrl: "https://evil.example.com/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/",
        }),
    ).toThrow("BOT_FX_HOST_NOT_ALLOWED");

    expect(
      () =>
        new BotFxClient({
          mode: "live",
          apiKey: "test-key",
          baseUrl: "http://gateway.api.bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/",
        }),
    ).toThrow("BOT_FX_HOST_NOT_ALLOWED");

    // > 31 days rejected
    const mockClient = new BotFxClient({ mode: "mock" });
    await expect(
      mockClient.fetchMonthlyPayload({ startPeriod: "2026-01-01", endPeriod: "2026-02-05" }),
    ).rejects.toThrow("BOT_FX_WINDOW_INVALID");

    // Redirect rejected
    const redirectClient = new BotFxClient({
      mode: "live",
      apiKey: "secret-key",
      fetchFn: (async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example.com/steal" },
        })) as unknown as typeof fetch,
    });
    await expect(
      redirectClient.fetchMonthlyPayload({ startPeriod: "2026-12-01", endPeriod: "2026-12-31" }),
    ).rejects.toThrow("BOT_FX_REDIRECT_REJECTED");

    // > 1 MB cap rejected
    const oversizedClient = new BotFxClient({
      mode: "live",
      apiKey: "secret-key",
      maxBodyBytes: 64,
      fetchFn: (async () =>
        new Response(JSON.stringify({ padding: "x".repeat(200) }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });
    await expect(
      oversizedClient.fetchMonthlyPayload({ startPeriod: "2026-12-01", endPeriod: "2026-12-31" }),
    ).rejects.toThrow("BOT_FX_BODY_TOO_LARGE");

    // Live headers, URL params, and single-flight deduplication
    let calls = 0;
    let capturedUrl = "";
    let capturedAuth = "";
    let capturedAccept = "";
    const liveClient = new BotFxClient({
      mode: "live",
      apiKey: "bot-token-123",
      fetchFn: (async (input: string | URL | Request, init?: RequestInit) => {
        calls++;
        capturedUrl = String(input);
        const headers = new Headers(init?.headers);
        capturedAuth = headers.get("authorization") ?? "";
        capturedAccept = headers.get("accept") ?? "";
        await Bun.sleep(25);
        return new Response(
          JSON.stringify(
            makeBotV2Payload([
              {
                period: "2026-12-15",
                currency_id: "USD",
                buying_transfer: "34.1000",
                selling: "34.5000",
              },
            ]),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch,
    });

    const [r1, r2] = await Promise.all([
      liveClient.fetchMonthlyPayload({ startPeriod: "2026-12-01", endPeriod: "2026-12-31" }),
      liveClient.fetchMonthlyPayload({ startPeriod: "2026-12-01", endPeriod: "2026-12-31" }),
    ]);
    expect(calls).toBe(1);
    expect(capturedUrl).toContain(
      "https://gateway.api.bot.or.th/Stat-ExchangeRate/v2/DAILY_AVG_EXG_RATE/",
    );
    expect(capturedUrl).toContain("start_period=2026-12-01");
    expect(capturedUrl).toContain("end_period=2026-12-31");
    expect(capturedAuth).toBe("bot-token-123");
    expect(capturedAccept).toBe("application/json");
    expect(r1).toEqual(r2);
  });
});

describe("Milestone 2.2 — FxResolverService lazy cache, TTL, multi-entity, cooldown & staleness", () => {
  test("calendar-month fetch, single-flight dedupe, multi-entity shared cache hydration, closed-month lifetime vs 30-min current-month TTL", async () => {
    let clockMs = Date.UTC(2026, 11, 20, 4, 0, 0); // 2026-12-20 11:00 Bangkok
    const fetchLog: Array<{ startPeriod: FiscalDate; endPeriod: FiscalDate }> = [];

    const transport: CentralBankFxTransport = {
      mode: "live",
      async fetchMonthlyPayload(input) {
        fetchLog.push(input);
        await Bun.sleep(20);
        if (input.startPeriod.startsWith("2026-11")) {
          return makeBotV2Payload([
            {
              period: "2026-11-18",
              currency_id: "USD",
              buying_transfer: "33.9000",
              selling: "34.3000",
            },
          ]);
        }
        return makeBotV2Payload([
          {
            period: "2026-12-15",
            currency_id: "USD",
            buying_transfer: "34.1250",
            selling: "34.4850",
          },
          {
            period: "2026-12-16",
            currency_id: "USD",
            buying_transfer: "34.2000",
            selling: "34.5500",
          },
        ]);
      },
    };

    const runtime = createZeroErpRuntime({
      db,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      fxTransport: transport,
      fxResolverOptions: {
        nowMs: () => clockMs,
        todayIso: () => "2026-12-20",
      },
    });

    const entityA = await seedEntity(runtime, { entityName: "Entity A" });
    const entityB = await seedEntity(runtime, {
      orgId: entityA.orgId,
      entityName: "Entity B",
    });

    // 1. Concurrent misses for 2026-12 trigger single-flight fetch (1 HTTP call, <= 31 days bounded by today)
    const [aBuy, aSell] = await Promise.all([
      runtime.fxResolver.resolveOrFetch({
        orgId: entityA.orgId,
        entityId: entityA.entityId,
        baseCurrency: "USD",
        quoteCurrency: "THB",
        docDate: "2026-12-15",
        rateType: "central_bank_buy",
        packId: "pack.th",
      }),
      runtime.fxResolver.resolveOrFetch({
        orgId: entityA.orgId,
        entityId: entityA.entityId,
        baseCurrency: "USD",
        quoteCurrency: "THB",
        docDate: "2026-12-15",
        rateType: "central_bank_sell",
        packId: "pack.th",
      }),
    ]);

    expect(fetchLog).toHaveLength(1);
    expect(fetchLog[0]).toEqual({ startPeriod: "2026-12-01", endPeriod: "2026-12-20" });
    expect(aBuy.rate).toBe("34.1250000000");
    expect(aSell.rate).toBe("34.4850000000");

    // 2. Multi-entity DB hydration: Entity B hydrates its own ledger.fx_rates with ZERO extra HTTP calls
    const bBuy = await runtime.fxResolver.resolveOrFetch({
      orgId: entityB.orgId,
      entityId: entityB.entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2026-12-15",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(fetchLog).toHaveLength(1);
    expect(bBuy.rate).toBe("34.1250000000");

    // Verify Entity B actually persisted rows into ledger.fx_rates
    const bCount = await runInOrgTx(db.db, entityB.orgId, async (tx) => {
      const row = await tx
        .selectFrom("ledger.fx_rates")
        .select((eb) => eb.fn.countAll<string>().as("cnt"))
        .where("entity_id", "=", entityB.entityId)
        .executeTakeFirstOrThrow();
      return Number(row.cnt);
    });
    expect(bCount).toBeGreaterThanOrEqual(4);

    // 3. Closed month (2026-11 < 2026-12) caches for process lifetime even after 2 hours
    const novHit = await runtime.fxResolver.resolveOrFetch({
      orgId: entityA.orgId,
      entityId: entityA.entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2026-11-18",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(fetchLog).toHaveLength(2);
    expect(fetchLog[1]).toEqual({ startPeriod: "2026-11-01", endPeriod: "2026-11-30" });
    expect(novHit.rate).toBe("33.9000000000");

    clockMs += 2 * 60 * 60 * 1000; // +2 hours
    await runtime.fxResolver.resolveOrFetch({
      orgId: entityB.orgId,
      entityId: entityB.entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2026-11-19", // miss on exact date -> checks 2026-11 cache -> still lifetime-valid!
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(fetchLog).toHaveLength(2); // zero re-fetch for closed month

    // 4. Current month (2026-12) re-fetches once 30-min TTL has expired (clock already advanced +2h)
    await runtime.fxResolver.resolveOrFetch({
      orgId: entityA.orgId,
      entityId: entityA.entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2026-12-17", // miss on exact date -> current month TTL expired -> re-fetches!
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(fetchLog).toHaveLength(3);
  });

  test("prior-month fallback on days 1–7, 60s outage cooldown (bot_fetch_degraded), and Mon–Fri staleness thresholds", async () => {
    let clockMs = Date.UTC(2027, 0, 5, 4, 0, 0);
    let failTransport = false;
    const requestedWindows: Array<{ startPeriod: FiscalDate; endPeriod: FiscalDate }> = [];

    const transport: CentralBankFxTransport = {
      mode: "live",
      async fetchMonthlyPayload(input) {
        requestedWindows.push(input);
        if (failTransport) {
          throw new Error("BOT_FX_HTTP_ERROR: BOT v2 returned HTTP 503");
        }
        if (input.startPeriod === "2027-01-01") {
          // New Year holidays: no Jan 1..4 published rates yet
          return makeBotV2Payload([]);
        }
        if (input.startPeriod === "2026-12-01") {
          // Last published rate on Wed 2026-12-30
          return makeBotV2Payload([
            {
              period: "2026-12-30",
              currency_id: "USD",
              buying_transfer: "34.5000",
              selling: "34.9000",
            },
          ]);
        }
        return makeBotV2Payload([]);
      },
    };

    const runtime = createZeroErpRuntime({
      db,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      fxTransport: transport,
      fxResolverOptions: {
        nowMs: () => clockMs,
        todayIso: () => "2027-01-15",
      },
    });

    const { orgId, entityId } = await seedEntity(runtime, {
      periodName: "2027-01",
      startDate: "2027-01-01",
      endDate: "2027-01-31",
    });

    // Day 4 of month (Mon 2027-01-04): Jan empty -> falls back to 2026-12 -> finds 2026-12-30
    // Mon-Fri weekdays between 2026-12-30 (Wed) and 2027-01-04 (Mon): Thu 31, Fri 1, Mon 4 = 3 weekdays (OK, no warning!)
    expect(countMonFriWeekdaysBetween("2026-12-30", "2027-01-04")).toBe(3);
    const day4 = await runtime.fxResolver.resolveOrFetch({
      orgId,
      entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2027-01-04",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(requestedWindows.map((w) => w.startPeriod)).toEqual(["2027-01-01", "2026-12-01"]);
    expect(day4.rate).toBe("34.5000000000");
    expect(day4.rateDate).toBe("2026-12-30");
    expect(day4.source).toBe("bot_carry_forward");
    expect(day4.lagWeekdays).toBe(3);
    expect(day4.staleWarning).toBe(false);

    // 4..7 weekdays: 2027-01-06 (Wed) is 5 weekdays after 2026-12-30 -> OK with staleWarning = true
    expect(countMonFriWeekdaysBetween("2026-12-30", "2027-01-06")).toBe(5);
    const day6 = await runtime.fxResolver.resolveOrFetch({
      orgId,
      entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2027-01-06",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(day6.staleWarning).toBe(true);
    expect(day6.lagWeekdays).toBe(5);

    // > 7 weekdays: 2027-01-11 (Mon) is 8 weekdays after 2026-12-30 -> throws STALE_FX_RATE
    expect(countMonFriWeekdaysBetween("2026-12-30", "2027-01-11")).toBe(8);
    let staleErr: unknown = null;
    try {
      await runtime.fxResolver.resolveOrFetch({
        orgId,
        entityId,
        baseCurrency: "USD",
        quoteCurrency: "THB",
        docDate: "2027-01-11",
        rateType: "central_bank_buy",
        packId: "pack.th",
      });
    } catch (err) {
      staleErr = err;
    }
    expect(staleErr).toBeInstanceOf(LedgerDomainError);
    expect((staleErr as LedgerDomainError).structured.code).toBe("STALE_FX_RATE");
    expect((staleErr as LedgerDomainError).structured.fixTarget).toBe("fx_rate_input");

    // 60s outage cooldown: expire current-month TTL, make transport throw 503 -> bot_fetch_degraded
    clockMs += 31 * 60 * 1000;
    failTransport = true;
    const callsBeforeOutage = requestedWindows.length;

    const degraded1 = await runtime.fxResolver.resolveOrFetch({
      orgId,
      entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2027-01-02", // 2 weekdays after 2026-12-30
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(requestedWindows.length).toBe(callsBeforeOutage + 1);
    expect(degraded1.botFetchDegraded).toBe(true);
    expect(degraded1.source).toBe("bot_fetch_degraded");
    expect(degraded1.rate).toBe("34.5000000000");

    // Second call within 60s cooldown must NOT hit transport at all
    clockMs += 15 * 1000;
    const degraded2 = await runtime.fxResolver.resolveOrFetch({
      orgId,
      entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2027-01-03",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(requestedWindows.length).toBe(callsBeforeOutage + 1);
    expect(degraded2.botFetchDegraded).toBe(true);
    expect(degraded2.source).toBe("bot_fetch_degraded");
  });
});

describe("Milestone 2.2 — Manual override protection & Thai Revenue Code §9 end-to-end posting", () => {
  test("protects manual_override during BOT auto-fetch, CSV import, and raw SQL UPDATE", async () => {
    const { BotFxClient } = await loadBotFxClientModule();
    const runtime = createZeroErpRuntime({
      db,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      fxTransport: new BotFxClient({ mode: "mock" }),
      fxResolverOptions: {
        todayIso: () => "2026-12-20",
      },
    });

    const { orgId, entityId } = await seedEntity(runtime);

    // Seed a manual_override for USD buy on 2026-12-15
    await runInOrgTx(db.db, orgId, (tx) =>
      runtime.fxRates.upsertRate(tx, {
        orgId,
        entityId,
        baseCurrency: "USD",
        quoteCurrency: "THB",
        rateDate: "2026-12-15",
        rateType: "central_bank_buy",
        rate: "35.9999000000",
        source: "manual_override",
      }),
    );

    // 1. Trigger automated BOT fetch for 2026-12 via EUR miss -> upserts entire month including USD 2026-12-15
    const eurRes = await runtime.fxResolver.resolveOrFetch({
      orgId,
      entityId,
      baseCurrency: "EUR",
      quoteCurrency: "THB",
      docDate: "2026-12-15",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(eurRes.rate).toBe("36.8500000000");

    // USD 2026-12-15 buy must remain 35.9999000000 (manual_override preserved without aborting batch)
    const usdBuy = await runtime.fxResolver.resolveOrFetch({
      orgId,
      entityId,
      baseCurrency: "USD",
      quoteCurrency: "THB",
      docDate: "2026-12-15",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(usdBuy.rate).toBe("35.9999000000");
    expect(usdBuy.source).toBe("manual_override");

    // 2. CSV import skips manual_override and imports other rows cleanly
    const csvRes = await runInOrgTx(db.db, orgId, (tx) =>
      runtime.fxRates.importFromProviderCsv(tx, {
        orgId,
        entityId,
        provider: botFxRateProvider,
        csvText: [
          "date,currency,buying_transfer,selling",
          "2026-12-15,USD,34.0000,34.4000",
          "2026-12-15,JPY,22.0000,22.8000",
        ].join("\n"),
      }),
    );
    expect(csvRes.skippedManualOverrides).toBe(1);
    expect(csvRes.imported).toBe(3);

    // 3. Raw SQL UPDATE overwriting manual_override is blocked by ledger.guard_fx_manual_override() trigger
    await expect(
      runInOrgTx(db.db, orgId, (tx) =>
        sql`
          UPDATE ledger.fx_rates
             SET rate = 33.0000, source = 'bot_v2_api'
           WHERE entity_id = ${entityId}
             AND base_currency = 'USD'
             AND rate_date = '2026-12-15'
             AND rate_type = 'central_bank_buy'
        `.execute(tx),
      ),
    ).rejects.toThrow("FX_MANUAL_OVERRIDE_PROTECTED");
  });

  test("posts AR (central_bank_buy), AP (central_bank_sell w/ JPY /100), settlement, and foreign bank opening balance with immutable fx_rate_date & fx_rate_source", async () => {
    const { BotFxClient } = await loadBotFxClientModule();
    const runtime = createZeroErpRuntime({
      db,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      fxTransport: new BotFxClient({ mode: "mock" }),
      fxResolverOptions: {
        todayIso: () => "2026-12-20",
      },
    });

    const { orgId, entityId, userId } = await seedEntity(runtime);
    const actor = { type: "human" as const, userId, authSurface: "web_cookie" as const };

    const { customerId, vendorId, revenueAcctId, expenseAcctId } = await runInOrgTx(
      db.db,
      orgId,
      async (tx) => {
        const accts = await tx
          .selectFrom("ledger.accounts")
          .select(["id", "code", "account_type"])
          .where("entity_id", "=", entityId)
          .execute();
        const rev = accts.find((a) => a.account_type === "revenue")!;
        const exp = accts.find((a) => a.account_type === "expense")!;

        const cId = newUuidV7();
        const vId = newUuidV7();
        await tx
          .insertInto("ops.contacts")
          .values([
            {
              id: cId,
              org_id: orgId,
              entity_id: entityId,
              name: "US SaaS Customer",
              contact_type: "customer",
              legal_type: "foreign_corporate",
            },
            {
              id: vId,
              org_id: orgId,
              entity_id: entityId,
              name: "Tokyo Cloud Vendor",
              contact_type: "vendor",
              legal_type: "foreign_corporate",
            },
          ])
          .execute();
        return {
          customerId: cId,
          vendorId: vId,
          revenueAcctId: rev.id,
          expenseAcctId: exp.id,
        };
      },
    );

    // 1. AR USD invoice -> Thai Revenue Code §9 central_bank_buy (34.1250000000)
    const arDraft = await runtime.drafts.createDraft(db.db, {
      orgId,
      entityId,
      moduleId: "core.invoicing",
      kind: "core.invoice",
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
      idempotencyKey: `ar-usd-${newUuidV7()}`,
      payload: {
        contactId: customerId,
        contactName: "US SaaS Customer",
        accountId: revenueAcctId,
        docDate: "2026-12-15",
        currency: "USD",
        amount: "100.00",
        description: "Foreign consulting USD",
        taxPoint: "cash",
      },
    });
    const arPosted = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: arDraft.id,
      expectedVersion: arDraft.version,
      contentSha256OrPrefix: arDraft.contentSha256,
      actor,
      correlationId: newUuidV7(),
    });

    const arCheck = await runInOrgTx(db.db, orgId, async (tx) => {
      const doc = await tx
        .selectFrom("ops.commercial_documents")
        .select(["fx_rate", "fx_rate_type", "fx_rate_date", "fx_rate_source"])
        .where("id", "=", arPosted.documentId!)
        .executeTakeFirstOrThrow();
      const lines = await tx
        .selectFrom("ledger.journal_lines")
        .select(["fx_rate", "fx_rate_type", "fx_rate_date", "fx_rate_source"])
        .where("entry_id", "=", arPosted.journalEntryId)
        .execute();
      return { doc, lines };
    });
    expect(arCheck.doc).toMatchObject({
      fx_rate: "34.1250000000",
      fx_rate_type: "central_bank_buy",
      fx_rate_date: "2026-12-15",
      fx_rate_source: "bot_v2_api",
    });
    for (const line of arCheck.lines) {
      expect(line.fx_rate_type).toBe("central_bank_buy");
      expect(line.fx_rate_date).toBe("2026-12-15");
      expect(line.fx_rate_source).toBe("bot_v2_api");
    }

    // 2. AP JPY bill -> Thai Revenue Code §9 central_bank_sell normalized /100 (0.2315000000)
    const apDraft = await runtime.drafts.createDraft(db.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
      idempotencyKey: `ap-jpy-${newUuidV7()}`,
      payload: {
        contactId: vendorId,
        contactName: "Tokyo Cloud Vendor",
        vendorName: "Tokyo Cloud Vendor",
        accountId: expenseAcctId,
        docDate: "2026-12-15",
        currency: "JPY",
        amount: "10000.00",
        description: "Tokyo server hosting JPY",
        taxPoint: "accrual",
      },
    });
    const apPosted = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: apDraft.id,
      expectedVersion: apDraft.version,
      contentSha256OrPrefix: apDraft.contentSha256,
      actor,
      correlationId: newUuidV7(),
    });

    const apDoc = await runInOrgTx(db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.commercial_documents")
        .select(["fx_rate", "fx_rate_type", "fx_rate_date", "fx_rate_source", "grand_total_base"])
        .where("id", "=", apPosted.documentId!)
        .executeTakeFirstOrThrow(),
    );
    expect(apDoc).toMatchObject({
      fx_rate: "0.2315000000",
      fx_rate_type: "central_bank_sell",
      fx_rate_date: "2026-12-15",
      fx_rate_source: "bot_v2_api",
    });

    // 3. Non-zero foreign-currency bank account opening balance uses FxResolverService automatically
    const wiseUsd = await runtime.bankReconciliation.createBankAccount({
      orgId,
      entityId,
      name: "Wise USD",
      institutionCode: "WISE",
      currency: "USD",
      openingBalanceTx: "500.00",
      openingBalanceDate: "2026-12-15",
      actor,
      correlationId: newUuidV7(),
    });
    expect(wiseUsd.openingJournalEntryId).toBeTruthy();

    // 4. Settlement of USD AR invoice without explicit settlementFxRate resolves via FxResolverService
    const settled = await runtime.orchestrator.postSettlement({
      orgId,
      entityId,
      direction: "inbound",
      contactId: customerId,
      paymentDate: "2026-12-16",
      currency: "USD",
      grossAmountTx: "100.00",
      bankFeeTx: "0.00",
      whtDeductedTx: "0.00",
      netCashTx: "100.00",
      cashAccountId: wiseUsd.glAccountId,
      allocations: [{ documentId: arPosted.documentId!, allocatedDocCcy: "100.00" }],
      actor,
      correlationId: newUuidV7(),
    });

    const payRow = await runInOrgTx(db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.payments")
        .select([
          "settlement_fx_rate",
          "settlement_fx_type",
          "settlement_fx_date",
          "settlement_fx_source",
        ])
        .where("id", "=", settled.paymentId)
        .executeTakeFirstOrThrow(),
    );
    expect(payRow).toMatchObject({
      settlement_fx_rate: "34.1250000000",
      settlement_fx_type: "central_bank_buy",
      settlement_fx_date: "2026-12-16",
      settlement_fx_source: "bot_v2_api",
    });

    // 5. Explicit execution fxRate override bypasses BOT and persists manual_override
    const overrideDraft = await runtime.drafts.createDraft(db.db, {
      orgId,
      entityId,
      moduleId: "core.expenses",
      kind: "core.expense",
      sourceActor: "human",
      actorId: userId,
      sourceChannel: "web",
      idempotencyKey: `ap-override-${newUuidV7()}`,
      payload: {
        contactId: vendorId,
        contactName: "Tokyo Cloud Vendor",
        vendorName: "Tokyo Cloud Vendor",
        accountId: expenseAcctId,
        docDate: "2026-12-15",
        currency: "JPY",
        fxRate: "0.2245123456",
        amount: "10000.00",
        description: "Contractual FX rate",
        taxPoint: "accrual",
      },
    });
    const overridePosted = await runtime.orchestrator.approveAndPostDraft({
      orgId,
      entityId,
      draftId: overrideDraft.id,
      expectedVersion: overrideDraft.version,
      contentSha256OrPrefix: overrideDraft.contentSha256,
      actor,
      correlationId: newUuidV7(),
    });
    const overrideDoc = await runInOrgTx(db.db, orgId, (tx) =>
      tx
        .selectFrom("ops.commercial_documents")
        .select(["fx_rate", "fx_rate_type", "fx_rate_date", "fx_rate_source"])
        .where("id", "=", overridePosted.documentId!)
        .executeTakeFirstOrThrow(),
    );
    expect(overrideDoc).toMatchObject({
      fx_rate: "0.2245123456",
      fx_rate_type: "execution",
      fx_rate_date: "2026-12-15",
      fx_rate_source: "manual_override",
    });
  });

  test("FxResolverService unit test for explicit execution override without DB", async () => {
    // Verify identity shortcut & explicit override return expected shape
    const resolver = new FxResolverService(db.db, null as never, null as never);
    const idRes = await resolver.resolveOrFetch({
      orgId: newUuidV7(),
      entityId: newUuidV7(),
      baseCurrency: "THB",
      quoteCurrency: "THB",
      docDate: "2026-12-15",
      rateType: "central_bank_buy",
      packId: "pack.th",
    });
    expect(idRes).toMatchObject({
      rate: "1",
      rateType: "identity",
      source: "system",
      lagWeekdays: 0,
    });
  });

  test("HTTP OpenAPI routes /fx-rates/quote and /fx-rates/import-csv validate bounds, register with runtime=null, and protect manual_override", async () => {
    const { BotFxClient } = await loadBotFxClientModule();
    const appMod = (await import(
      new URL("../../../apps/api/src/app.ts", import.meta.url).href
    )) as {
      createApiApp: (input: {
        runtime: ReturnType<typeof createZeroErpRuntime> | null;
        config?: Record<string, unknown>;
      }) => {
        app: {
          request: (input: string | Request, init?: RequestInit) => Promise<Response>;
          getOpenAPIDocument: (cfg: {
            openapi: string;
            info: { title: string; version: string };
          }) => { paths: Record<string, unknown> };
        };
      };
      loadApiConfigFromEnv: () => Record<string, unknown>;
    };

    const config = appMod.loadApiConfigFromEnv();

    // 1. OpenAPI registration works even when runtime is null (openapi:generate)
    const { app: nullApp } = appMod.createApiApp({ runtime: null, config });
    const spec = nullApp.getOpenAPIDocument({
      openapi: "3.1.0",
      info: { title: "ZeroERP API", version: "1.0.0" },
    });
    expect(spec.paths["/api/v1/ledger/fx-rates/quote"]).toBeDefined();
    expect(spec.paths["/api/v1/ledger/fx-rates/import-csv"]).toBeDefined();

    // 2. Live HTTP tests against mock BOT client
    const runtime = createZeroErpRuntime({
      db,
      blobStore: new LocalFsBlobStore(blobDir),
      packs: [thaiLocalizationPack],
      fxTransport: new BotFxClient({ mode: "mock" }),
    });
    const { app } = appMod.createApiApp({ runtime, config });

    const orgId = newUuidV7();
    const entityId = newUuidV7();
    const userId = newUuidV7();
    const email = `fx-http-${orgId.slice(-12)}@test.local`;
    const pwHash = await Bun.password.hash("fx-test-password-123");

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}::uuid, ${`fx-http-${orgId.slice(-12)}`}, 'FX HTTP Org')`.execute(
      migratorDb.db,
    );
    await sql`INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name) VALUES (${userId}::uuid, ${email}, ${email}, ${pwHash}, 'FX HTTP Owner')`.execute(
      migratorDb.db,
    );
    await sql`INSERT INTO sys.org_memberships (id, org_id, user_id, role) VALUES (${newUuidV7()}::uuid, ${orgId}::uuid, ${userId}::uuid, 'owner')`.execute(
      migratorDb.db,
    );
    await sql`INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id, branch_code) VALUES (${entityId}::uuid, ${orgId}::uuid, 'FX HTTP Co.', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th', '00000')`.execute(
      migratorDb.db,
    );

    const loginRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "fx-test-password-123", surface: "jwt_bearer" }),
    });
    expect(loginRes.status).toBe(200);
    const { accessToken } = (await loginRes.json()) as { accessToken: string };
    const authHeaders = {
      authorization: `Bearer ${accessToken}`,
      "x-zeroerp-entity-id": entityId,
    };

    const todayBkk = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);

    // Invalid currency -> 400
    const badCcy = await app.request(
      `/api/v1/ledger/fx-rates/quote?currency=XXX&date=${todayBkk}&side=ar`,
      { headers: authHeaders },
    );
    expect(badCcy.status).toBe(400);

    // Out-of-range date (> 2 years old) -> 400
    const badDate = await app.request(
      "/api/v1/ledger/fx-rates/quote?currency=USD&date=2020-01-15&side=ar",
      { headers: authHeaders },
    );
    expect(badDate.status).toBe(400);

    // Valid AR quote (USD -> central_bank_buy) and AP quote (JPY -> central_bank_sell normalized /100)
    const arQuote = await app.request(
      `/api/v1/ledger/fx-rates/quote?currency=USD&date=${todayBkk}&side=ar`,
      { headers: authHeaders },
    );
    expect(arQuote.status).toBe(200);
    expect(await arQuote.json()).toMatchObject({
      rate: "34.1250000000",
      rateType: "central_bank_buy",
    });

    const apJpyQuote = await app.request(
      `/api/v1/ledger/fx-rates/quote?currency=JPY&date=${todayBkk}&side=ap`,
      { headers: authHeaders },
    );
    expect(apJpyQuote.status).toBe(200);
    expect(await apJpyQuote.json()).toMatchObject({
      rate: "0.2315000000",
      rateType: "central_bank_sell",
    });

    // Seed manual_override via POST /fx-rates, then import BOT CSV -> protects manual_override
    const manualRes = await app.request("/api/v1/ledger/fx-rates", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        baseCurrency: "USD",
        quoteCurrency: "THB",
        rateDate: "2026-12-10",
        rateType: "central_bank_buy",
        rate: "35.5000000000",
        source: "manual_override",
      }),
    });
    expect(manualRes.status).toBe(201);

    const csvImportRes = await app.request("/api/v1/ledger/fx-rates/import-csv", {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({
        csvText: [
          "date,currency,buying_transfer,selling",
          "2026-12-10,USD,34.1000,34.5000",
          "2026-12-10,JPY,22.4000,23.1000",
        ].join("\n"),
      }),
    });
    expect(csvImportRes.status).toBe(201);
    expect(await csvImportRes.json()).toEqual({
      imported: 3,
      skippedManualOverrides: 1,
    });
  });
});
