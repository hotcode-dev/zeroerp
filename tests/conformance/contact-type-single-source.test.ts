import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ContactTypeSchema } from "@zeroerp/contracts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const PRIMITIVES_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "primitives.ts");
const PORTS_SOURCE = join(REPO_ROOT, "packages", "contracts", "src", "ports.ts");
const CONTACTS_ROUTE_SOURCE = join(REPO_ROOT, "apps", "api", "src", "routes", "contacts.ts");
const MCP_TOOLS_SOURCE = join(REPO_ROOT, "packages", "mcp", "src", "tools.ts");
const CORE_CONTACTS_SERVICE_SOURCE = join(
  REPO_ROOT,
  "packages",
  "core",
  "src",
  "contacts.service.ts",
);
const MIGRATION_0004_SOURCE = join(
  REPO_ROOT,
  "packages",
  "db",
  "migrations",
  "0004_ops_schema.sql",
);
const SPA_CONTACTS_PAGE_SOURCE = join(
  REPO_ROOT,
  "apps",
  "app",
  "src",
  "routes",
  "contacts",
  "+page.svelte",
);

const CONTACT_TYPE_ENUM = 'z.enum(["customer", "vendor", "both"])';
const CONTACT_TYPE_UNION = '"customer" | "vendor" | "both"';

function readSource(path: string): string {
  // Read first, no existsSync pre-check: keeps the test clear of CodeQL's
  // js/file-system-race heuristic (check-then-read on the same path).
  return readFileSync(path, "utf8");
}

function countLiteral(src: string, needle: string): number {
  return src.split(needle).length - 1;
}

/** Extract the quoted values of a `column TEXT NOT NULL CHECK (column IN (...))` clause. */
function checkConstraintValues(sql: string, column: string): string[] {
  const match = sql.match(
    new RegExp(`${column}\\s+TEXT NOT NULL CHECK \\(${column} IN \\(([^)]*)\\)\\)`),
  );
  const inner = match![1]!;
  return [...inner.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

/**
 * Guard for task zf-hdz-58e13b66: the contact-type domain
 * ("customer" | "vendor" | "both") was redefined at four app-code sites —
 * the API POST /contacts body schema, the MCP create_contact tool
 * inputSchema, the McpCreateContactInput port interface and the core
 * ContactService.createContact input type — while its sibling field
 * legalType was already single-sourced via CounterpartyLegalTypeSchema.
 * All four sites now consume the canonical ContactTypeSchema / ContactType
 * from packages/contracts/src/primitives.ts — Ponytail Rung 2: single
 * source of truth. Re-inlining any literal would silently re-diverge the
 * wire format from the DB CHECK constraint (ops.contacts.contact_type,
 * migration 0004) and force lockstep edits across four packages.
 *
 * The true source of the domain values is the ops.contacts CHECK constraint
 * in migration 0004 — the canonical schema options are asserted against it
 * below, and the four sites are pinned by source inspection. Type-level
 * drift guards (Equals<Canonical, field>) live in
 * packages/contracts/test/contact-type-drift.test.ts and
 * packages/core/test/contacts-service-input-contracts.test.ts, where
 * `bun run typecheck` enforces them.
 */
describe("contact type single source of truth (zf-hdz-58e13b66)", () => {
  test("contracts primitives keep the canonical definition (single source)", () => {
    const src = readSource(PRIMITIVES_SOURCE);
    // The canonical enum + meta id + type alias must survive so every
    // consumer (API routes, MCP tools, port types, core service) resolves
    // one contract.
    expect(src).toContain('.enum(["customer", "vendor", "both"])');
    expect(src).toContain('.meta({ id: "ContactType" })');
    expect(src).toContain("export type ContactType = z.infer<typeof ContactTypeSchema>;");
  });

  test("schema options ARE the DB CHECK constraint values (migration 0004)", () => {
    const sql = readSource(MIGRATION_0004_SOURCE);
    const contactTypeValues = checkConstraintValues(sql, "contact_type");
    // Independent pin of the statutory values (order = migration declaration order).
    expect(contactTypeValues).toEqual(["customer", "vendor", "both"]);
    // The canonical schema must never drift from the constraint it mirrors.
    expect(ContactTypeSchema.options).toEqual(contactTypeValues);
  });

  test("api contacts route + mcp create_contact tool use the canonical schema; inline enums are gone", () => {
    for (const path of [CONTACTS_ROUTE_SOURCE, MCP_TOOLS_SOURCE]) {
      const src = readSource(path);
      // The canonical schema is imported from the contracts package.
      expect(src).toContain("ContactTypeSchema,");
      // Removed content is absent: do not reintroduce the inline re-implementations.
      expect(src, "inline contact-type enum was deleted; do not reintroduce it").not.toContain(
        CONTACT_TYPE_ENUM,
      );
      // Exactly one field site each, adjacent structure kept (legalType sibling).
      expect(countLiteral(src, "contactType: ContactTypeSchema,")).toBe(1);
      expect(countLiteral(src, "legalType: CounterpartyLegalTypeSchema,")).toBe(1);
    }
  });

  test("contracts port + core service input consume the canonical type; inline unions are gone", () => {
    for (const path of [PORTS_SOURCE, CORE_CONTACTS_SERVICE_SOURCE]) {
      const src = readSource(path);
      // The canonical type is imported (bare in the ports type-only block,
      // `type`-prefixed in the core service import).
      expect(src).toContain("ContactType,");
      // Removed content is absent: do not reintroduce the inline re-implementations.
      expect(src, "inline contact-type union was deleted; do not reintroduce it").not.toContain(
        CONTACT_TYPE_UNION,
      );
      // Exactly one field site each (McpCreateContactInput, createContact input).
      expect(countLiteral(src, "contactType: ContactType;")).toBe(1);
    }
  });

  test("out-of-scope SPA contact page keeps its local unions untouched", () => {
    // Scope guard: the task covers only the four app-code sites across
    // contracts/core/api/mcp. The SPA page's local UI-state unions are out
    // of scope and must survive verbatim.
    const src = readSource(SPA_CONTACTS_PAGE_SOURCE);
    expect(src).toContain('contact_type: "customer" | "vendor" | "both";');
    expect(src).toContain('$state<"customer" | "vendor" | "both">("vendor")');
  });
});
