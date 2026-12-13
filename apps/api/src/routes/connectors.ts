import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { FiscalDateSchema } from "@zeroerp/contracts";
import { ConnectorSyncError, type ZeroErpRuntime } from "@zeroerp/runtime";
import {
  type ApiEnv,
  getEntityId,
  getPrincipal,
  requireEntity,
  requirePermission,
} from "../middleware/auth.ts";

const ConnectorConnectionSchema = z
  .object({
    id: z.string().uuid(),
    orgId: z.string().uuid(),
    entityId: z.string().uuid(),
    connectorId: z.string(),
    displayName: z.string(),
    bankAccountId: z.string().uuid().nullable(),
    status: z.enum(["active", "paused", "error"]),
    config: z.record(z.string(), z.unknown()),
    cursor: z.record(z.string(), z.unknown()),
    lastSyncStatus: z.string().nullable(),
    lastSyncCounts: z.record(z.string(), z.unknown()),
    lastSyncedAt: z.string().nullable(),
    lastError: z.string().nullable(),
  })
  .openapi("ConnectorConnection");

const ConnectorSyncResultSchema = z
  .object({
    fetched: z.number().int(),
    inserted: z.number().int(),
    statementLinesCreated: z.number().int(),
    skippedLockedPeriod: z.number().int(),
    warnings: z.array(z.string()),
  })
  .openapi("ConnectorSyncResult");

const listConnectorsRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Connectors"],
  responses: {
    200: {
      description: "Active connector connections for the entity",
      content: {
        "application/json": {
          schema: z.object({
            items: z.array(ConnectorConnectionSchema),
            available: z.array(
              z.object({ id: z.string(), provider: z.string(), version: z.string() }),
            ),
          }),
        },
      },
    },
    503: { description: "Runtime unavailable" },
  },
});

const createConnectorRoute = createRoute({
  method: "post",
  path: "/",
  tags: ["Connectors"],
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            connectorId: z.string().min(1),
            displayName: z.string().min(1).max(120),
            bankAccountId: z.string().uuid().nullable().optional(),
            config: z.record(z.string(), z.unknown()).optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: "Connector connection created",
      content: { "application/json": { schema: ConnectorConnectionSchema } },
    },
    400: { description: "Invalid connector or config" },
    409: { description: "Duplicate connection name" },
    503: { description: "Runtime unavailable" },
  },
});

