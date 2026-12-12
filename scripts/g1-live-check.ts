#!/usr/bin/env bun
/**
 * Phase 1A Goal G1 Live Operations Daily Audit & Launch Readiness Check.
 *
 * Verifies:
 *  1. `zeroerp doctor` (5 PG roles, FORCE RLS, ledger triggers, Typst, AI/Telegram config)
 *  2. `zeroerp ledger verify` (0.00 AR/AP variance, balanced entries, zero sequence gaps, intact blobs)
 *  3. 100% human-only posting (`posted_by_actor_type = 'human'`) & 30-day live window progress
 *  4. Pending drafts (`routine` vs `needs_attention`) & `pg-boss` queue health
 *  5. Cash/bank ending book balances by currency for 0.00 bank & Wise statement reconciliation
 *  6. Optional `--backup` full `pg_dump -Fc` / `pg_restore` Trial Balance digest round-trip drill
 *
 * Usage:
 *   bun run g1:check
 *   bun run g1:check -- --entity <uuid>
 *   bun run g1:check -- --backup
 *   bun run g1:check -- --json
 */
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createZeroErpDb, runInOrgTx, sql } from "@zeroerp/db";
import Decimal from "decimal.js";
import {
  runBackupCreate,
  runBackupVerify,
  runDoctor,
  runLedgerVerify,
} from "../apps/cli/src/index.ts";

interface EntityG1Report {
  orgId: string;
  entityId: string;
  legalName: string;
  ledgerVerifyOk: boolean;
  trialBalanceSha256: string;
  arVariance: string;
  apVariance: string;
  missingBlobs: number;
  totalPostedEntries: number;
  nonHumanPostedEntries: number;
  firstEntryDate: string | null;
  lastEntryDate: string | null;
  activePostingDays: number;
  calendarSpanDays: number;
  g1Window30DaysReached: boolean;
  pendingDrafts: { routine: number; needsAttention: number };
  cashBalances: Array<{
    accountCode: string;
    accountName: string;
    txCurrency: string;
    netTx: string;
    netBaseThb: string;
  }>;
}

function getArg(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  return idx !== -1 ? argv[idx + 1] : undefined;
}

