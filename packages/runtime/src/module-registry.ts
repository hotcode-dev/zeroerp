import {
  type ModuleSlug,
  ModuleSlugSchema,
  type ModuleUiManifest,
  newUuidV7,
  permissionsSatisfy,
  type Tier1Block,
  type UUIDv7,
} from "@zeroerp/contracts";
import type {
  LocalizationPack,
  ModuleServiceAccessor,
  ReadOnlyModuleStoragePort,
  ZeroErpModule,
} from "@zeroerp/contracts/server";
import { ModuleRecordsService } from "@zeroerp/core";
import { type DbTx, runInOrgTx, sql, type ZeroErpKysely } from "@zeroerp/db";
import semver from "semver";
import { resolveModuleDescription, resolveModuleUiForLocale } from "./module-i18n.ts";

export type ModuleRegistryErrorCode =
  | "MODULE_NOT_FOUND"
  | "MODULE_BUILTIN_LOCKED"
  | "MODULE_DEPENDENCY_CYCLE"
  | "MODULE_DEPENDENCY_MISSING"
  | "MODULE_VERSION_INCOMPATIBLE"
  | "MODULE_DEPENDENCIES_DISABLED"
  | "MODULE_DEPENDENCY_CONFLICT"
  | "MODULE_IN_USE_BY_ENTITY"
  | "MODULE_UNDECLARED_DEPENDENCY"
  | "MODULE_DISABLED";

export class ModuleRegistryError extends Error {
  readonly code: ModuleRegistryErrorCode;
  readonly details: Record<string, unknown>;

  constructor(
    code: ModuleRegistryErrorCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(`${code}: ${message}`);
    this.name = "ModuleRegistryError";
    this.code = code;
    this.details = details;
  }
}

export interface OrgModuleState {
  moduleId: ModuleSlug;
  description?: string;
  version: string;
  kind: ZeroErpModule["kind"];
  builtin: boolean;
  enabled: boolean;
  requires: Readonly<Record<ModuleSlug, string>>;
  optionalRequires: Readonly<Record<ModuleSlug, string>>;
  config: Record<string, unknown>;
  ui?: ModuleUiManifest;
}

interface ModuleChange {
  orgId: UUIDv7;
  moduleId: ModuleSlug;
  enabled: boolean;
  enableWithDependencies?: boolean;
  cascadeDisable?: boolean;
  config?: Record<string, unknown>;
}

/**
 * Manages the unified built-in + optional chained `ZeroErpModule` graph:
 * - Validates URL-safe single-segment slugs, semver ranges, and topological order via Kahn's algorithm.
 * - Enforces `builtin: true` lock, active-entity pack lock, explicit `enableWithDependencies`,
 *   and transitive reverse-closure `cascadeDisable` (marking orphaned drafts `module_disabled`).
 * - Proxies per-org `ctx.modules.getService()` using live organization state.
 */
export class ModuleRegistry {
  private readonly modules = new Map<ModuleSlug, ZeroErpModule>();
  private readonly topologicalOrder: ModuleSlug[];

  constructor(registeredModules: readonly ZeroErpModule[]) {
    for (const mod of registeredModules) {
      ModuleSlugSchema.parse(mod.id);
      if (mod.moduleApiVersion !== 1 || !semver.valid(mod.version)) {
        throw new ModuleRegistryError(
          "MODULE_VERSION_INCOMPATIBLE",
          `Invalid module version for '${mod.id}'`,
        );
      }
      if (this.modules.has(mod.id)) {
        throw new Error(`Duplicate module registration: ${mod.id}`);
      }
      this.modules.set(mod.id, mod);
    }
    this.topologicalOrder = this.validateAndSortGraph();
  }

