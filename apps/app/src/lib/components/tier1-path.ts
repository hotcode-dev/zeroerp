import { Tier1RelativePathSchema } from "@zeroerp/contracts";

/**
 * Strictly confines a Tier-1 declarative UI path under `/api/v1/m/<moduleId>/...`.
 * Rejects `..`, `//`, `%`, query strings, and protocol prefixes, and URL-encodes
 * any `:param` interpolations to prevent path traversal or injection.
 */
export function resolveTier1ModulePath(
  moduleId: string,
  relativePath: string,
  params?: Readonly<Record<string, string>>,
): string {
  const validated = Tier1RelativePathSchema.parse(relativePath);
  const interpolated = validated.replace(/:([a-zA-Z0-9_]+)/g, (_match, key: string) => {
    const val = params?.[key];
    if (val === undefined || val === "") {
      throw new Error(`Missing required path parameter ':${key}'`);
    }
    return encodeURIComponent(String(val));
  });
  const prefix = `/api/v1/m/${encodeURIComponent(moduleId)}`;
  const fullPath = `${prefix}${interpolated}`;
  const parsed = new URL(fullPath, "http://zeroerp.local");
  if (!parsed.pathname.startsWith(`${prefix}/`) && parsed.pathname !== prefix) {
    throw new Error(`Resolved path escaped module boundary: ${parsed.pathname}`);
  }
  return parsed.pathname;
}
