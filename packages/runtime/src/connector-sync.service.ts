import { createHash } from "node:crypto";
import { type FiscalDate, newUuidV7, type UUIDv7 } from "@zeroerp/contracts";
import type { ExternalConnector, NormalizedConnectorEvent } from "@zeroerp/contracts/server";
import type { BankAccountsService, ExternalEventService, ParsedStatementRow } from "@zeroerp/core";
import { type DbTx, runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import type { ModuleRegistry } from "./module-registry.ts";

export const CONNECTOR_ENV_VAR_REGEX = /^ZEROERP_CONN_[A-Z0-9_]+$/;

export class ConnectorSyncError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  constructor(code: string, message: string, httpStatus = 422) {
    super(message);
    this.name = "ConnectorSyncError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export interface ConnectorConnectionView {
  id: string;
  orgId: string;
  entityId: string;
  connectorId: string;
  displayName: string;
  bankAccountId: string | null;
  status: "active" | "paused" | "error";
  config: Record<string, unknown>;
  cursor: Record<string, unknown>;
  lastSyncStatus: string | null;
  lastSyncCounts: Record<string, unknown>;
  lastSyncedAt: string | null;
  lastError: string | null;
}

export interface ConnectorSyncResult {
  fetched: number;
  inserted: number;
  statementLinesCreated: number;
  skippedLockedPeriod: number;
  warnings: string[];
}

export function computeConnectorLineFingerprint(
  bankAccountId: string,
  provider: string,
  externalEventId: string,
): string {
  return createHash("sha256")
    .update(`connector|${bankAccountId}|${provider}|${externalEventId}`)
    .digest("hex");
}

export function validateConnectorConfigEnvVars(config: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(config)) {
    if (k.endsWith("EnvVar") && typeof v === "string" && v.length > 0) {
      if (!CONNECTOR_ENV_VAR_REGEX.test(v)) {
        throw new ConnectorSyncError(
          "CONNECTOR_ENV_VAR_FORBIDDEN",
          `Config key '${k}' value '${v}' must match ${CONNECTOR_ENV_VAR_REGEX.source}`,
          400,
        );
      }
    }
  }
}

