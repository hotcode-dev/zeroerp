import { type DbTx, runInOrgTx, type SysEntities, type ZeroErpKysely } from "@zeroerp/db";
import type { LocalizationPackRegistry } from "@zeroerp/runtime";

/**
 * Resolves an entity's active localization pack — the shared entity-pack
 * preamble (Ponytail Rung 2): select the requested `sys.entities` columns for
 * `entityId` (callers always need `active_pack_id`, some also pull currency /
 * tax / branch / legal-name columns), then look the pack up through the
 * runtime's single `LocalizationPackRegistry` accessor.
 *
 * `source` selects the execution mode:
 * - pool-level `ZeroErpKysely` + `orgId`: runs inside a fresh org-bound
 *   `runInOrgTx` (RLS + timeouts applied);
 * - an already-open `DbTx` with `orgId` omitted: runs on that transaction,
 *   for callers that must keep the read inside their existing tx.
 *
 * Throws when the entity row is missing (`executeTakeFirstOrThrow`) or the
 * active pack id is not a registered localization pack — both fall through to
 * the app-level `onError` fallback, matching the pre-dedupe route behavior.
 */
export async function resolveEntityActivePack(
  source: ZeroErpKysely | DbTx,
  opts: {
    /** Org id for the RLS-bound tx; required only when `source` is a pool-level db. */
    orgId?: string;
    entityId: string;
    columns: readonly (keyof SysEntities)[];
    packRegistry: LocalizationPackRegistry;
  },
) {
  const { orgId, entityId, columns, packRegistry } = opts;
  const run = <T>(fn: (tx: DbTx) => Promise<T>): Promise<T> =>
    orgId === undefined ? fn(source as DbTx) : runInOrgTx(source as ZeroErpKysely, orgId, fn);
  const entity = await run((tx) =>
    tx
      .selectFrom("sys.entities")
      .select(columns)
      .where("id", "=", entityId)
      .executeTakeFirstOrThrow(),
  );
  return { entity, pack: packRegistry.get(entity.active_pack_id) };
}