const updateConnectorRoute = createRoute({
  method: "patch",
  path: "/{id}",
  tags: ["Connectors"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: {
        "application/json": {
          schema: z.object({
            displayName: z.string().min(1).max(120).optional(),
            bankAccountId: z.string().uuid().nullable().optional(),
            status: z.enum(["active", "paused"]).optional(),
            config: z.record(z.string(), z.unknown()).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Connector connection updated",
      content: { "application/json": { schema: ConnectorConnectionSchema } },
    },
    400: { description: "Invalid patch" },
    404: { description: "Connection not found" },
    503: { description: "Runtime unavailable" },
  },
});

const deleteConnectorRoute = createRoute({
  method: "delete",
  path: "/{id}",
  tags: ["Connectors"],
  request: {
    params: z.object({ id: z.string().uuid() }),
  },
  responses: {
    200: {
      description: "Connector connection soft-deleted",
      content: { "application/json": { schema: z.object({ ok: z.boolean() }) } },
    },
    404: { description: "Connection not found" },
    503: { description: "Runtime unavailable" },
  },
});

const syncConnectorRoute = createRoute({
  method: "post",
  path: "/{id}/sync",
  tags: ["Connectors"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      required: false,
      content: {
        "application/json": {
          schema: z
            .object({
              sinceDate: FiscalDateSchema.optional(),
              maxPages: z.number().int().min(1).max(20).optional(),
            })
            .optional(),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Pull sync completed",
      content: { "application/json": { schema: ConnectorSyncResultSchema } },
    },
    404: { description: "Connection not found" },
    422: { description: "Connector does not support pull sync" },
    502: { description: "Upstream provider failure" },
    503: { description: "Runtime unavailable" },
  },
});

export function createConnectorRoutes(runtime: ZeroErpRuntime | null) {
  const app = new OpenAPIHono<ApiEnv>();

  if (runtime) {
    app.use("/", async (c, next) => {
      if (c.req.method === "POST") {
        return requirePermission("connectors:manage")(c, next);
      }
      return requirePermission("connectors:read")(c, next);
    });
    app.use("/:id", async (c, next) => {
      if (c.req.method === "PATCH" || c.req.method === "DELETE") {
        return requirePermission("connectors:manage")(c, next);
      }
      return requirePermission("connectors:read")(c, next);
    });
    app.use("/:id/sync", requirePermission("connectors:sync"));
    app.use("*", requireEntity(runtime.db.db));
  }

  app.openapi(listConnectorsRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const items = await runtime.connectorSync.listConnections(p.orgId, entityId);
    const available = runtime.connectorSync.listAvailableConnectors();
    return c.json({ items, available }, 200);
  });

  app.openapi(createConnectorRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const body = c.req.valid("json");
    try {
      const created = await runtime.connectorSync.createConnection({
        orgId: p.orgId,
        entityId,
        connectorId: body.connectorId,
        displayName: body.displayName,
        ...(body.bankAccountId !== undefined ? { bankAccountId: body.bankAccountId } : {}),
        ...(body.config ? { config: body.config } : {}),
      });
      return c.json(created, 201);
    } catch (err) {
      if (err instanceof ConnectorSyncError) {
        return c.json({ code: err.code, message: err.message }, 400);
      }
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === "23505") {
        return c.json(
          {
            code: "CONNECTOR_DUPLICATE_NAME",
            message: "A connection with this name already exists.",
          },
          409,
        );
      }
      throw err;
    }
  });

  app.openapi(updateConnectorRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    try {
      const updated = await runtime.connectorSync.updateConnection(p.orgId, entityId, id, {
        ...(body.displayName !== undefined ? { displayName: body.displayName } : {}),
        ...(body.bankAccountId !== undefined ? { bankAccountId: body.bankAccountId } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.config !== undefined ? { config: body.config } : {}),
      });
      if (!updated) {
        return c.json(
          { code: "CONNECTOR_CONNECTION_NOT_FOUND", message: "Connection not found." },
          404,
        );
      }
      return c.json(updated, 200);
    } catch (err) {
      if (err instanceof ConnectorSyncError) {
        return c.json({ code: err.code, message: err.message }, 400);
      }
      throw err;
    }
  });

  app.openapi(deleteConnectorRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    const ok = await runtime.connectorSync.softDeleteConnection(p.orgId, entityId, id);
    if (!ok) {
      return c.json(
        { code: "CONNECTOR_CONNECTION_NOT_FOUND", message: "Connection not found." },
        404,
      );
    }
    return c.json({ ok: true }, 200);
  });

  app.openapi(syncConnectorRoute, async (c) => {
    if (!runtime) return c.json({ code: "UNAVAILABLE", message: "Runtime unavailable." }, 503);
    const p = getPrincipal(c);
    const entityId = getEntityId(c);
    const { id } = c.req.valid("param");
    let body: { sinceDate?: string; maxPages?: number } = {};
    try {
      const ct = c.req.header("content-type") ?? "";
      if (ct.includes("application/json")) {
        body = (await c.req.json()) as { sinceDate?: string; maxPages?: number };
      }
    } catch {
      // Optional empty body
    }
    try {
      const res = await runtime.connectorSync.syncConnection({
        orgId: p.orgId,
        entityId,
        connectionId: id,
        userId: p.userId,
        ...(body.sinceDate ? { sinceDate: body.sinceDate } : {}),
        ...(body.maxPages ? { maxPages: body.maxPages } : {}),
      });
      return c.json(res, 200);
    } catch (err) {
      if (err instanceof ConnectorSyncError) {
        const status = err.httpStatus === 404 ? 404 : err.httpStatus === 502 ? 502 : 422;
        return c.json({ code: err.code, message: err.message }, status);
      }
      throw err;
    }
  });

  return app;
}
