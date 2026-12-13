import { createHash } from "node:crypto";
import {
  type DraftEnvelope,
  newUuidV7,
  type PermissionString,
  permissionsSatisfy,
  type UUIDv7,
} from "@zeroerp/contracts";
import type {
  McpGatewayPort,
  ModuleAttachmentPort,
  ModuleCliContext,
  ModuleDraftStagingPort,
  ModuleRecord,
  ModuleRouteContext,
  ModuleServiceAccessor,
  ModuleStoragePort,
  PdfRendererPort,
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
    drafts?: ModuleDraftStagingPort;
    attachments?: ModuleAttachmentPort;
    pdfRenderer?: PdfRendererPort;
    config?: Record<string, unknown>;
    accountCodes?: readonly string[];
  },
) {
  const orgId = opts?.orgId ?? newUuidV7();
  const entityId = opts?.entityId ?? newUuidV7();
  const userId = opts?.userId ?? newUuidV7();
  const defaultPermissions: readonly PermissionString[] = opts?.permissions ?? ["*"];
  const storage = new InMemoryModuleStorage(mod.id);
  const serviceMap = opts?.services ?? {};

  const stagedDrafts = new Map<string, DraftEnvelope>();
  const draftsById = new Map<UUIDv7, DraftEnvelope>();
  const defaultDrafts: ModuleDraftStagingPort = {
    async stageDraft(input) {
      if (input.idempotencyKey && stagedDrafts.has(input.idempotencyKey)) {
        return stagedDrafts.get(input.idempotencyKey)!;
      }
      const now = new Date();
      const nowIso = now.toISOString();
      const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
      const warnings = [...(input.initialWarnings ?? [])];
      const envelope: DraftEnvelope = {
        id: newUuidV7(),
        orgId,
        entityId,
        moduleId: mod.id,
        kind: input.kind,
        schemaVersion: 1,
        version: 1,
        status: "pending",
        riskTier: warnings.length > 0 ? "needs_attention" : "routine",
        warnings,
        payload: { ...input.payload },
        contentSha256: createHash("sha256").update(JSON.stringify(input.payload)).digest("hex"),
        sourceActor: "human",
        sourceChannel: "module",
        ...(input.attachmentSha256 ? { attachmentSha256: input.attachmentSha256 } : {}),
        ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
        expiresAt,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      if (input.idempotencyKey) {
        stagedDrafts.set(input.idempotencyKey, envelope);
      }
      draftsById.set(envelope.id, envelope);
      return envelope;
    },
    async getDraft(draftId) {
      return draftsById.get(draftId) ?? null;
    },
  };

  const storedAttachments = new Map<
    string,
    { id: UUIDv7; bytes: Uint8Array; mimeType: string; originalFilename?: string; blobKey: string }
  >();
  const defaultAttachments: ModuleAttachmentPort = {
    async upload(input) {
      const sha256 = createHash("sha256").update(input.bytes).digest("hex");
      const existing = storedAttachments.get(sha256);
      if (existing) {
        return { id: existing.id, sha256, blobKey: existing.blobKey, duplicate: true };
      }
      const id = newUuidV7();
      const blobKey = `${orgId}/${entityId}/${sha256}`;
      storedAttachments.set(sha256, {
        id,
        bytes: new Uint8Array(input.bytes),
        mimeType: input.mimeType,
        ...(input.originalFilename ? { originalFilename: input.originalFilename } : {}),
        blobKey,
      });
      return { id, sha256, blobKey, duplicate: false };
    },
    async download(sha256) {
      const entry = storedAttachments.get(sha256);
      if (!entry) return null;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(entry.bytes);
          controller.close();
        },
      });
      return {
        stream,
        mimeType: entry.mimeType,
        ...(entry.originalFilename ? { originalFilename: entry.originalFilename } : {}),
      };
    },
  };

  const drafts = opts?.drafts ?? defaultDrafts;
  const attachments = opts?.attachments ?? defaultAttachments;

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
      drafts,
      attachments,
      ...(opts?.pdfRenderer ? { pdfRenderer: opts.pdfRenderer } : {}),
      ...(opts?.config ? { config: opts.config } : {}),
      ...(opts?.accountCodes
        ? {
            ledger: {
              async listAccountCodes() {
                return opts.accountCodes!;
              },
            },
          }
        : {}),
    };
  }

  async function request(
    method: string,
    path: string,
    init?: {
      body?: unknown;
      formData?: FormData;
      permissions?: readonly PermissionString[];
      userId?: UUIDv7;
    },
  ): Promise<Response> {
    if (!mod.registerRoutes) {
      return new Response(JSON.stringify({ code: "NO_ROUTES" }), { status: 404 });
    }
    const handler = mod.registerRoutes(routeContext(init?.permissions, init?.userId));
    const url = new URL(path, "http://zeroerp.test");
    const reqInit: RequestInit = { method };
    if (init?.formData !== undefined) {
      reqInit.body = init.formData;
    } else if (init?.body !== undefined) {
      reqInit.headers = { "content-type": "application/json" };
      reqInit.body = JSON.stringify(init.body);
    }
    const req = new Request(url.href, reqInit);
    return handler.fetch(req);
  }

  function getServices<T = Record<string, unknown>>(): T {
    if (!mod.provideServices) return {} as T;
    return mod.provideServices({ orgId, modules, storage }) as T;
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
    drafts,
    attachments,
    stagedDrafts,
    draftsById,
    getServices,
    request,
    getMcpTools,
    runCliCommand,
  };
}
