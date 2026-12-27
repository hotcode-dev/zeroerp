import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newUuidV7, type UUIDv7 } from "@zeroerp/contracts";
import {
  createZeroErpDb,
  LocalFsBlobStore,
  runInOrgTx,
  runMigrations,
  sql,
  type ZeroErpDb,
} from "@zeroerp/db";
import { LedgerIntegrityAuditor } from "@zeroerp/ledger";
import { IntegrityWatchdogService, runSqlWatchdogInTx } from "../src/integrity-watchdog.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;

// CHAR(64) sha256 fixture for the posted-invoice entity's attachment.
const SHA_A = "a".repeat(64);

describe("IntegrityWatchdogService.verifyEntity (SQL-only core delegated to runSqlWatchdogInTx)", () => {
  let zdb: ZeroErpDb;
  let migratorDb: ZeroErpDb;
  const blobDir = join(tmpdir(), `zeroerp-watchdog-${Date.now()}`);
  const blobStore = new LocalFsBlobStore(blobDir);

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
  });

  afterAll(async () => {
    await migratorDb?.close();
    await zdb?.close();
    await rm(blobDir, { recursive: true, force: true });
  });

  async function seedOrgEntity(label: string): Promise<{ orgId: UUIDv7; entityId: UUIDv7 }> {
    const orgId = newUuidV7();
    const entityId = newUuidV7();
    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`wd-${label}-${orgId.slice(-8)}`}, ${`WD ${label}`})`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, ${`Entity ${label}`}, 'thai_co_ltd', 'UTC', 'THB', 2, 'pack.wd-test')
    `.execute(migratorDb.db);
    return { orgId, entityId };
  }

  /**
   * Entity with a posted 100.00 invoice (no ledger journal lines -> AR control 0),
   * an attachment whose blob is absent from the store, and a tax_invoice sequence
   * row (last_seq 2) with zero matching tax_documents -> guaranteed sequence gap.
   */
  async function seedInvoiceEntity(
    label: string,
  ): Promise<{ orgId: UUIDv7; entityId: UUIDv7; missingBlobKey: string }> {
    const { orgId, entityId } = await seedOrgEntity(label);
    const contactId = newUuidV7();
    const entryId = newUuidV7();
    const docId = newUuidV7();
    const missingBlobKey = `wd-missing/${label}`;

    await sql`
      INSERT INTO ops.contacts (id, org_id, entity_id, contact_type, legal_type, name)
      VALUES (${contactId}, ${orgId}, ${entityId}, 'customer', 'corporate', ${`WD Customer ${label}`})
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, '2026-12', '2026-12-01', '2026-12-31', 'open')
    `.execute(migratorDb.db);
    // Journal entry + balanced lines must share one transaction (same-xid append trigger),
    // and the deferred balance constraint requires >= 2 balanced lines at commit.
    await runInOrgTx(migratorDb.db, orgId, async (tx) => {
      const accountId = newUuidV7();
      await sql`
        INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
        VALUES (${accountId}, ${orgId}, ${entityId}, '1110', ${`WD Cash ${label}`}, 'asset', 'debit')
      `.execute(tx);
      await sql`
        INSERT INTO ledger.journal_entries (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
        VALUES (${entryId}, ${orgId}, ${entityId}, '2026-12-15', 'standard', 'pack.wd-test', 'test', ${newUuidV7()}, 'human', ${newUuidV7()}, ${`wd-${label}`})
      `.execute(tx);
      for (const side of ["debit", "credit"] as const) {
        await sql`
          INSERT INTO ledger.journal_lines (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_date, base_debit, base_credit)
          VALUES (
            ${newUuidV7()}, ${orgId}, ${entityId}, ${entryId}, ${accountId}, 'THB',
            ${side === "debit" ? "100.000000" : "0"}, ${side === "credit" ? "100.000000" : "0"},
            1, '2026-12-15',
            ${side === "debit" ? "100.000000" : "0"}, ${side === "credit" ? "100.000000" : "0"}
          )
        `.execute(tx);
      }
    });
    await sql`
      INSERT INTO ops.commercial_documents (
        id, org_id, entity_id, doc_type, doc_number, status, contact_id, issue_date, tax_date,
        currency, fx_rate, fx_rate_date, subtotal_tx, tax_total_tx, grand_total_tx,
        open_balance_tx, grand_total_base, open_balance_base, pack_id, pack_version,
        tax_regime, journal_entry_id, issuer_snapshot_jsonb, attachment_sha256
      ) VALUES (
        ${docId}, ${orgId}, ${entityId}, 'invoice', ${`WD-INV-${label}`}, 'posted', ${contactId}, '2026-12-15', '2026-12-15',
        'THB', 1, '2026-12-15', '100.000000', '0.000000', '100.000000',
        '100.000000', '100.000000', '100.000000', 'pack.wd-test', '1.0.0',
        'non_vat', ${entryId}, '{}'::jsonb, ${SHA_A}
      )
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ops.attachments (id, org_id, entity_id, sha256, blob_key, mime_type, byte_size, uploaded_by_actor)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, ${SHA_A}, ${missingBlobKey}, 'application/pdf', 1024, 'wd-test')
    `.execute(migratorDb.db);
    await sql`
      INSERT INTO ops.document_sequences (org_id, entity_id, branch_code, doc_type, period_key, last_seq)
      VALUES (${orgId}, ${entityId}, '00000', 'tax_invoice', '202612', 2)
    `.execute(migratorDb.db);

    return { orgId, entityId, missingBlobKey };
  }

  test("verifyEntity SQL-only fields are identical to runSqlWatchdogInTx (delegation parity)", async () => {
    const { orgId, entityId } = await seedInvoiceEntity("parity");
    const auditor = new LedgerIntegrityAuditor();
    const watchdog = new IntegrityWatchdogService(zdb.db, auditor, blobStore);

    const direct = await runInOrgTx(zdb.db, orgId, (tx) =>
      runSqlWatchdogInTx(tx, auditor, entityId),
    );
    const report = await watchdog.verifyEntity(orgId, entityId, { checkBlobs: false });

    // Delegation parity: every SQL-only field must match the shared helper exactly.
    expect(report.ledger).toEqual(direct.ledger);
    expect(report.arVariance).toBe(direct.arVariance);
    expect(report.apVariance).toBe(direct.apVariance);
    expect(report.sequenceGaps).toEqual(direct.sequenceGaps);
    expect(report.ok).toBe(direct.ok);

    // The delegated core still computes exact AR/AP parity + sequence gaps:
    // invoice open_balance_base 100.00 vs ledger AR control 0.00 -> AR variance 100.00.
    expect(report.arVariance).toBe("100.00");
    expect(report.apVariance).toBe("0.00");
    expect(report.sequenceGaps).toEqual([
      {
        docType: "tax_invoice",
        branchCode: "00000",
        periodKey: "202612",
        expected: 2,
        actualCount: 0,
      },
    ]);
    expect(report.ok).toBe(false);
  });

  test("missing blobs flip ok to false even when the SQL-only core is clean", async () => {
    const { orgId, entityId } = await seedOrgEntity("blob-missing");
    const missingBlobKey = "wd-missing/blob-missing";
    await sql`
      INSERT INTO ops.attachments (id, org_id, entity_id, sha256, blob_key, mime_type, byte_size, uploaded_by_actor)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, ${"b".repeat(64)}, ${missingBlobKey}, 'application/pdf', 1024, 'wd-test')
    `.execute(migratorDb.db);
    const watchdog = new IntegrityWatchdogService(zdb.db, new LedgerIntegrityAuditor(), blobStore);

    const report = await watchdog.verifyEntity(orgId, entityId);

    // SQL-only core is clean (no docs, no sequences, empty ledger).
    expect(report.ledger.ok).toBe(true);
    expect(report.arVariance).toBe("0.00");
    expect(report.apVariance).toBe("0.00");
    expect(report.sequenceGaps).toEqual([]);
    // ok must be recomputed to account for the missing blob.
    expect(report.missingBlobs).toEqual([missingBlobKey]);
    expect(report.ok).toBe(false);
  });

  test("checkBlobs false skips existence checks so a clean core keeps ok true", async () => {
    const { orgId, entityId } = await seedOrgEntity("blobs-off");
    await sql`
      INSERT INTO ops.attachments (id, org_id, entity_id, sha256, blob_key, mime_type, byte_size, uploaded_by_actor)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, ${"c".repeat(64)}, ${"wd-missing/blobs-off"}, 'application/pdf', 1024, 'wd-test')
    `.execute(migratorDb.db);
    const watchdog = new IntegrityWatchdogService(zdb.db, new LedgerIntegrityAuditor(), blobStore);

    const report = await watchdog.verifyEntity(orgId, entityId, { checkBlobs: false });

    expect(report.missingBlobs).toEqual([]);
    expect(report.ok).toBe(true);
  });

  test("periodDateRange collects only attachments of documents dated inside the range", async () => {
    const { orgId, entityId, missingBlobKey } = await seedInvoiceEntity("period");
    const watchdog = new IntegrityWatchdogService(zdb.db, new LedgerIntegrityAuditor(), blobStore);

    // Invoice issue_date 2026-12-15 is inside the range -> its attachment blob is checked.
    const inRange = await watchdog.verifyEntity(orgId, entityId, {
      periodDateRange: { from: "2026-12-01", to: "2026-12-31" },
    });
    expect(inRange.missingBlobs).toEqual([missingBlobKey]);

    // Same attachment is out of range -> no blob keys collected, nothing missing.
    const outOfRange = await watchdog.verifyEntity(orgId, entityId, {
      periodDateRange: { from: "2026-11-01", to: "2026-11-30" },
    });
    expect(outOfRange.missingBlobs).toEqual([]);
  });

  test("existing blob on a clean entity keeps the full report ok true", async () => {
    const { orgId, entityId } = await seedOrgEntity("blob-present");
    const put = await blobStore.put(orgId, entityId, new Uint8Array([1, 2, 3]), "application/pdf");
    await sql`
      INSERT INTO ops.attachments (id, org_id, entity_id, sha256, blob_key, mime_type, byte_size, uploaded_by_actor)
      VALUES (${newUuidV7()}, ${orgId}, ${entityId}, ${put.sha256}, ${put.blobKey}, 'application/pdf', ${put.byteSize}, 'wd-test')
    `.execute(migratorDb.db);
    const watchdog = new IntegrityWatchdogService(zdb.db, new LedgerIntegrityAuditor(), blobStore);

    const report = await watchdog.verifyEntity(orgId, entityId);

    expect(report.missingBlobs).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