  private validateAndSortGraph(): ModuleSlug[] {
    const inDegree = new Map<ModuleSlug, number>();
    const dependents = new Map<ModuleSlug, ModuleSlug[]>();

    for (const id of this.modules.keys()) {
      inDegree.set(id, 0);
      dependents.set(id, []);
    }

    for (const [id, mod] of this.modules) {
      for (const [depId, range] of Object.entries(mod.requires ?? {})) {
        const dep = this.modules.get(depId);
        if (!dep) {
          throw new ModuleRegistryError(
            "MODULE_DEPENDENCY_MISSING",
            `Module '${id}' requires missing module '${depId}@${range}'`,
            {
              moduleId: id,
              missingDependency: depId,
              requiredRange: range,
              path: `${id} -> ${depId}@${range}`,
            },
          );
        }
        if (!semver.satisfies(dep.version, range)) {
          throw new ModuleRegistryError(
            "MODULE_VERSION_INCOMPATIBLE",
            `Module '${id}' requires '${depId}@${range}' but found '${dep.version}'`,
            { moduleId: id, dependency: depId, requiredRange: range, actualVersion: dep.version },
          );
        }
        dependents.get(depId)!.push(id);
        inDegree.set(id, (inDegree.get(id) ?? 0) + 1);
      }

      for (const [optId, range] of Object.entries(mod.optionalRequires ?? {})) {
        const opt = this.modules.get(optId);
        if (opt && !semver.satisfies(opt.version, range)) {
          throw new ModuleRegistryError(
            "MODULE_VERSION_INCOMPATIBLE",
            `Module '${id}' optionalRequires '${optId}@${range}' but found '${opt.version}'`,
            { moduleId: id, dependency: optId, requiredRange: range, actualVersion: opt.version },
          );
        }
      }
    }

    // Kahn's topological sort (built-ins prioritized first).
    const queue: ModuleSlug[] = [...this.modules.keys()]
      .filter((id) => (inDegree.get(id) ?? 0) === 0)
      .sort((a, b) => Number(this.modules.get(b)!.builtin) - Number(this.modules.get(a)!.builtin));

    const order: ModuleSlug[] = [];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      order.push(curr);
      for (const next of dependents.get(curr) ?? []) {
        const deg = (inDegree.get(next) ?? 0) - 1;
        inDegree.set(next, deg);
        if (deg === 0) queue.push(next);
      }
    }

    if (order.length !== this.modules.size) {
      const cycleNodes = [...this.modules.keys()].filter((id) => !order.includes(id));
      throw new ModuleRegistryError(
        "MODULE_DEPENDENCY_CYCLE",
        `Circular module dependency detected involving: ${cycleNodes.join(", ")}`,
        { cycleNodes },
      );
    }

