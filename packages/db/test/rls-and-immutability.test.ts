import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { newUuidV7 } from "@zeroerp/contracts";
import { sql } from "kysely";
import pg from "pg";
import { createZeroErpDb, type ZeroErpDb } from "../src/client.ts";
import { runMigrations } from "../src/migrator.ts";
import { seedDefaultOrgRoles } from "../src/rbac.ts";
import { runInOrgTx, withLedgerWriterRole } from "../src/tx.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;
const mcpUrl = process.env.DATABASE_MCP_URL!;
const workerUrl = process.env.DATABASE_WORKER_URL!;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

describe("PostgreSQL 5-role security, fail-closed RLS, immutability, and accounting invariants", () => {
  let zdb: ZeroErpDb;
  let migrator: pg.Client;

  // Test fixtures spanning 2 orgs and 2 entities inside Org A
  const orgA = newUuidV7();
  const orgB = newUuidV7();
  const entityA1 = newUuidV7();
  const entityA2 = newUuidV7();
  const entityB1 = newUuidV7();
  const userA = newUuidV7();
  const acctCashA1 = newUuidV7();
  const acctExpA1 = newUuidV7();
  const acctRoundA1 = newUuidV7();
  const acctCashA2 = newUuidV7();
  const periodOpenA1 = newUuidV7();
  const periodSoftA1 = newUuidV7();
  const periodLockedA1 = newUuidV7();
  const sessionToken = `sess-${newUuidV7()}`;
  const mcpKey = `mcp-${newUuidV7()}`;
  const tgExternalUser = `tg-${Date.now()}`;

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    zdb = createZeroErpDb({ appUrl, mcpUrl, workerUrl });
    migrator = new pg.Client({ connectionString: migratorUrl });
    await migrator.connect();

    await migrator.query(
      "INSERT INTO sys.orgs (id, slug, name) VALUES ($1, $2, 'Org A'), ($3, $4, 'Org B')",
      [orgA, `org-a-${orgA.slice(-12)}`, orgB, `org-b-${orgB.slice(-12)}`],
    );
    const email = `owner-${userA.slice(-12)}@test.local`;
    await migrator.query(
      `INSERT INTO sys.users (id, email, email_normalized, password_hash, display_name)
       VALUES ($1, $2, $2, 'hash', 'Owner A')`,
      [userA, email],
    );
    const roleIdsA = await seedDefaultOrgRoles(migrator, orgA);
    const memIdA = newUuidV7();
    await migrator.query(
      `INSERT INTO sys.org_memberships (id, org_id, user_id, is_active) VALUES ($1, $2, $3, true)`,
      [memIdA, orgA, userA],
    );
    await migrator.query(
      `INSERT INTO sys.org_membership_roles (id, org_id, membership_id, role_id, entity_id) VALUES ($1, $2, $3, $4, NULL)`,
      [newUuidV7(), orgA, memIdA, roleIdsA.owner],
    );
    await migrator.query(
      `INSERT INTO sys.entities (id, org_id, legal_name, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
       VALUES
         ($1, $4, 'Entity A1', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
         ($2, $4, 'Entity A2', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th'),
         ($3, $5, 'Entity B1', 'sole_proprietor', 'Asia/Bangkok', 'THB', 2, 'pack.th')`,
      [entityA1, entityA2, entityB1, orgA, orgB],
    );
    await migrator.query(
      `INSERT INTO sys.sessions (id, family_id, org_id, user_id, auth_surface, token_hash, expires_at)
       VALUES ($1, $1, $2, $3, 'web_cookie', $4, now() + interval '1 day')`,
      [newUuidV7(), orgA, userA, sha256(sessionToken)],
    );
    await migrator.query(
      `INSERT INTO sys.api_keys (id, org_id, entity_id, created_by_user_id, name, key_prefix, key_hash, actor_type, scopes)
       VALUES ($1, $2, $3, $4, 'MCP Key', 'zerp_', $5, 'agent_mcp', ARRAY['read','draft'])`,
      [newUuidV7(), orgA, entityA1, userA, sha256(mcpKey)],
    );
    await migrator.query(
      `INSERT INTO sys.chat_bindings (id, org_id, entity_id, user_id, channel, external_user_id)
       VALUES ($1, $2, $3, $4, 'telegram', $5)`,
      [newUuidV7(), orgA, entityA1, userA, tgExternalUser],
    );

    await migrator.query(
      `INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance)
       VALUES
         ($1, $5, $6, '1110', 'Cash', 'asset', 'debit'),
         ($2, $5, $6, '5210', 'Expense', 'expense', 'debit'),
         ($3, $5, $6, '5990', 'Rounding Variance', 'expense', 'debit'),
         ($4, $5, $7, '1110', 'Cash A2', 'asset', 'debit')`,
      [acctCashA1, acctExpA1, acctRoundA1, acctCashA2, orgA, entityA1, entityA2],
    );
    await migrator.query(
      `INSERT INTO ledger.entity_system_accounts (org_id, entity_id, role, account_id)
       VALUES ($1, $2, 'ROUNDING_VARIANCE', $3)`,
      [orgA, entityA1, acctRoundA1],
    );
    await migrator.query(
      `INSERT INTO ledger.fiscal_periods (id, org_id, entity_id, name, start_date, end_date, status)
       VALUES
         ($1, $4, $5, '2026-10', '2026-10-01', '2026-10-31', 'locked'),
         ($2, $4, $5, '2026-11', '2026-11-01', '2026-11-30', 'soft_closed'),
         ($3, $4, $5, '2026-12', '2026-12-01', '2026-12-31', 'open')`,
      [periodLockedA1, periodSoftA1, periodOpenA1, orgA, entityA1],
    );
  });

  afterAll(async () => {
    await migrator?.end();
    await zdb?.close();
  });

  test("fail-closed RLS returns 0 rows without app.current_org_id and blocks cross-org writes", async () => {
    const bareEntities = await sql`SELECT id FROM sys.entities`.execute(zdb.db);
    expect(bareEntities.rows).toHaveLength(0);

    const bareSessions = await sql`SELECT id FROM sys.sessions`.execute(zdb.db);
    expect(bareSessions.rows).toHaveLength(0);

    const orgAEntities = await runInOrgTx(zdb.db, orgA, async (tx) => {
      const r = await sql<{ id: string }>`SELECT id FROM sys.entities`.execute(tx);
      return r.rows.map((x) => x.id);
    });
    expect(orgAEntities).toContain(entityA1);
    expect(orgAEntities).toContain(entityA2);
    expect(orgAEntities).not.toContain(entityB1);

    // WITH CHECK rejects inserting Org B row inside Org A transaction
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await sql`
          INSERT INTO ops.contacts (id, org_id, entity_id, contact_type, legal_type, name)
          VALUES (${newUuidV7()}, ${orgB}, ${entityB1}, 'vendor', 'corporate', 'Cross Org')
        `.execute(tx);
      }),
    ).rejects.toThrow(/row-level security/i);
  });

  test("SECURITY DEFINER pre-auth resolvers work without app.current_org_id", async () => {
    const sess = await sql<{ org_id: string; user_id: string }>`
      SELECT org_id, user_id FROM sys.resolve_session(${sha256(sessionToken)})
    `.execute(zdb.db);
    expect(sess.rows[0]?.org_id).toBe(orgA);
    expect(sess.rows[0]?.user_id).toBe(userA);

    const key = await sql<{ entity_id: string; actor_type: string }>`
      SELECT entity_id, actor_type FROM sys.resolve_api_key(${sha256(mcpKey)})
    `.execute(zdb.db);
    expect(key.rows[0]?.entity_id).toBe(entityA1);
    expect(key.rows[0]?.actor_type).toBe("agent_mcp");

    const chat = await sql<{ entity_id: string; permissions: string[] }>`
      SELECT entity_id, permissions FROM sys.resolve_chat_binding('telegram', ${tgExternalUser})
    `.execute(zdb.db);
    expect(chat.rows[0]?.entity_id).toBe(entityA1);
    expect(chat.rows[0]?.permissions).toEqual(["*"]);
  });

  test("NOINHERIT blocks direct zeroerp_app ledger writes, while withLedgerWriterRole + RESET ROLE succeeds", async () => {
    // 1. Direct insert as zeroerp_app without SET LOCAL ROLE fails with permission denied
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES
            (${newUuidV7()}, ${orgA}, ${entityA1}, '2026-12-08', 'standard', 'core.expenses', 'PurchaseBillPosted', ${newUuidV7()}, 'human', ${userA}, 'trace-1')
        `.execute(tx);
      }),
    ).rejects.toThrow(/permission denied/i);

    // 2. Inside withLedgerWriterRole -> succeeds AND subsequent ops write succeeds because RESET ROLE ran
    const entryId = newUuidV7();
    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await withLedgerWriterRole(tx, async (ltx) => {
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES
            (${entryId}, ${orgA}, ${entityA1}, '2026-12-08', 'standard', 'core.expenses', 'PurchaseBillPosted', ${newUuidV7()}, 'human', ${userA}, 'trace-2')
        `.execute(ltx);

        await sql`
          INSERT INTO ledger.journal_lines
            (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
          VALUES
            (${newUuidV7()}, ${orgA}, ${entityA1}, ${entryId}, ${acctExpA1}, 'THB', '100.00', '0', '1', 'identity', 'system', '2026-12-08', '100.00', '0'),
            (${newUuidV7()}, ${orgA}, ${entityA1}, ${entryId}, ${acctCashA1}, 'THB', '0', '100.00', '1', 'identity', 'system', '2026-12-08', '0', '100.00')
        `.execute(ltx);
      });

      // Verify RESET ROLE restored zeroerp_app privileges for ops.* writes
      await sql`
        INSERT INTO ops.document_sequences (org_id, entity_id, branch_code, doc_type, period_key, last_seq, last_issued_doc_date)
        VALUES (${orgA}, ${entityA1}, '00000', 'bill', '2026-12', 1, '2026-12-08')
        ON CONFLICT (entity_id, branch_code, doc_type, period_key)
        DO UPDATE SET last_seq = ops.document_sequences.last_seq + 1
      `.execute(tx);
    });

    // 3. Immutability trigger blocks UPDATE and DELETE even as migrator
    await expect(
      migrator.query("UPDATE ledger.journal_entries SET trace_id = 'tampered' WHERE id = $1", [
        entryId,
      ]),
    ).rejects.toThrow(/LEDGER_IMMUTABLE_ENTRY/);

    await expect(
      migrator.query("DELETE FROM ledger.journal_lines WHERE entry_id = $1", [entryId]),
    ).rejects.toThrow(/LEDGER_IMMUTABLE_ENTRY/);

    // 4. Post-commit xid8 line-append guard rejects appending lines in a new TX
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          await sql`
            INSERT INTO ledger.journal_lines
              (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
            VALUES
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${entryId}, ${acctExpA1}, 'THB', '10.00', '0', '1', 'identity', 'system', '2026-12-08', '10.00', '0')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/LEDGER_POST_COMMIT_APPEND/);

    // 5. Double-reversal uniqueness blocks second reversal of same entry
    const rev1 = newUuidV7();
    const postReversal = (revId: string) =>
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, reverses_entry_id, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES
              (${revId}, ${orgA}, ${entityA1}, '2026-12-09', 'reversal', ${entryId}, 'core.expenses', 'EntryReversed', ${newUuidV7()}, 'human', ${userA}, 'rev')
          `.execute(ltx);
          await sql`
            INSERT INTO ledger.journal_lines
              (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
            VALUES
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${revId}, ${acctCashA1}, 'THB', '100.00', '0', '1', 'identity', 'system', '2026-12-09', '100.00', '0'),
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${revId}, ${acctExpA1}, 'THB', '0', '100.00', '1', 'identity', 'system', '2026-12-09', '0', '100.00')
          `.execute(ltx);
        });
      });

    await postReversal(rev1);
    await expect(postReversal(newUuidV7())).rejects.toThrow(
      /uq_ledger_journal_entries_reverses|unique/i,
    );
  });

  test("enforces deferred balance, >=2 lines, scale, FX revaluation adjustments, composite FKs, and fiscal period rules", async () => {
    // 1. Unbalanced entry rolls back at COMMIT
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          const eid = newUuidV7();
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES (${eid}, ${orgA}, ${entityA1}, '2026-12-08', 'standard', 'core.expenses', 'PurchaseBillPosted', ${newUuidV7()}, 'human', ${userA}, 'unbal')
          `.execute(ltx);
          await sql`
            INSERT INTO ledger.journal_lines
              (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
            VALUES
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctExpA1}, 'THB', '100.00', '0', '1', 'identity', 'system', '2026-12-08', '100.00', '0'),
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctCashA1}, 'THB', '0', '99.00', '1', 'identity', 'system', '2026-12-08', '0', '99.00')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/LEDGER_UNBALANCED_ENTRY/);

    // 2. Functional-currency scale violation (>2 decimal places for THB) fails
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          const eid = newUuidV7();
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES (${eid}, ${orgA}, ${entityA1}, '2026-12-08', 'standard', 'core.expenses', 'PurchaseBillPosted', ${newUuidV7()}, 'human', ${userA}, 'scale')
          `.execute(ltx);
          await sql`
            INSERT INTO ledger.journal_lines
              (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
            VALUES
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctExpA1}, 'THB', '10.001', '0', '1', 'identity', 'system', '2026-12-08', '10.001', '0'),
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctCashA1}, 'THB', '0', '10.001', '1', 'identity', 'system', '2026-12-08', '0', '10.001')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/LEDGER_FUNCTIONAL_SCALE_MISMATCH/);

    // 3. TAS 21 fx_revaluation with is_functional_adjustment = true & tx=0 succeeds!
    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await withLedgerWriterRole(tx, async (ltx) => {
        const eid = newUuidV7();
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES (${eid}, ${orgA}, ${entityA1}, '2026-12-31', 'fx_revaluation', 'core.ledger', 'PeriodFXRevaluationPosted', ${newUuidV7()}, 'human', ${userA}, 'reval')
        `.execute(ltx);
        await sql`
          INSERT INTO ledger.journal_lines
            (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit, is_functional_adjustment)
          VALUES
            (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctExpA1}, 'USD', '0', '0', '34.00', 'central_bank_buy', 'bot', '2026-12-31', '500.00', '0', true),
            (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctCashA1}, 'USD', '0', '0', '34.00', 'central_bank_buy', 'bot', '2026-12-31', '0', '500.00', true)
        `.execute(ltx);
      });
    });

    // 4. Composite FK rejects Entity A1 line referencing Entity A2 account
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          const eid = newUuidV7();
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES (${eid}, ${orgA}, ${entityA1}, '2026-12-08', 'standard', 'core.expenses', 'PurchaseBillPosted', ${newUuidV7()}, 'human', ${userA}, 'fk')
          `.execute(ltx);
          await sql`
            INSERT INTO ledger.journal_lines
              (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
            VALUES
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctCashA2}, 'THB', '10.00', '0', '1', 'identity', 'system', '2026-12-08', '10.00', '0'),
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctCashA1}, 'THB', '0', '10.00', '1', 'identity', 'system', '2026-12-08', '0', '10.00')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/foreign key/i);

    // 5. Fiscal period guards: missing period, locked period, soft_closed operational reject vs manual allow
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, '2025-01-15', 'standard', 'core.expenses', 'PurchaseBillPosted', ${newUuidV7()}, 'human', ${userA}, 'nf')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/LEDGER_PERIOD_NOT_FOUND/);

    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, '2026-10-15', 'standard', 'core.expenses', 'PurchaseBillPosted', ${newUuidV7()}, 'human', ${userA}, 'lk')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/LEDGER_PERIOD_LOCKED/);

    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, '2026-11-15', 'standard', 'core.invoicing', 'SalesInvoicePosted', ${newUuidV7()}, 'human', ${userA}, 'sc')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/LEDGER_PERIOD_SOFT_CLOSED/);

    // soft_closed permits CPA ManualJournalPosted
    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await withLedgerWriterRole(tx, async (ltx) => {
        const eid = newUuidV7();
        await sql`
          INSERT INTO ledger.journal_entries
            (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
          VALUES (${eid}, ${orgA}, ${entityA1}, '2026-11-30', 'standard', 'core.ledger', 'ManualJournalPosted', ${newUuidV7()}, 'human', ${userA}, 'cpa')
        `.execute(ltx);
        await sql`
          INSERT INTO ledger.journal_lines
            (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
          VALUES
            (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctExpA1}, 'THB', '50.00', '0', '1', 'identity', 'system', '2026-11-30', '50.00', '0'),
            (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctCashA1}, 'THB', '0', '50.00', '1', 'identity', 'system', '2026-11-30', '0', '50.00')
        `.execute(ltx);
      });
    });

    // zeroerp_app CAN update mutable ledger.accounts & fiscal_periods, but CANNOT unlock a locked period
    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await sql`UPDATE ledger.accounts SET name_en = 'Cash Updated' WHERE id = ${acctCashA1}`.execute(
        tx,
      );
    });
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await sql`UPDATE ledger.fiscal_periods SET status = 'open' WHERE id = ${periodLockedA1}`.execute(
          tx,
        );
      }),
    ).rejects.toThrow(/LEDGER_PERIOD_LOCKED/);

    // Overlapping ops.entity_tax_registrations fail GiST exclusion
    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await sql`
        INSERT INTO ops.entity_tax_registrations (id, org_id, entity_id, tax_regime, effective_from, effective_to)
        VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, 'non_vat', '2026-01-01', '2026-06-30')
      `.execute(tx);
    });
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await sql`
          INSERT INTO ops.entity_tax_registrations (id, org_id, entity_id, tax_regime, effective_from)
          VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, 'vat_registered', '2026-06-15')
        `.execute(tx);
      }),
    ).rejects.toThrow(/conflicting key value violates exclusion constraint/i);
  });

  test("zeroerp_mcp_ro_draft enforces entity_id RLS, blocks risk_tier tamper, and has zero ledger/ops write access", async () => {
    const mcpDb = zdb.mcpDb!;
    const draftId = newUuidV7();
    const revId = newUuidV7();

    // 1. MCP can stage a pending draft for bound entityA1
    await runInOrgTx(
      mcpDb,
      orgA,
      async (tx) => {
        await sql`
          INSERT INTO sys.drafts
            (id, org_id, entity_id, module_id, kind, status, risk_tier, warnings_jsonb, payload_jsonb, content_sha256, source_actor, source_channel)
          VALUES
            (${draftId}, ${orgA}, ${entityA1}, 'core.expenses', 'core.expense', 'pending', 'needs_attention',
             '[{"code":"LOW_CONFIDENCE","message":"low"}]'::jsonb, '{"amount":"100"}'::jsonb, ${sha256("p1")}, 'agent_mcp', 'mcp')
        `.execute(tx);

        await sql`
          INSERT INTO sys.draft_revisions
            (id, org_id, entity_id, draft_id, version, actor_type, actor_id, payload_jsonb, content_sha256)
          VALUES
            (${revId}, ${orgA}, ${entityA1}, ${draftId}, 1, 'agent_mcp', 'key-1', '{"amount":"100"}'::jsonb, ${sha256("p1")})
        `.execute(tx);
      },
      { entityId: entityA1 },
    );

    // 2. MCP CANNOT downgrade risk_tier or flip status to posted
    await expect(
      runInOrgTx(
        mcpDb,
        orgA,
        async (tx) => {
          await sql`UPDATE sys.drafts SET risk_tier = 'routine' WHERE id = ${draftId}`.execute(tx);
        },
        { entityId: entityA1 },
      ),
    ).rejects.toThrow(/MCP_DRAFT_FIELD_FORBIDDEN/);

    await expect(
      runInOrgTx(
        mcpDb,
        orgA,
        async (tx) => {
          await sql`UPDATE sys.drafts SET status = 'posted' WHERE id = ${draftId}`.execute(tx);
        },
        { entityId: entityA1 },
      ),
    ).rejects.toThrow(/MCP_DRAFT_FIELD_FORBIDDEN|row-level security/i);

    // 3. MCP CANNOT UPDATE append-only sys.draft_revisions
    await expect(
      runInOrgTx(
        mcpDb,
        orgA,
        async (tx) => {
          await sql`UPDATE sys.draft_revisions SET actor_id = 'spoof' WHERE id = ${revId}`.execute(
            tx,
          );
        },
        { entityId: entityA1 },
      ),
    ).rejects.toThrow(/permission denied/i);

    // 4. MCP bound to entityA2 CANNOT see entityA1 accounts or drafts within the same org
    const seenFromA2 = await runInOrgTx(
      mcpDb,
      orgA,
      async (tx) => {
        const accts = await sql<{ id: string }>`SELECT id FROM ledger.accounts`.execute(tx);
        const drafts = await sql<{ id: string }>`SELECT id FROM sys.drafts`.execute(tx);
        return { accts: accts.rows.map((r) => r.id), drafts: drafts.rows.map((r) => r.id) };
      },
      { entityId: entityA2 },
    );
    expect(seenFromA2.accts).toEqual([acctCashA2]);
    expect(seenFromA2.drafts).toEqual([]);

    // 5. MCP can create/archive/restore bound-entity master data, but CANNOT hard-delete,
    //    write cross-entity, or write ledger/commercial_documents.
    const mcpContactId = newUuidV7();
    await runInOrgTx(
      mcpDb,
      orgA,
      async (tx) => {
        await sql`
          INSERT INTO ops.contacts (id, org_id, entity_id, contact_type, legal_type, name)
          VALUES (${mcpContactId}, ${orgA}, ${entityA1}, 'vendor', 'corporate', 'MCP Vendor')
        `.execute(tx);
        await sql`UPDATE ops.contacts SET is_active = false WHERE id = ${mcpContactId}`.execute(tx);
        await sql`UPDATE ops.contacts SET is_active = true WHERE id = ${mcpContactId}`.execute(tx);
      },
      { entityId: entityA1 },
    );

    await expect(
      runInOrgTx(
        mcpDb,
        orgA,
        async (tx) => {
          await sql`DELETE FROM ops.contacts WHERE id = ${mcpContactId}`.execute(tx);
        },
        { entityId: entityA1 },
      ),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      runInOrgTx(
        mcpDb,
        orgA,
        async (tx) => {
          await sql`
            INSERT INTO ops.contacts (id, org_id, entity_id, contact_type, legal_type, name)
            VALUES (${newUuidV7()}, ${orgA}, ${entityA2}, 'vendor', 'corporate', 'Cross Entity')
          `.execute(tx);
        },
        { entityId: entityA1 },
      ),
    ).rejects.toThrow(/row-level security/i);

    await expect(
      runInOrgTx(
        mcpDb,
        orgA,
        async (tx) => {
          await sql`SET LOCAL ROLE zeroerp_ledger_writer`.execute(tx);
        },
        { entityId: entityA1 },
      ),
    ).rejects.toThrow(/permission denied/i);
  });

  test("module and bank tables fail closed; locked_currency & manual_override FX are protected", async () => {
    expect((await sql`SELECT module_id FROM sys.org_modules`.execute(zdb.db)).rows).toHaveLength(0);
    expect((await sql`SELECT id FROM ops.module_records`.execute(zdb.db)).rows).toHaveLength(0);

    // New Phase 2 bank tables enforce fail-closed FORCE RLS (0 rows without app.current_org_id)
    const bareBanks = await sql`SELECT id FROM ops.bank_accounts`.execute(zdb.db);
    expect(bareBanks.rows).toHaveLength(0);
    const bareLines = await sql`SELECT id FROM ops.bank_statement_lines`.execute(zdb.db);
    expect(bareLines.rows).toHaveLength(0);

    // locked_currency blocks wrong-currency journal lines under zeroerp_ledger_writer
    const usdBankAcct = newUuidV7();
    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await sql`
        INSERT INTO ledger.accounts (id, org_id, entity_id, code, name_en, account_type, normal_balance, locked_currency)
        VALUES (${usdBankAcct}, ${orgA}, ${entityA1}, '11102', 'Wise USD', 'asset', 'debit', 'USD')
      `.execute(tx);
    });

    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await withLedgerWriterRole(tx, async (ltx) => {
          const eid = newUuidV7();
          await sql`
            INSERT INTO ledger.journal_entries
              (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
            VALUES (${eid}, ${orgA}, ${entityA1}, '2026-12-08', 'standard', 'core.ledger', 'ManualJournalPosted', ${newUuidV7()}, 'human', ${userA}, 'locked-ccy')
          `.execute(ltx);
          await sql`
            INSERT INTO ledger.journal_lines
              (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
            VALUES
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${usdBankAcct}, 'THB', '100.00', '0', '1', 'identity', 'system', '2026-12-08', '100.00', '0'),
              (${newUuidV7()}, ${orgA}, ${entityA1}, ${eid}, ${acctCashA1}, 'THB', '0', '100.00', '1', 'identity', 'system', '2026-12-08', '0', '100.00')
          `.execute(ltx);
        });
      }),
    ).rejects.toThrow(/BANK_GL_CURRENCY_MISMATCH/);

    // manual_override FX rate trigger protects against automated overwrite
    const fxId = newUuidV7();
    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await sql`
        INSERT INTO ledger.fx_rates (id, org_id, entity_id, base_currency, quote_currency, rate_date, rate_type, rate, source)
        VALUES (${fxId}, ${orgA}, ${entityA1}, 'USD', 'THB', '2026-12-10', 'central_bank_buy', '34.5000000000', 'manual_override')
      `.execute(tx);
    });
    await expect(
      runInOrgTx(zdb.db, orgA, async (tx) => {
        await sql`
          UPDATE ledger.fx_rates SET rate = '35.0000000000', source = 'bot_v2_api' WHERE id = ${fxId}
        `.execute(tx);
      }),
    ).rejects.toThrow(/FX_MANUAL_OVERRIDE_PROTECTED/);
  });

  test("zeroerp_worker_ro_draft and zeroerp_mcp_ro_draft cannot write ledger.fx_rates, ledger.journal_entries, or ledger.journal_lines", async () => {
    const workerDb = zdb.workerDb!;
    const mcpDb = zdb.mcpDb!;

    for (const [roleLabel, dbConn, txOpts] of [
      ["worker", workerDb, undefined],
      ["mcp", mcpDb, { entityId: entityA1 }],
    ] as const) {
      await expect(
        runInOrgTx(
          dbConn,
          orgA,
          async (tx) => {
            await sql`
              INSERT INTO ledger.fx_rates (id, org_id, entity_id, base_currency, quote_currency, rate_date, rate_type, rate, source)
              VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, 'EUR', 'THB', '2026-12-11', 'central_bank_buy', '36.00', ${roleLabel})
            `.execute(tx);
          },
          txOpts,
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        runInOrgTx(
          dbConn,
          orgA,
          async (tx) => {
            await sql`
              INSERT INTO ledger.journal_entries
                (id, org_id, entity_id, entry_date, entry_type, source_module, source_type, source_event_id, posted_by_actor_type, posted_by_user_id, trace_id)
              VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, '2026-12-11', 'standard', 'core.ledger', 'ManualJournalPosted', ${newUuidV7()}, 'human', ${userA}, ${roleLabel})
            `.execute(tx);
          },
          txOpts,
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        runInOrgTx(
          dbConn,
          orgA,
          async (tx) => {
            await sql`
              INSERT INTO ledger.journal_lines
                (id, org_id, entity_id, entry_id, account_id, tx_currency, tx_debit, tx_credit, fx_rate, fx_rate_type, fx_rate_source, fx_rate_date, base_debit, base_credit)
              VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, ${newUuidV7()}, ${acctCashA1}, 'THB', '10.00', '0', '1', 'identity', 'system', '2026-12-11', '10.00', '0')
            `.execute(tx);
          },
          txOpts,
        ),
      ).rejects.toThrow(/permission denied/i);
    }

    await expect(
      runInOrgTx(workerDb, orgA, async (tx) => {
        await sql`SET LOCAL ROLE zeroerp_ledger_writer`.execute(tx);
      }),
    ).rejects.toThrow(/permission denied/i);

    await expect(
      runInOrgTx(workerDb, orgA, async (tx) => {
        await sql`
          INSERT INTO ops.contacts (id, org_id, entity_id, contact_type, legal_type, name)
          VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, 'vendor', 'corporate', 'Worker Fail')
        `.execute(tx);
      }),
    ).rejects.toThrow(/permission denied/i);

    // Worker CAN insert ops.attachments
    await runInOrgTx(workerDb, orgA, async (tx) => {
      const h = sha256(`worker-att-${Date.now()}`);
      await sql`
        INSERT INTO ops.attachments (id, org_id, entity_id, sha256, blob_key, mime_type, byte_size, uploaded_by_actor)
        VALUES (${newUuidV7()}, ${orgA}, ${entityA1}, ${h}, ${`${orgA}/${entityA1}/${h}`}, 'image/jpeg', 1234, 'system_worker')
      `.execute(tx);
    });
  });

  test("ops.connector_connections enforces FORCE RLS, p_mcp_entity, and SECURITY DEFINER webhook resolver", async () => {
    const connA1 = newUuidV7();
    const connA2 = newUuidV7();
    const connB1 = newUuidV7();

    await runInOrgTx(zdb.db, orgA, async (tx) => {
      await sql`
        INSERT INTO ops.connector_connections (id, org_id, entity_id, connector_id, display_name, status)
        VALUES
          (${connA1}, ${orgA}, ${entityA1}, 'connector.stripe', ${`Stripe A1 ${connA1.slice(-6)}`}, 'active'),
          (${connA2}, ${orgA}, ${entityA2}, 'connector.wise', ${`Wise A2 ${connA2.slice(-6)}`}, 'active')
      `.execute(tx);
    });

    await runInOrgTx(zdb.db, orgB, async (tx) => {
      await sql`
        INSERT INTO ops.connector_connections (id, org_id, entity_id, connector_id, display_name, status)
        VALUES (${connB1}, ${orgB}, ${entityB1}, 'connector.stripe', ${`Stripe B1 ${connB1.slice(-6)}`}, 'active')
      `.execute(tx);
    });

    // Bare query without app.current_org_id fails closed
    const bare = await sql`SELECT id FROM ops.connector_connections`.execute(zdb.db);
    expect(bare.rows).toHaveLength(0);

    // Org A sees A1 & A2, never B1
    const orgARows = await runInOrgTx(zdb.db, orgA, async (tx) => {
      const r = await sql<{ id: string }>`SELECT id FROM ops.connector_connections`.execute(tx);
      return r.rows.map((x) => x.id);
    });
    expect(orgARows).toContain(connA1);
    expect(orgARows).toContain(connA2);
    expect(orgARows).not.toContain(connB1);

    // MCP role with entityA1 binding sees ONLY connA1 (p_mcp_entity restrictive policy)
    const mcpDb = zdb.mcpDb!;
    const mcpRows = await runInOrgTx(
      mcpDb,
      orgA,
      async (tx) => {
        const r = await sql<{ id: string }>`SELECT id FROM ops.connector_connections`.execute(tx);
        return r.rows.map((x) => x.id);
      },
      { entityId: entityA1 },
    );
    expect(mcpRows).toContain(connA1);
    expect(mcpRows).not.toContain(connA2);
    expect(mcpRows).not.toContain(connB1);

    // SECURITY DEFINER resolver resolves active connection pre-auth without app.current_org_id
    const resolved = await sql<{ id: string; org_id: string; entity_id: string }>`
      SELECT id, org_id, entity_id FROM ops.resolve_connector_connection('connector.stripe', ${connA1}::uuid)
    `.execute(zdb.db);
    expect(resolved.rows).toHaveLength(1);
    expect(resolved.rows[0]?.org_id).toBe(orgA);
    expect(resolved.rows[0]?.entity_id).toBe(entityA1);
  });
});
