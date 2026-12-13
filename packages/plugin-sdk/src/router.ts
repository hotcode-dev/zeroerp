import { type RbacRole, rbacRoleSatisfies } from "@zeroerp/contracts";
import type { ModuleRouteContext, ModuleRouteHandler } from "@zeroerp/contracts/server";

export type ModuleHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ModuleRouteSpec {
  readonly method: ModuleHttpMethod;
  readonly path: string; // e.g. "/records" or "/records/:id"
  readonly minRole?: RbacRole;
  handler(input: {
    request: Request;
    params: Readonly<Record<string, string>>;
    query: URLSearchParams;
    ctx: ModuleRouteContext;
  }): Response | Promise<Response>;
}

interface CompiledRoute {
  spec: ModuleRouteSpec;
  regex: RegExp;
  paramNames: string[];
}

function compilePath(path: string): { regex: RegExp; paramNames: string[] } {
  const normalized = path === "/" ? "/" : path.replace(/\/+$/, "");
  const paramNames: string[] = [];
  const pattern = normalized
    .split("/")
    .map((segment) => {
      if (segment.startsWith(":")) {
        paramNames.push(segment.slice(1));
        return "([^/]+)";
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { regex: new RegExp(`^${pattern}$`), paramNames };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

/**
 * Lightweight Web Standard `ModuleRouteHandler` with `:param` matching and
 * mandatory server-side `minRole` RBAC enforcement against `ctx.role`.
 */
export function createModuleRouter(
  ctx: ModuleRouteContext,
  routes: readonly ModuleRouteSpec[],
): ModuleRouteHandler {
  const compiled: CompiledRoute[] = routes.map((spec) => ({
    spec,
    ...compilePath(spec.path),
  }));

  return {
    async fetch(request: Request): Promise<Response> {
      const url = new URL(request.url);
      const pathname = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "");
      const method = request.method.toUpperCase();

      for (const route of compiled) {
        if (route.spec.method !== method) continue;
        const match = route.regex.exec(pathname);
        if (!match) continue;

        const minRole = route.spec.minRole ?? "member";
        if (!rbacRoleSatisfies(ctx.role, minRole)) {
          return jsonResponse(
            {
              code: "FORBIDDEN",
              message: `Role '${ctx.role}' does not satisfy required role '${minRole}'.`,
            },
            403,
          );
        }

        const params: Record<string, string> = {};
        for (let i = 0; i < route.paramNames.length; i += 1) {
          const name = route.paramNames[i];
          const raw = match[i + 1];
          if (name !== undefined && raw !== undefined) {
            params[name] = decodeURIComponent(raw);
          }
        }

        try {
          return await route.spec.handler({
            request,
            params,
            query: url.searchParams,
            ctx,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : "Module route error";
          return jsonResponse({ code: "MODULE_ROUTE_ERROR", message }, 400);
        }
      }

      return jsonResponse(
        { code: "NOT_FOUND", message: `Module route ${method} ${pathname} not found.` },
        404,
      );
    },
  };
}