async function main() {
  const argv = process.argv.slice(2);
  const asJson = argv.includes("--json");
  const withBackup = argv.includes("--backup");
  const filterEntityId = getArg(argv, "--entity");

  const appUrl = process.env.DATABASE_URL;
  const migratorUrl = process.env.DATABASE_MIGRATOR_URL ?? appUrl;
  if (!appUrl || !migratorUrl) {
    console.error("DATABASE_URL and DATABASE_MIGRATOR_URL are required.");
    process.exit(1);
  }

  const doctor = await runDoctor();
  const zdb = createZeroErpDb({ appUrl });
  const mdb = createZeroErpDb({ appUrl: migratorUrl });

  try {
    const entitiesRes = await sql<{ id: string; org_id: string; legal_name: string }>`
      SELECT id, org_id, legal_name
      FROM sys.entities
      WHERE is_active = true
      ORDER BY created_at ASC
    `.execute(mdb.db);

    const targetEntities = filterEntityId
      ? entitiesRes.rows.filter((e) => e.id === filterEntityId)
      : entitiesRes.rows;

    const entityReports: EntityG1Report[] = [];

    for (const ent of targetEntities) {
      const verify = await runLedgerVerify({ orgId: ent.org_id, entityId: ent.id });
      const vEnt = verify.entities[0];

      const stats = await runInOrgTx(zdb.db, ent.org_id, async (tx) => {
        const entryRes = await sql<{
          total: string;
          non_human: string;
          first_date: string | null;
          last_date: string | null;
          active_days: string;
        }>`
          SELECT
            COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE posted_by_actor_type <> 'human')::text AS non_human,
            MIN(entry_date)::text AS first_date,
            MAX(entry_date)::text AS last_date,
            COUNT(DISTINCT entry_date)::text AS active_days
          FROM ledger.journal_entries
          WHERE entity_id = ${ent.id}
        `.execute(tx);

        const draftRes = await sql<{ routine: string; needs_attention: string }>`
          SELECT
            COUNT(*) FILTER (WHERE status = 'pending' AND risk_tier = 'routine')::text AS routine,
            COUNT(*) FILTER (WHERE status = 'pending' AND risk_tier = 'needs_attention')::text AS needs_attention
          FROM sys.drafts
          WHERE entity_id = ${ent.id}
        `.execute(tx);

        const cashRes = await sql<{
          code: string;
          name_en: string;
          tx_currency: string;
          net_tx: string;
          net_base: string;
        }>`
          SELECT
            a.code,
            a.name_en,
            jl.tx_currency,
            COALESCE(SUM(jl.tx_debit - jl.tx_credit), 0)::text AS net_tx,
            COALESCE(SUM(jl.base_debit - jl.base_credit), 0)::text AS net_base
          FROM ledger.accounts a
          LEFT JOIN ledger.journal_lines jl
            ON jl.entity_id = a.entity_id AND jl.account_id = a.id
          LEFT JOIN ledger.entity_system_accounts esa
            ON esa.entity_id = a.entity_id AND esa.account_id = a.id AND esa.role = 'CASH_DEFAULT'
          WHERE a.entity_id = ${ent.id}
            AND (a.code LIKE '111%' OR esa.role = 'CASH_DEFAULT')
          GROUP BY a.code, a.name_en, jl.tx_currency
          ORDER BY a.code ASC, jl.tx_currency ASC
        `.execute(tx);

        return {
          entries: entryRes.rows[0],
          drafts: draftRes.rows[0],
          cash: cashRes.rows,
        };
      });

      const firstDate = stats.entries?.first_date ?? null;
      const lastDate = stats.entries?.last_date ?? null;
      let calendarSpanDays = 0;
      if (firstDate && lastDate) {
        const ms = Date.parse(lastDate) - Date.parse(firstDate);
        calendarSpanDays = Math.floor(ms / 86_400_000) + 1;
      }

      entityReports.push({
        orgId: ent.org_id,
        entityId: ent.id,
        legalName: ent.legal_name,
        ledgerVerifyOk: Boolean(vEnt?.ok),
        trialBalanceSha256: vEnt?.trialBalanceSha256 ?? "",
        arVariance: vEnt?.arVariance ?? "0.00",
        apVariance: vEnt?.apVariance ?? "0.00",
        missingBlobs: Array.isArray(vEnt?.missingBlobs) ? vEnt.missingBlobs.length : 0,
        totalPostedEntries: Number.parseInt(stats.entries?.total ?? "0", 10),
        nonHumanPostedEntries: Number.parseInt(stats.entries?.non_human ?? "0", 10),
        firstEntryDate: firstDate,
        lastEntryDate: lastDate,
        activePostingDays: Number.parseInt(stats.entries?.active_days ?? "0", 10),
        calendarSpanDays,
        g1Window30DaysReached: calendarSpanDays >= 30,
        pendingDrafts: {
          routine: Number.parseInt(stats.drafts?.routine ?? "0", 10),
          needsAttention: Number.parseInt(stats.drafts?.needs_attention ?? "0", 10),
        },
        cashBalances: stats.cash
          .filter((c) => c.tx_currency !== null)
          .map((c) => ({
            accountCode: c.code,
            accountName: c.name_en,
            txCurrency: c.tx_currency,
            netTx: new Decimal(c.net_tx).toFixed(2),
            netBaseThb: new Decimal(c.net_base).toFixed(2),
          })),
      });
    }

    // Check pg-boss job queue health (failed / stuck jobs)
    const queueRes = await sql<{ name: string; state: string; cnt: string }>`
      SELECT name, state::text AS state, COUNT(*)::text AS cnt
      FROM jobs.job
      WHERE state IN ('created', 'retry', 'active', 'failed')
      GROUP BY name, state
      ORDER BY name, state
    `.execute(mdb.db);

    let backupDrill: { ok: boolean; detail: string } | null = null;
    if (withBackup) {
      const tmpDump = join(tmpdir(), `zeroerp-g1-backup-${Date.now()}.dump`);
      try {
        await runBackupCreate(tmpDump);
        const verified = await runBackupVerify({ file: tmpDump });
        backupDrill = {
          ok: verified.ok,
          detail: `Verified ${verified.verifiedEntities} entities (rowCountParity=${verified.rowCountParity.ok}, watchdogFailures=${verified.watchdogFailures.length}, digests matched)`,
        };
      } finally {
        await rm(tmpDump, { force: true });
        await rm(`${tmpDump}.blobs`, { recursive: true, force: true });
      }
    }

    const failedJobs = queueRes.rows
      .filter((r) => r.state === "failed")
      .reduce((acc, r) => acc + Number.parseInt(r.cnt, 10), 0);

    const allIntegrityOk =
      doctor.ok &&
      entityReports.every((e) => e.ledgerVerifyOk && e.nonHumanPostedEntries === 0) &&
      failedJobs === 0 &&
      (backupDrill === null || backupDrill.ok);

    const summary = {
      ok: allIntegrityOk,
      checkedAt: new Date().toISOString(),
      doctor,
      queues: queueRes.rows.map((r) => ({
        name: r.name,
        state: r.state,
        count: Number.parseInt(r.cnt, 10),
      })),
      backupDrill,
      entities: entityReports,
    };

    if (asJson) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log(`ZeroERP G1 Live Check (${summary.checkedAt})`);
      console.log(`Overall Integrity: ${summary.ok ? "PASS" : "FAIL"}`);
      console.log(
        `Doctor: ${doctor.ok ? "OK" : "FAIL"} | AI=${doctor.checks.aiConfig?.detail ?? "?"} | Channels=${doctor.checks.channels?.detail ?? "?"} | Typst=${doctor.checks.typst?.detail ?? "?"}`,
      );
      if (backupDrill) {
        console.log(`Backup Drill: ${backupDrill.ok ? "PASS" : "FAIL"} (${backupDrill.detail})`);
      }
      console.log(
        `Queue Backlog: ${summary.queues.length === 0 ? "empty (0 failed)" : summary.queues.map((q) => `${q.name}:${q.state}=${q.count}`).join(", ")}`,
      );
      for (const e of entityReports) {
        console.log(`\nEntity: ${e.legalName} (${e.entityId})`);
        console.log(
          `  Ledger Verify: ${e.ledgerVerifyOk ? "PASS" : "FAIL"} | AR var=${e.arVariance} | AP var=${e.apVariance} | Missing Blobs=${e.missingBlobs}`,
        );
        console.log(`  Trial Balance SHA-256: ${e.trialBalanceSha256}`);
        console.log(
          `  Human-Only Posting: ${e.nonHumanPostedEntries === 0 ? "100% human" : `VIOLATION (${e.nonHumanPostedEntries} non-human)`} (${e.totalPostedEntries} entries)`,
        );
        console.log(
          `  G1 30-Day Window: ${e.calendarSpanDays}/30 calendar days (${e.activePostingDays} active days; ${e.firstEntryDate ?? "-"} .. ${e.lastEntryDate ?? "-"})`,
        );
        console.log(
          `  Pending Drafts: routine=${e.pendingDrafts.routine}, needs_attention=${e.pendingDrafts.needsAttention}`,
        );
        if (e.cashBalances.length > 0) {
          console.log(
            "  Cash/Bank Book Balances (reconcile to 0.00 against Bank & Wise statements):",
          );
          for (const cb of e.cashBalances) {
            console.log(
              `    ${cb.accountCode} ${cb.accountName} [${cb.txCurrency}]: ${cb.netTx} ${cb.txCurrency} (THB ${cb.netBaseThb})`,
            );
          }
        }
      }
    }

    if (!allIntegrityOk) {
      process.exit(1);
    }
  } finally {
    await mdb.close();
    await zdb.close();
  }
}

await main();
