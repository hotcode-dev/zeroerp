import { type ModuleSlug, newUuidV7, type UUIDv7 } from "@zeroerp/contracts";
import type {
  ModuleRecord,
  ModuleRecordSchemaSpec,
  ModuleStoragePort,
} from "@zeroerp/contracts/server";
import type { ZeroErpKysely } from "@zeroerp/db";
import { runInOrgTx } from "@zeroerp/db";

/**
 * Scoped `ModuleStoragePort` backed by `ops.module_records` under `FORCE ROW LEVEL SECURITY`.
 * Optional modules receive this port ONLY (never raw `DbTx`), pinning `orgId`, `entityId`,
 * and `moduleId` internally and running schema upcasters + Zod v4 validation on read/write.
 */
export class ModuleRecordsService implements ModuleStoragePort {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly scope: { orgId: UUIDv7; entityId: UUIDv7; moduleId: ModuleSlug },
    private readonly recordSchemas?: Readonly<Record<string, ModuleRecordSchemaSpec>>,
  ) {}

  private validateAndUpcast(
    recordType: string,
    schemaVersion: number,
    rawData: Record<string, unknown>,
  ): { schemaVersion: number; data: Record<string, unknown> } {
    const spec = this.recordSchemas?.[recordType];
    if (!spec) return { schemaVersion, data: rawData };

    let current: unknown = rawData;
    let ver = schemaVersion;
    while (ver < spec.currentVersion) {
      const upcaster = spec.upcasters?.[ver];
      if (!upcaster) {
        throw new Error(
          `Missing upcaster for ${this.scope.moduleId}.${recordType} from v${ver} to v${ver + 1}`,
        );
      }
      current = upcaster(current);
      ver += 1;
    }

    const parsed = spec.schema.parse(current) as Record<string, unknown>;
    return { schemaVersion: ver, data: parsed };
  }

  async put(input: {
    recordType: string;
    recordId?: UUIDv7;
    schemaVersion: number;
    uniqueKey?: string;
    sortKey?: string;
    data: Record<string, unknown>;
  }): Promise<ModuleRecord> {
    const validated = this.validateAndUpcast(input.recordType, input.schemaVersion, input.data);
    const id = input.recordId ?? newUuidV7();

    return runInOrgTx(this.db, this.scope.orgId, async (tx) => {
      const row = await tx
        .insertInto("ops.module_records")
        .values({
          id,
          org_id: this.scope.orgId,
          entity_id: this.scope.entityId,
          module_id: this.scope.moduleId,
          record_type: input.recordType,
          schema_version: validated.schemaVersion,
          unique_key: input.uniqueKey ?? null,
          sort_key: input.sortKey ?? null,
          data_jsonb: JSON.stringify(validated.data),
        })
        .onConflict((oc) =>
          oc
            .column("id")
            .doUpdateSet({
              schema_version: validated.schemaVersion,
              unique_key: input.uniqueKey ?? null,
              sort_key: input.sortKey ?? null,
              data_jsonb: JSON.stringify(validated.data),
              deleted_at: null,
              updated_at: new Date(),
            })
            .whereRef("ops.module_records.entity_id", "=", "excluded.entity_id")
            .whereRef("ops.module_records.module_id", "=", "excluded.module_id")
            .whereRef("ops.module_records.record_type", "=", "excluded.record_type"),
        )
        .returningAll()
        .executeTakeFirstOrThrow();

      return this.toRecord(row);
    });
  }

  async get(
    recordType: string,
    recordId: UUIDv7,
    opts?: { includeDeleted?: boolean },
  ): Promise<ModuleRecord | null> {
    return runInOrgTx(this.db, this.scope.orgId, async (tx) => {
      let q = tx
        .selectFrom("ops.module_records")
        .selectAll()
        .where("entity_id", "=", this.scope.entityId)
        .where("module_id", "=", this.scope.moduleId)
        .where("record_type", "=", recordType)
        .where("id", "=", recordId);
      if (!opts?.includeDeleted) {
        q = q.where("deleted_at", "is", null);
      }
      const row = await q.executeTakeFirst();
      return row ? this.toRecord(row) : null;
    });
  }

  async list(input: {
    recordType: string;
    limit: number;
    afterSortKey?: string;
    includeDeleted?: boolean;
  }): Promise<ModuleRecord[]> {
    const safeLimit = Math.min(Math.max(input.limit, 1), 200);
    return runInOrgTx(this.db, this.scope.orgId, async (tx) => {
      let q = tx
        .selectFrom("ops.module_records")
        .selectAll()
        .where("entity_id", "=", this.scope.entityId)
        .where("module_id", "=", this.scope.moduleId)
        .where("record_type", "=", input.recordType);
      if (!input.includeDeleted) {
        q = q.where("deleted_at", "is", null);
      }
      if (input.afterSortKey) {
        q = q.where("sort_key", ">", input.afterSortKey);
      }
      const rows = await q.orderBy("sort_key", "asc").limit(safeLimit).execute();
      return rows.map((r) => this.toRecord(r));
    });
  }

  async delete(recordType: string, recordId: UUIDv7): Promise<boolean> {
    return runInOrgTx(this.db, this.scope.orgId, async (tx) => {
      const now = new Date();
      const res = await tx
        .updateTable("ops.module_records")
        .set({ deleted_at: now, updated_at: now })
        .where("entity_id", "=", this.scope.entityId)
        .where("module_id", "=", this.scope.moduleId)
        .where("record_type", "=", recordType)
        .where("id", "=", recordId)
        .where("deleted_at", "is", null)
        .returning("id")
        .executeTakeFirst();
      return Boolean(res);
    });
  }

  async restore(recordType: string, recordId: UUIDv7): Promise<boolean> {
    return runInOrgTx(this.db, this.scope.orgId, async (tx) => {
      const res = await tx
        .updateTable("ops.module_records")
        .set({ deleted_at: null, updated_at: new Date() })
        .where("entity_id", "=", this.scope.entityId)
        .where("module_id", "=", this.scope.moduleId)
        .where("record_type", "=", recordType)
        .where("id", "=", recordId)
        .where("deleted_at", "is not", null)
        .returning("id")
        .executeTakeFirst();
      return Boolean(res);
    });
  }

  private toRecord(row: {
    id: string;
    module_id: string;
    record_type: string;
    schema_version: number;
    unique_key: string | null;
    sort_key: string | null;
    data_jsonb: unknown;
    created_at: Date;
    updated_at: Date;
  }): ModuleRecord {
    const raw = (
      typeof row.data_jsonb === "string" ? JSON.parse(row.data_jsonb) : row.data_jsonb
    ) as Record<string, unknown>;
    const upcast = this.validateAndUpcast(row.record_type, row.schema_version, raw);

    return {
      id: row.id,
      moduleId: row.module_id,
      recordType: row.record_type,
      schemaVersion: upcast.schemaVersion,
      ...(row.unique_key ? { uniqueKey: row.unique_key } : {}),
      ...(row.sort_key ? { sortKey: row.sort_key } : {}),
      data: upcast.data,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }
}
