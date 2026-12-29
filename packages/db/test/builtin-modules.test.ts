import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import type pg from "pg";
import { BUILTIN_MODULES, enableBuiltinModules } from "../src/builtin-modules.ts";

/** Collapse all whitespace so SQL comparison is indentation-insensitive. */
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

const EXPECTED_INSERT_SQL = norm(
  `INSERT INTO sys.org_modules (org_id, module_id, builtin, enabled, enabled_at)
   VALUES ($1, $2, true, true, now())
   ON CONFLICT (org_id, module_id) DO NOTHING`,
);

interface StubQuery {
  sql: string;
  params: unknown[];
}

function makeStubClient(): { client: pg.Client; queries: StubQuery[] } {
  const queries: StubQuery[] = [];
  const client = {
    async query(sql: string, params: unknown[]) {
      queries.push({ sql, params });
      return { rows: [] };
    },
  } as unknown as pg.Client;
  return { client, queries };
}

describe("builtin module enablement (shared bootstrap/seed helper)", () => {
  it("exposes exactly the five builtin module ids, in order", () => {
    expect([...BUILTIN_MODULES]).toEqual([
      "core.ledger",
      "core.parties",
      "core.invoicing",
      "core.expenses",
      "core.settlements",
    ]);
  });

  it("enableBuiltinModules runs one idempotent INSERT per builtin module, in list order", async () => {
    const { client, queries } = makeStubClient();
    const orgId = "org-123";

    await enableBuiltinModules(client, orgId);

    expect(queries).toHaveLength(BUILTIN_MODULES.length);
    queries.forEach((q, i) => {
      expect(norm(q.sql)).toBe(EXPECTED_INSERT_SQL);
      expect(q.params).toEqual([orgId, BUILTIN_MODULES[i]]);
    });
  });

  it("only enables builtin modules — never pack modules or other queries", async () => {
    const { client, queries } = makeStubClient();

    await enableBuiltinModules(client, "org-456");

    for (const q of queries) {
      expect(norm(q.sql)).not.toContain("pack");
      expect(q.params.every((p) => typeof p === "string" && !String(p).includes("pack"))).toBe(
        true,
      );
    }
  });

  it("bootstrap.ts and seed.ts single-source the list and loop via the shared helper", () => {
    const files = ["bootstrap.ts", "seed.ts"].map((f) =>
      readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8"),
    );

    for (const src of files) {
      // No local copies of the constant or the enable loop may remain.
      expect(src).not.toContain("const BUILTIN_MODULES");
      expect(src).not.toContain("for (const moduleId of BUILTIN_MODULES)");
      // The shared helper must be imported and called.
      expect(src).toContain('import { enableBuiltinModules } from "./builtin-modules.ts"');
      expect(src).toContain("await enableBuiltinModules(client, orgId)");
    }
  });
});