function resolveSecretsFromConfig(
  provider: string,
  config: Record<string, unknown>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  validateConnectorConfigEnvVars(config);
  const upper = provider.toUpperCase().replace(/[^A-Z0-9]/g, "_");
  const defaults: Record<string, string> = {
    apiKey: `ZEROERP_CONN_${upper}_API_KEY`,
    webhookSecret: `ZEROERP_CONN_${upper}_WEBHOOK_SECRET`,
  };
  const secrets: Record<string, string> = {};
  for (const [secretKey, defaultEnv] of Object.entries(defaults)) {
    const customEnv = config[`${secretKey}EnvVar`];
    const envName = typeof customEnv === "string" && customEnv.length > 0 ? customEnv : defaultEnv;
    if (!CONNECTOR_ENV_VAR_REGEX.test(envName)) {
      throw new ConnectorSyncError(
        "CONNECTOR_ENV_VAR_FORBIDDEN",
        `Env var '${envName}' does not match ${CONNECTOR_ENV_VAR_REGEX.source}`,
        400,
      );
    }
    const val = env[envName];
    if (typeof val === "string" && val.length > 0) {
      secrets[secretKey] = val;
    }
  }
  return secrets;
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

export class ConnectorSyncService {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly moduleRegistry: ModuleRegistry,
    private readonly externalEvents: ExternalEventService,
    private readonly bankAccounts: BankAccountsService,
  ) {}

  getConnector(connectorId: string): ExternalConnector | undefined {
    const mod = this.moduleRegistry.getAllModules().find((m) => m.id === connectorId);
    if (!mod || mod.kind !== "connector") return undefined;
    return mod as ExternalConnector;
  }

  listAvailableConnectors(): Array<{ id: string; provider: string; version: string }> {
    return this.moduleRegistry
      .getAllModules()
      .filter((m): m is ExternalConnector => m.kind === "connector")
      .map((c) => ({ id: c.id, provider: c.provider, version: c.version }));
  }

  async listConnections(orgId: UUIDv7, entityId: UUIDv7): Promise<ConnectorConnectionView[]> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const rows = await tx
        .selectFrom("ops.connector_connections")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("deleted_at", "is", null)
        .orderBy("created_at", "asc")
        .execute();
      return rows.map((r) => this.toView(r));
    });
  }

  async createConnection(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    connectorId: string;
    displayName: string;
    bankAccountId?: UUIDv7 | null;
    config?: Record<string, unknown>;
  }): Promise<ConnectorConnectionView> {
    const connector = this.getConnector(input.connectorId);
    if (!connector) {
      throw new ConnectorSyncError(
        "CONNECTOR_NOT_FOUND",
        `Unknown connector '${input.connectorId}'.`,
        400,
      );
    }
    const config = input.config ?? {};
    validateConnectorConfigEnvVars(config);
    if (connector.configSchema) {
      connector.configSchema.parse(config);
    }

    return runInOrgTx(this.db, input.orgId, async (tx) => {
      if (input.bankAccountId) {
        const acct = await this.bankAccounts.getBankAccount(
          tx,
          input.entityId,
          input.bankAccountId,
        );
        if (!acct) {
          throw new ConnectorSyncError(
            "BANK_ACCOUNT_NOT_FOUND",
            `Bank account '${input.bankAccountId}' not found for entity.`,
            400,
          );
        }
      }

      const id = newUuidV7();
      const row = await tx
        .insertInto("ops.connector_connections")
        .values({
          id,
          org_id: input.orgId,
          entity_id: input.entityId,
          connector_id: input.connectorId,
          display_name: input.displayName,
          bank_account_id: input.bankAccountId ?? null,
          status: "active",
          config_jsonb: JSON.stringify(config),
          cursor_jsonb: JSON.stringify({}),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return this.toView(row);
    });
  }

  async updateConnection(
    orgId: UUIDv7,
    entityId: UUIDv7,
    connectionId: UUIDv7,
    patch: {
      displayName?: string;
      bankAccountId?: UUIDv7 | null;
      status?: "active" | "paused";
      config?: Record<string, unknown>;
    },
  ): Promise<ConnectorConnectionView | undefined> {
    if (patch.config) {
      validateConnectorConfigEnvVars(patch.config);
    }
    return runInOrgTx(this.db, orgId, async (tx) => {
      const existing = await tx
        .selectFrom("ops.connector_connections")
        .selectAll()
        .where("entity_id", "=", entityId)
        .where("id", "=", connectionId)
        .where("deleted_at", "is", null)
        .executeTakeFirst();
      if (!existing) return undefined;

      if (patch.bankAccountId) {
        const acct = await this.bankAccounts.getBankAccount(tx, entityId, patch.bankAccountId);
        if (!acct) {
          throw new ConnectorSyncError("BANK_ACCOUNT_NOT_FOUND", "Bank account not found.", 400);
        }
      }

      const updateValues: Record<string, unknown> = { updated_at: new Date() };
      if (patch.displayName !== undefined) updateValues.display_name = patch.displayName;
      if (patch.bankAccountId !== undefined) updateValues.bank_account_id = patch.bankAccountId;
      if (patch.status !== undefined) updateValues.status = patch.status;
      if (patch.config !== undefined) updateValues.config_jsonb = JSON.stringify(patch.config);

      const updated = await tx
        .updateTable("ops.connector_connections")
        .set(updateValues)
        .where("entity_id", "=", entityId)
        .where("id", "=", connectionId)
        .returningAll()
        .executeTakeFirstOrThrow();
      return this.toView(updated);
    });
  }

  async softDeleteConnection(
    orgId: UUIDv7,
    entityId: UUIDv7,
    connectionId: UUIDv7,
  ): Promise<boolean> {
    return runInOrgTx(this.db, orgId, async (tx) => {
      const updated = await tx
        .updateTable("ops.connector_connections")
        .set({ deleted_at: new Date(), status: "paused", updated_at: new Date() })
        .where("entity_id", "=", entityId)
        .where("id", "=", connectionId)
        .where("deleted_at", "is", null)
        .returning("id")
        .executeTakeFirst();
      return Boolean(updated);
    });
  }

  async syncConnection(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    connectionId: UUIDv7;
    userId?: UUIDv7 | null;
    sinceDate?: FiscalDate;
    maxPages?: number;
  }): Promise<ConnectorSyncResult> {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${input.connectionId}))`.execute(tx);

      const conn = await tx
        .selectFrom("ops.connector_connections")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.connectionId)
        .where("deleted_at", "is", null)
        .executeTakeFirst();
      if (!conn) {
        throw new ConnectorSyncError(
          "CONNECTOR_CONNECTION_NOT_FOUND",
          "Connection not found.",
          404,
        );
      }

      const connector = this.getConnector(conn.connector_id);
      if (!connector?.pullEvents) {
        throw new ConnectorSyncError(
          "CONNECTOR_PULL_UNSUPPORTED",
          `Connector '${conn.connector_id}' does not support pull sync.`,
          422,
        );
      }

      const config = parseJsonObject(conn.config_jsonb);
      const cursor = parseJsonObject(conn.cursor_jsonb);
      const secrets = resolveSecretsFromConfig(connector.provider, config);

      let pulled: Awaited<ReturnType<NonNullable<ExternalConnector["pullEvents"]>>>;
      try {
        pulled = await connector.pullEvents({
          config,
          secrets,
          cursor,
          ...(input.sinceDate ? { sinceDate: input.sinceDate } : {}),
          ...(input.maxPages ? { maxPages: input.maxPages } : {}),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await tx
          .updateTable("ops.connector_connections")
          .set({
            last_sync_status: "failed",
            last_error: msg.slice(0, 500),
            updated_at: new Date(),
          })
          .where("id", "=", conn.id)
          .execute();
        throw new ConnectorSyncError("CONNECTOR_UPSTREAM_FAILED", msg, 502);
      }

      const res = await this.ingestEventsInTx(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        provider: connector.provider,
        bankAccountId: conn.bank_account_id,
        events: pulled.events,
        userId: input.userId ?? null,
      });

      await tx
        .updateTable("ops.connector_connections")
        .set({
          cursor_jsonb: JSON.stringify(pulled.nextCursor),
          last_sync_status: "succeeded",
          last_sync_counts_jsonb: JSON.stringify(res),
          last_synced_at: new Date(),
          last_error: null,
          updated_at: new Date(),
        })
        .where("id", "=", conn.id)
        .execute();

      return res;
    });
  }

  async handleWebhook(input: {
    connectorId: string;
    connectionId: string;
    req: Request;
    rawBody: ArrayBuffer;
  }): Promise<ConnectorSyncResult> {
    const connector = this.getConnector(input.connectorId);
    if (!connector?.verifyWebhook || !connector.parseWebhookEvent) {
      throw new ConnectorSyncError(
        "CONNECTOR_WEBHOOK_UNSUPPORTED",
        `Connector '${input.connectorId}' does not support webhooks.`,
        404,
      );
    }

    const resolved = await sql<{
      id: string;
      org_id: string;
      entity_id: string;
      bank_account_id: string | null;
      status: string;
      config_jsonb: unknown;
    }>`
      SELECT id, org_id, entity_id, bank_account_id, status, config_jsonb
      FROM ops.resolve_connector_connection(${input.connectorId}, ${input.connectionId}::uuid)
    `.execute(this.db);

    const conn = resolved.rows[0];
    if (!conn) {
      throw new ConnectorSyncError(
        "CONNECTOR_CONNECTION_NOT_FOUND",
        "Active connection not found.",
        404,
      );
    }

    const config = parseJsonObject(conn.config_jsonb);
    const secrets = resolveSecretsFromConfig(connector.provider, config);
    const verified = await connector.verifyWebhook(input.req, input.rawBody, secrets);
    if (!verified) {
      throw new ConnectorSyncError("INVALID_WEBHOOK_SIGNATURE", "Invalid webhook signature.", 401);
    }

    const rawText = new TextDecoder("utf-8").decode(input.rawBody);
    const events = connector.parseWebhookEvent(rawText);

    return runInOrgTx(this.db, conn.org_id, async (tx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${conn.id}))`.execute(tx);
      const res = await this.ingestEventsInTx(tx, {
        orgId: conn.org_id,
        entityId: conn.entity_id,
        provider: connector.provider,
        bankAccountId: conn.bank_account_id,
        events,
        userId: null,
      });
      await tx
        .updateTable("ops.connector_connections")
        .set({
          last_sync_status: "succeeded",
          last_sync_counts_jsonb: JSON.stringify(res),
          last_synced_at: new Date(),
          last_error: null,
          updated_at: new Date(),
        })
        .where("id", "=", conn.id)
        .execute();
      return res;
    });
  }

  private async ingestEventsInTx(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      provider: string;
      bankAccountId: string | null;
      events: readonly NormalizedConnectorEvent[];
      userId: string | null;
    },
  ): Promise<ConnectorSyncResult> {
    let inserted = 0;
    let statementLinesCreated = 0;
    let skippedLockedPeriod = 0;
    const warnings: string[] = [];

    for (const ev of input.events) {
      const rec = await this.externalEvents.recordEvent(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        provider: input.provider,
        externalEventId: ev.externalEventId,
        eventDate: ev.eventDate,
        amountTx: ev.amountTx,
        currency: ev.currency,
        rawPayload: ev.rawPayload,
      });
      if (rec.inserted) inserted += 1;
    }

    if (input.bankAccountId && input.events.length > 0) {
      const dates = input.events.map((e) => e.eventDate).sort();
      const minDate = dates[0]!;
      const maxDate = dates[dates.length - 1]!;

      const periodsRes = await sql<{
        start_date: string;
        end_date: string;
        status: string;
      }>`
        SELECT start_date::text, end_date::text, status
        FROM ledger.fiscal_periods
        WHERE entity_id = ${input.entityId}::uuid
          AND start_date <= ${maxDate}::date
          AND end_date >= ${minDate}::date
        FOR SHARE
      `.execute(tx);

      const eligible: ParsedStatementRow[] = [];
      for (let i = 0; i < input.events.length; i++) {
        const ev = input.events[i]!;
        const locked = periodsRes.rows.find(
          (p) =>
            p.status === "locked" && ev.eventDate >= p.start_date && ev.eventDate <= p.end_date,
        );
        if (locked) {
          skippedLockedPeriod += 1;
          warnings.push(
            `Skipped event ${ev.externalEventId} dated ${ev.eventDate} (fiscal period is locked).`,
          );
          continue;
        }
        eligible.push({
          rowNo: eligible.length + 1,
          txnDate: ev.eventDate,
          valueDate: null,
          description: ev.description,
          reference: ev.reference ?? ev.externalEventId,
          signedAmountTx: ev.amountTx,
          runningBalanceTx: null,
          currency: ev.currency,
          lineFingerprint: computeConnectorLineFingerprint(
            input.bankAccountId,
            input.provider,
            ev.externalEventId,
          ),
          rawRow: {
            externalEventId: ev.externalEventId,
            provider: input.provider,
            amountTx: ev.amountTx,
            currency: ev.currency,
          },
        });
      }

      if (eligible.length > 0) {
        const batchSha = createHash("sha256")
          .update(
            `${input.provider}|${newUuidV7()}|${eligible.map((r) => r.lineFingerprint).join(",")}`,
          )
          .digest("hex");
        const createdImport = await this.bankAccounts.createImport(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          bankAccountId: input.bankAccountId,
          sourceFormat: "connector",
          presetUsed: `connector:${input.provider}`,
          originalFilename: `${input.provider}-sync-${new Date().toISOString().slice(0, 10)}.json`,
          fileSha256: batchSha,
          periodStart: eligible[0]!.txnDate,
          periodEnd: eligible[eligible.length - 1]!.txnDate,
          rowCount: eligible.length,
          importedByUserId: input.userId,
        });
        const ins = await this.bankAccounts.insertStatementLines(tx, {
          orgId: input.orgId,
          entityId: input.entityId,
          bankAccountId: input.bankAccountId,
          importId: createdImport.id,
          rows: eligible,
        });
        statementLinesCreated = ins.importedCount;
      }
    }

    return {
      fetched: input.events.length,
      inserted,
      statementLinesCreated,
      skippedLockedPeriod,
      warnings,
    };
  }

  private toView(r: {
    id: string;
    org_id: string;
    entity_id: string;
    connector_id: string;
    display_name: string;
    bank_account_id: string | null;
    status: string;
    config_jsonb: unknown;
    cursor_jsonb: unknown;
    last_sync_status: string | null;
    last_sync_counts_jsonb: unknown;
    last_synced_at: Date | null;
    last_error: string | null;
  }): ConnectorConnectionView {
    return {
      id: r.id,
      orgId: r.org_id,
      entityId: r.entity_id,
      connectorId: r.connector_id,
      displayName: r.display_name,
      bankAccountId: r.bank_account_id,
      status: r.status as "active" | "paused" | "error",
      config: parseJsonObject(r.config_jsonb),
      cursor: parseJsonObject(r.cursor_jsonb),
      lastSyncStatus: r.last_sync_status,
      lastSyncCounts: parseJsonObject(r.last_sync_counts_jsonb),
      lastSyncedAt: r.last_synced_at ? r.last_synced_at.toISOString() : null,
      lastError: r.last_error,
    };
  }
}
