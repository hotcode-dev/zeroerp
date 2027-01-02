import { type PermissionString, permissionsSatisfy } from "@zeroerp/contracts";
import type { ModuleRouteContext, ModuleRouteHandler } from "@zeroerp/contracts/server";

export type ModuleHttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ModuleRouteSpec {
  readonly method: ModuleHttpMethod;
  readonly path: string; // e.g. "/records" or "/records/:id"
  readonly permission?: PermissionString;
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

/** Single-source 400 VALIDATION_ERROR response (code/message/issues wire shape). */
export function validationResponse(message: string, issues: readonly unknown[]): Response {
  return jsonResponse({ code: "VALIDATION_ERROR", message, issues }, 400);
}

/**
 * Lightweight Web Standard `ModuleRouteHandler` with `:param` matching and
 * mandatory server-side `permission` RBAC enforcement against `ctx.principal.permissions`.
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

        const requiredPermission = route.spec.permission;
        if (
          requiredPermission &&
          !permissionsSatisfy(ctx.principal.permissions, requiredPermission)
        ) {
          return jsonResponse(
            {
              code: "FORBIDDEN_PERMISSION",
              message: `Permission '${requiredPermission}' is required.`,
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
          if (
            err instanceof Error &&
            err.name === "ZodError" &&
            "issues" in err &&
            Array.isArray((err as { issues: unknown }).issues)
          ) {
            const issues = (err as { issues: { path?: PropertyKey[]; message?: string }[] }).issues;
            const summary = issues
              .map((issue) => {
                const field = issue.path?.length ? `${issue.path.map(String).join(".")}: ` : "";
                return `${field}${issue.message ?? "Invalid value"}`;
              })
              .join("; ");
            return validationResponse(summary || "Validation failed.", issues);
          }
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