    return order;
  }

  getOrder(): readonly ModuleSlug[] {
    return this.topologicalOrder;
  }

  getModule(id: ModuleSlug): ZeroErpModule | undefined {
    return this.modules.get(id);
  }

  getLocalizationPack(packId: ModuleSlug): LocalizationPack {
    const mod = this.modules.get(packId);
    if (mod?.kind !== "localization") {
      throw new ModuleRegistryError(
        "MODULE_NOT_FOUND",
        `Localization pack '${packId}' is not registered`,
      );
    }
    return mod as LocalizationPack;
  }

  getAllModules(): ZeroErpModule[] {
    return this.topologicalOrder.map((id) => this.modules.get(id)!);
  }

  async isEnabled(db: ZeroErpKysely, orgId: UUIDv7, moduleId: ModuleSlug): Promise<boolean> {
    const enabled = await this.getEnabledSet(db, orgId);
    return enabled.has(moduleId);
  }

  async seedBuiltinsForOrg(tx: DbTx, orgId: UUIDv7): Promise<void> {
    for (const mod of this.getAllModules()) {
      if (!mod.builtin) continue;
      await tx
        .insertInto("sys.org_modules")
        .values({
          org_id: orgId,
          module_id: mod.id,
          builtin: true,
          enabled: true,
          enabled_at: new Date(),
        })
        .onConflict((oc) => oc.columns(["org_id", "module_id"]).doNothing())
        .execute();
    }
  }

  async getEnabledSet(db: ZeroErpKysely, orgId: UUIDv7): Promise<Set<ModuleSlug>> {
    const rows = await runInOrgTx(db, orgId, (tx) =>
      tx
        .selectFrom("sys.org_modules")
        .select(["module_id", "enabled"])
        .where("enabled", "=", true)
        .execute(),
    );

    const set = new Set<ModuleSlug>();
    for (const mod of this.modules.values()) {
      if (mod.builtin) set.add(mod.id);
    }
    for (const r of rows) {
      if (r.enabled) set.add(r.module_id);
    }
    return set;
  }

  async listOrgModules(
    db: ZeroErpKysely,
    orgId: UUIDv7,
    permissions: readonly string[] = [],
    opts?: { includeTier2?: boolean; locale?: string },
  ): Promise<OrgModuleState[]> {
    const rows = await runInOrgTx(db, orgId, (tx) =>
      tx.selectFrom("sys.org_modules").selectAll().execute(),
    );
    const byId = new Map(rows.map((r) => [r.module_id, r]));

    return this.getAllModules().map((mod) => {
      const row = byId.get(mod.id);
      const rawCfg = row?.config_jsonb;
      const config = (typeof rawCfg === "string" ? JSON.parse(rawCfg) : (rawCfg ?? {})) as Record<
        string,
        unknown
      >;
      const enabled = mod.builtin ? true : Boolean(row?.enabled);
      const tier2Pages =
        opts?.includeTier2 && enabled && mod.ui?.tier2Pages
          ? mod.ui.tier2Pages.filter((page) => permissionsSatisfy(permissions, page.permission))
          : [];
      const ui =
        enabled && mod.ui
          ? {
              navItems: (mod.ui.navItems ?? []).filter((item) =>
                permissionsSatisfy(permissions, item.permission),
              ),
              tier1Schemas: (mod.ui.tier1Schemas ?? [])
                .filter((schema) => permissionsSatisfy(permissions, schema.permission))
                .map((schema) => ({
                  ...schema,
                  blocks: schema.blocks
                    .filter(
                      (block) =>
                        block.type !== "form" || permissionsSatisfy(permissions, block.permission),
                    )
                    .map((block): Tier1Block => {
                      if (block.type !== "table") return block;
                      const { createForm, deleteAction, rowActions, ...rest } = block;
                      const allowedRowActions = rowActions?.filter((action) =>
                        permissionsSatisfy(permissions, action.permission),
                      );
                      return {
                        ...rest,
                        ...(createForm && permissionsSatisfy(permissions, createForm.permission)
                          ? { createForm }
                          : {}),
                        ...(deleteAction && permissionsSatisfy(permissions, deleteAction.permission)
                          ? { deleteAction }
                          : {}),
                        ...(allowedRowActions && allowedRowActions.length > 0
                          ? { rowActions: allowedRowActions }
                          : {}),
                      };
                    }),
                }))
                .filter((schema) => schema.blocks.length > 0),
              ...(tier2Pages.length > 0 ? { tier2Pages } : {}),
            }
          : undefined;
      const resolvedUi = ui
        ? resolveModuleUiForLocale(mod.translations, ui, opts?.locale)
        : undefined;
      const description = resolveModuleDescription(mod, opts?.locale);
      return {
        moduleId: mod.id,
        ...(description ? { description } : {}),
        version: mod.version,
        kind: mod.kind,
        builtin: mod.builtin,
        enabled,
        requires: mod.requires ?? {},
        optionalRequires: mod.optionalRequires ?? {},
        config,
        ...(resolvedUi &&
        (resolvedUi.navItems.length > 0 ||
          resolvedUi.tier1Schemas.length > 0 ||
          (resolvedUi.tier2Pages?.length ?? 0) > 0)
          ? { ui: resolvedUi }
          : {}),
      };
    });
  }

  /**
   * Lists all permission definitions declared by currently enabled modules.
   */
  listEnabledPermissions(enabledSet: ReadonlySet<ModuleSlug>) {
    return this.getAllModules().flatMap((mod) => {
      if (!mod.builtin && !enabledSet.has(mod.id)) return [];
      return (mod.permissions ?? []).map((p) => ({ moduleId: mod.id, ...p }));
    });
  }

  /**
   * Builds a read-only `ops.module_records` storage port scoped to `(orgId, entityId, moduleId)`
   * for MCP tool handlers (backed by `mcpDb` under `zeroerp_mcp_ro_draft`).
   */
  createReadOnlyStorage(
    db: ZeroErpKysely,
    orgId: UUIDv7,
    entityId: UUIDv7,
    moduleId: ModuleSlug,
  ): ReadOnlyModuleStoragePort {
    const mod = this.modules.get(moduleId);
    const port = new ModuleRecordsService(db, { orgId, entityId, moduleId }, mod?.recordSchemas);
    return {
      get: port.get.bind(port),
      list: port.list.bind(port),
    };
  }

  /**
   * Collects agent skill definitions declared by all currently enabled modules
   * (filtering localization packs to the entity's `activePackId`).
   */
  listEnabledSkills(enabledSet: ReadonlySet<ModuleSlug>, activePackId: ModuleSlug | null) {
    return this.getAllModules().flatMap((mod) => {
      if (!mod.builtin && !enabledSet.has(mod.id)) return [];
      if (mod.kind === "localization" && mod.id !== activePackId) return [];
      return (mod.skills ?? []).map((skill) => ({ moduleId: mod.id, ...skill }));
    });
  }

  private getTransitiveDeps(targetId: ModuleSlug): ModuleSlug[] {
    const visited = new Set<ModuleSlug>();
    const ordered: ModuleSlug[] = [];
    const dfs = (id: ModuleSlug) => {
      const mod = this.modules.get(id);
      if (!mod) return;
      for (const depId of Object.keys(mod.requires ?? {})) {
        if (!visited.has(depId)) {
          visited.add(depId);
          dfs(depId);
          ordered.push(depId);
        }
      }
    };
    dfs(targetId);
    return ordered;
  }

  private getTransitiveDependents(targetId: ModuleSlug): ModuleSlug[] {
    const visited = new Set<ModuleSlug>();
    const ordered: ModuleSlug[] = [];
    const dfs = (id: ModuleSlug) => {
      for (const mod of this.modules.values()) {
        if (mod.requires && Object.hasOwn(mod.requires, id) && !visited.has(mod.id)) {
          visited.add(mod.id);
          dfs(mod.id);
          ordered.push(mod.id);
        }
      }
    };
    dfs(targetId);
    return ordered;
  }

  setModuleEnabled(db: ZeroErpKysely, input: ModuleChange) {
    return runInOrgTx(db, input.orgId, (tx) => this.applyChange(tx, input));
  }

  async enableEntityPack(tx: DbTx, orgId: UUIDv7, moduleId: ModuleSlug) {
    this.getLocalizationPack(moduleId);
    await this.applyChange(tx, { orgId, moduleId, enabled: true, enableWithDependencies: true });
  }

  private async applyChange(tx: DbTx, input: ModuleChange) {
    const target = this.modules.get(input.moduleId);
    if (!target) {
      throw new ModuleRegistryError("MODULE_NOT_FOUND", `Unknown module '${input.moduleId}'`);
    }

    if (input.config && target.configSchema) {
      target.configSchema.parse(input.config);
    }

    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.orgId}, 0))`.execute(tx);
    await this.seedBuiltinsForOrg(tx, input.orgId);

    const rows = await tx
      .selectFrom("sys.org_modules")
      .select(["module_id", "enabled"])
      .where("enabled", "=", true)
      .execute();
    const enabledNow = new Set<ModuleSlug>(rows.map((r) => r.module_id));
    for (const m of this.modules.values()) {
      if (m.builtin) enabledNow.add(m.id);
    }

    if (input.enabled) {
      const deps = this.getTransitiveDeps(input.moduleId);
      const disabledDeps = deps.filter((d) => !enabledNow.has(d));

      if (disabledDeps.length > 0 && !input.enableWithDependencies) {
        throw new ModuleRegistryError(
          "MODULE_DEPENDENCIES_DISABLED",
          `Cannot enable '${input.moduleId}': dependencies disabled [${disabledDeps.join(", ")}]`,
          { disabledDependencies: disabledDeps },
        );
      }

      const toEnable = [...disabledDeps, input.moduleId];
      for (const id of toEnable) {
        const mod = this.modules.get(id)!;
        const prevRow = await tx
          .selectFrom("sys.org_modules")
          .select(["roles_synced_at"])
          .where("module_id", "=", id)
          .executeTakeFirst();

        await tx
          .insertInto("sys.org_modules")
          .values({
            org_id: input.orgId,
            module_id: id,
            builtin: mod.builtin,
            enabled: true,
            config_jsonb:
              id === input.moduleId && input.config ? JSON.stringify(input.config) : "{}",
            enabled_at: new Date(),
          })
          .onConflict((oc) =>
            oc.columns(["org_id", "module_id"]).doUpdateSet({
              enabled: true,
              enabled_at: new Date(),
              ...(id === input.moduleId && input.config
                ? { config_jsonb: JSON.stringify(input.config) }
                : {}),
            }),
          )
          .execute();

        if (!prevRow?.roles_synced_at) {
          await this.syncModuleRolesOnce(tx, input.orgId, mod);
          await tx
            .updateTable("sys.org_modules")
            .set({ roles_synced_at: new Date() })
            .where("module_id", "=", id)
            .execute();
        }
      }

      return { changedModules: toEnable, disabledDraftCount: 0 };
    }

    // Disabling a module
    if (target.builtin) {
      throw new ModuleRegistryError(
        "MODULE_BUILTIN_LOCKED",
        `Built-in module '${input.moduleId}' cannot be disabled`,
      );
    }

    const reverseClosure = this.getTransitiveDependents(input.moduleId);
    const enabledDependents = reverseClosure.filter((d) => enabledNow.has(d));

    if (enabledDependents.length > 0 && !input.cascadeDisable) {
      throw new ModuleRegistryError(
        "MODULE_DEPENDENCY_CONFLICT",
        `Cannot disable '${input.moduleId}': enabled dependents [${enabledDependents.join(", ")}]`,
        { enabledDependents },
      );
    }

    const toDisable = [...enabledDependents, input.moduleId];
    for (const id of toDisable) {
      if (this.modules.get(id)?.builtin) {
        throw new ModuleRegistryError(
          "MODULE_BUILTIN_LOCKED",
          `Cascade disable blocked by built-in module '${id}'`,
        );
      }
    }

    // Entity-vs-org guard: block disabling any localization pack referenced by an active entity.
    const boundEntities = await tx
      .selectFrom("sys.entities")
      .select(["id", "active_pack_id"])
      .where("is_active", "=", true)
      .where("active_pack_id", "in", toDisable)
      .execute();

    if (boundEntities.length > 0) {
      throw new ModuleRegistryError(
        "MODULE_IN_USE_BY_ENTITY",
        "Cannot disable localization module in use by active entities",
        { entities: boundEntities },
      );
    }

    for (const id of toDisable) {
      await tx
        .updateTable("sys.org_modules")
        .set({ enabled: false })
        .where("module_id", "=", id)
        .execute();
    }

    // Transition pending drafts owned by disabled modules to `module_disabled` (never deleting ledger history).
    const disabledDrafts = await tx
      .updateTable("sys.drafts")
      .set({ status: "module_disabled", updated_at: new Date() })
      .where("module_id", "in", toDisable)
      .where("status", "=", "pending")
      .returning("id")
      .execute();

    return { changedModules: toDisable, disabledDraftCount: disabledDrafts.length };
  }

  /**
   * Idempotently creates any `contributedRoles` declared by `mod` and attaches
   * `defaultRoleGrants` to existing roles matching those slugs. Runs once per org
   * when `sys.org_modules.roles_synced_at IS NULL` so admin role edits are preserved.
   */
  private async syncModuleRolesOnce(tx: DbTx, orgId: UUIDv7, mod: ZeroErpModule): Promise<void> {
    if (mod.contributedRoles) {
      for (const roleDef of mod.contributedRoles) {
        await tx
          .insertInto("sys.roles")
          .values({
            id: newUuidV7(),
            org_id: orgId,
            slug: roleDef.slug,
            name: roleDef.name,
            description: roleDef.description ?? "",
            source_module_id: mod.id,
            is_system: true,
            is_locked: false,
          })
          .onConflict((oc) => oc.columns(["org_id", "slug"]).doNothing())
          .execute();

        const roleRow = await tx
          .selectFrom("sys.roles")
          .select(["id"])
          .where("slug", "=", roleDef.slug)
          .executeTakeFirst();
        if (roleRow) {
          for (const permission of roleDef.permissions) {
            await tx
              .insertInto("sys.role_permissions")
              .values({
                org_id: orgId,
                role_id: roleRow.id,
                permission,
              })
              .onConflict((oc) => oc.columns(["role_id", "permission"]).doNothing())
              .execute();
          }
        }
      }
    }

    if (mod.defaultRoleGrants) {
      for (const [roleSlug, permissions] of Object.entries(mod.defaultRoleGrants)) {
        const roleRow = await tx
          .selectFrom("sys.roles")
          .select(["id", "is_locked"])
          .where("slug", "=", roleSlug)
          .executeTakeFirst();
        if (!roleRow || roleRow.is_locked) continue;
        for (const permission of permissions) {
          await tx
            .insertInto("sys.role_permissions")
            .values({
              org_id: orgId,
              role_id: roleRow.id,
              permission,
            })
            .onConflict((oc) => oc.columns(["role_id", "permission"]).doNothing())
            .execute();
        }
      }
    }
  }

  /**
   * Builds a per-org, per-caller scoped `ModuleServiceAccessor` verifying both static
   * dependency declarations (`requires`/`optionalRequires`) and live per-org enablement.
   */
  async createServiceAccessor(
    db: ZeroErpKysely,
    orgId: UUIDv7,
    entityId: UUIDv7,
    callerModuleId: ModuleSlug,
  ): Promise<ModuleServiceAccessor> {
    const caller = this.modules.get(callerModuleId);
    if (!caller) {
      throw new ModuleRegistryError(
        "MODULE_NOT_FOUND",
        `Caller module '${callerModuleId}' not found`,
      );
    }
    const enabledSet = await this.getEnabledSet(db, orgId);
    const cache = new Map<ModuleSlug, Record<string, unknown>>();
    const modulesMap = this.modules;

    const makeAccessorFor = (ownerId: ModuleSlug): ModuleServiceAccessor => ({
      getService<T = Record<string, unknown>>(targetId: ModuleSlug): T {
        const owner = modulesMap.get(ownerId);
        if (!owner) {
          throw new ModuleRegistryError("MODULE_NOT_FOUND", `Module '${ownerId}' not found`);
        }
        const declared =
          Boolean(owner.requires && Object.hasOwn(owner.requires, targetId)) ||
          Boolean(owner.optionalRequires && Object.hasOwn(owner.optionalRequires, targetId));
        if (!declared) {
          throw new ModuleRegistryError(
            "MODULE_UNDECLARED_DEPENDENCY",
            `Module '${ownerId}' attempted to call undeclared dependency '${targetId}'`,
          );
        }
        if (!enabledSet.has(targetId)) {
          throw new ModuleRegistryError(
            "MODULE_DISABLED",
            `Dependency '${targetId}' is disabled for org '${orgId}'`,
          );
        }
        if (!cache.has(targetId)) {
          const targetMod = modulesMap.get(targetId);
          if (!targetMod?.provideServices) {
            cache.set(targetId, {});
          } else {
            const storage = new ModuleRecordsService(
              db,
              { orgId, entityId, moduleId: targetId },
              targetMod.recordSchemas,
            );
            cache.set(
              targetId,
              targetMod.provideServices({
                orgId,
                modules: makeAccessorFor(targetId),
                storage,
              }),
            );
          }
        }
        return cache.get(targetId) as T;
      },
    });

    return makeAccessorFor(callerModuleId);
  }
}
