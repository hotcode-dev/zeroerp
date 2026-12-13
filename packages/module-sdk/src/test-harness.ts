import {
  newUuidV7,
  type PermissionString,
  permissionsSatisfy,
  type UUIDv7,
} from "@zeroerp/contracts";
import type {
  McpGatewayPort,
  ModuleCliContext,
  ModuleRecord,
  ModuleRouteContext,
  ModuleServiceAccessor,
  ModuleStoragePort,
  ZeroErpModule,
} from "@zeroerp/contracts/server";

interface StoredRecord extends ModuleRecord {
  deletedAt: string | null;
}

/**
 * In-memory `ModuleStoragePort` for zero-DB module unit testing.
 */
export class InMemoryModuleStorage implements ModuleStoragePort {
  private readonly records = new Map<string, StoredRecord>();

  constructor(private readonly moduleId: string) {}

  async put(input: {
    recordType: string;
    recordId?: UUIDv7;
    schemaVersion: number;
    uniqueKey?: string;
    sortKey?: string;
    data: Record<string, unknown>;
  }): Promise<ModuleRecord> {
    const now = new Date().toISOString();
    const id = input.recordId ?? newUuidV7();
    if (input.uniqueKey) {
      for (const existing of this.records.values()) {
        if (
          existing.id !== id &&
          existing.recordType === input.recordType &&
          existing.uniqueKey === input.uniqueKey &&
          existing.deletedAt === null
        ) {
          throw new Error(`Duplicate uniqueKey '${input.uniqueKey}' for '${input.recordType}'`);
        }
      }
    }
    const prev = this.records.get(id);
    const rec: StoredRecord = {
      id,
      moduleId: this.moduleId,
      recordType: input.recordType,
      schemaVersion: input.schemaVersion,
      ...(input.uniqueKey !== undefined ? { uniqueKey: input.uniqueKey } : {}),
      ...(input.sortKey !== undefined ? { sortKey: input.sortKey } : {}),
      data: { ...input.data },
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      deletedAt: null,
    };
    this.records.set(id, rec);
    return this.toPublic(rec);
  }

  async get(
    recordType: string,
    recordId: UUIDv7,
    opts?: { includeDeleted?: boolean },
  ): Promise<ModuleRecord | null> {
    const rec = this.records.get(recordId);
    if (!rec || rec.recordType !== recordType) return null;
    if (!opts?.includeDeleted && rec.deletedAt !== null) return null;
    return this.toPublic(rec);
  }

  async list(input: {
    recordType: string;
    limit: number;
    afterSortKey?: string;
    includeDeleted?: boolean;
  }): Promise<ModuleRecord[]> {
    const rows = Array.from(this.records.values())
      .filter((r) => r.recordType === input.recordType)
      .filter((r) => input.includeDeleted || r.deletedAt === null)
      .filter((r) => !input.afterSortKey || (r.sortKey ?? "") > input.afterSortKey)
      .sort((a, b) => (a.sortKey ?? a.id).localeCompare(b.sortKey ?? b.id))
      .slice(0, input.limit);
    return rows.map((r) => this.toPublic(r));
  }

  async delete(recordType: string, recordId: UUIDv7): Promise<boolean> {
    const rec = this.records.get(recordId);
    if (!rec || rec.recordType !== recordType || rec.deletedAt !== null) return false;
    rec.deletedAt = new Date().toISOString();
    return true;
  }

  async restore(recordType: string, recordId: UUIDv7): Promise<boolean> {
    const rec = this.records.get(recordId);
    if (!rec || rec.recordType !== recordType || rec.deletedAt === null) return false;
    rec.deletedAt = null;
    return true;
  }

  private toPublic(rec: StoredRecord): ModuleRecord {
    const { deletedAt: _deletedAt, ...pub } = rec;
    return pub;
  }
}

/**
 * Zero-DB test harness for `ZeroErpModule` authors:
 * exercises routes (with RBAC), storage, MCP tools, and CLI commands in isolation.
 */
export function createModuleTestHarness(
  mod: ZeroErpModule,
  opts?: {
    orgId?: UUIDv7;
    entityId?: UUIDv7;
    userId?: UUIDv7;
    permissions?: readonly PermissionString[];
    services?: Record<string, Record<string, unknown>>;
    gateway?: McpGatewayPort;
  },
) {
  const orgId = opts?.orgId ?? newUuidV7();
  const entityId = opts?.entityId ?? newUuidV7();
  const userId = opts?.userId ?? newUuidV7();
  const defaultPermissions: readonly PermissionString[] = opts?.permissions ?? ["*"];
  const storage = new InMemoryModuleStorage(mod.id);
  const serviceMap = opts?.services ?? {};

  const modules: ModuleServiceAccessor = {
    getService<T = Record<string, unknown>>(moduleId: string): T {
      const svc = serviceMap[moduleId];
      if (!svc) {
        throw new Error(`Service for '${moduleId}' not registered in test harness`);
      }
      return svc as T;
    },
  };

  function routeContext(
    permissionsOverride?: readonly PermissionString[],
    userIdOverride?: UUIDv7,
  ): ModuleRouteContext {
    const perms = permissionsOverride ?? defaultPermissions;
    return {
      orgId,
      entityId,
      principal: {
        userId: userIdOverride ?? userId,
        permissions: perms,
        hasPermission(permission: string) {
          return permissionsSatisfy(perms, permission);
        },
      },
      modules,
      storage,
    };
  }

  async function request(
    method: string,
    path: string,
    init?: {
      body?: unknown;
      permissions?: readonly PermissionString[];
      userId?: UUIDv7;
    },
  ): Promise<Response> {
    if (!mod.registerRoutes) {
      return new Response(JSON.stringify({ code: "NO_ROUTES" }), { status: 404 });
    }
    const handler = mod.registerRoutes(routeContext(init?.permissions, init?.userId));
    const url = new URL(path, "http://zeroerp.test");
    const req = new Request(url.href, {
      method,
      headers: init?.body !== undefined ? { "content-type": "application/json" } : {},
      ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return handler.fetch(req);
  }

  function getMcpTools() {
    if (!mod.registerMcpTools) return [];
    const gateway =
      opts?.gateway ??
      ({
        orgId,
        entityId,
      } as unknown as McpGatewayPort);
    return mod.registerMcpTools({
      gateway,
      storage: {
        get: storage.get.bind(storage),
        list: storage.list.bind(storage),
      },
    });
  }

  async function runCliCommand(
    commandName: string,
    args: Record<string, unknown> = {},
    json = true,
  ): Promise<unknown> {
    const commands = mod.registerCliCommands?.() ?? [];
    const cmd = commands.find((c) => c.name === commandName);
    if (!cmd) {
      throw new Error(`CLI command '${commandName}' not found on module '${mod.id}'`);
    }
    const parsedArgs = cmd.argsSchema
      ? (cmd.argsSchema.parse(args) as Record<string, unknown>)
      : args;
    const cliCtx: ModuleCliContext = { orgId, entityId, storage, json };
    return cmd.run(parsedArgs, cliCtx);
  }

  return {
    orgId,
    entityId,
    userId,
    storage,
    request,
    getMcpTools,
    runCliCommand,
  };
}
