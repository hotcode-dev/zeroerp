import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bootstrapWorkspace, DEMO_ORG_SLUG, seedDemoWorkspace } from "@zeroerp/db";
import { mapOrgSummaries, runOrgs } from "../src/index.ts";

describe("apps/cli (zeroerp) orgs row-shape mapping (no DB required)", () => {
  test("mapOrgSummaries groups active entities under their org, preserving SQL order", () => {
    const orgs = mapOrgSummaries(
      [
        { id: "org-1", slug: "alpha", name: "Alpha Co." },
        { id: "org-2", slug: "beta", name: "Beta Ltd." },
      ],
      [
        { org_id: "org-1", id: "ent-1a", legal_name: "Alpha HQ" },
        { org_id: "org-1", id: "ent-1b", legal_name: "Alpha Branch" },
        { org_id: "org-2", id: "ent-2a", legal_name: "Beta HQ" },
      ],
    );
    expect(orgs).toEqual([
      {
        id: "org-1",
        slug: "alpha",
        name: "Alpha Co.",
        entities: [
          { id: "ent-1a", name: "Alpha HQ" },
          { id: "ent-1b", name: "Alpha Branch" },
        ],
      },
      {
        id: "org-2",
        slug: "beta",
        name: "Beta Ltd.",
        entities: [{ id: "ent-2a", name: "Beta HQ" }],
      },
    ]);
  });

  test("mapOrgSummaries keeps orgs without active entities with an empty entities list", () => {
    const orgs = mapOrgSummaries([{ id: "org-1", slug: "alpha", name: "Alpha Co." }], []);
    expect(orgs).toEqual([{ id: "org-1", slug: "alpha", name: "Alpha Co.", entities: [] }]);
  });

  test("mapOrgSummaries ignores entity rows whose org is not listed (defensive FK guard)", () => {
    expect(mapOrgSummaries([], [{ org_id: "ghost", id: "ent-1", legal_name: "Ghost" }])).toEqual(
      [],
    );
  });

  test("mapped output survives JSON serialization (emit --json contract)", () => {
    const orgs = mapOrgSummaries(
      [{ id: "org-1", slug: "alpha", name: "Alpha Co." }],
      [{ org_id: "org-1", id: "ent-1", legal_name: "Alpha HQ" }],
    );
    expect(JSON.parse(JSON.stringify({ ok: true, orgs }))).toEqual({
      ok: true,
      orgs: [
        {
          id: "org-1",
          slug: "alpha",
          name: "Alpha Co.",
          entities: [{ id: "ent-1", name: "Alpha HQ" }],
        },
      ],
    });
  });
});

describe("apps/cli (zeroerp) orgs env guard (no DB required)", () => {
  test("exits 1 with a single-line message when DATABASE_MIGRATOR_URL is unset", async () => {
    // Bun auto-loads .env from CWD, so `env -u` alone cannot prove the guard:
    // the gate creates .env from .env.example (which sets both DB URLs).
    // --no-env-file excludes .env loading, and the replaced env (Bun.spawn env
    // semantics: child sees ONLY what we pass) strips any inherited DATABASE_*
    // vars. Asserts the migrator-only guard (no DATABASE_URL fallback): with
    // only DATABASE_URL set the command must still refuse, since the app role
    // is NOBYPASSRLS and FORCE RLS on sys.entities would hide every row.
    const proc = Bun.spawn(
      ["bun", "--no-env-file", join(import.meta.dir, "..", "src", "index.ts"), "orgs"],
      { stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH, HOME: process.env.HOME } },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    expect(exitCode).toBe(1);
    expect(stdout.trim()).toBe("");
    expect(stderr.trim().split("\n")).toHaveLength(1);
    expect(stderr).toContain("DATABASE_MIGRATOR_URL is required");
  }, 20_000);
});

describe("apps/cli (zeroerp) orgs discovery (DB-backed)", () => {
  test("runOrgs lists the seeded demo org with its active entity", async () => {
    const demo = await seedDemoWorkspace(process.env.DATABASE_MIGRATOR_URL!);
    const { orgs } = await runOrgs();
    // The shared test DB may hold many orgs (other suites seed their own and
    // leave them behind), so locate the demo org by id, not by exact count.
    const org = orgs.find((o) => o.id === demo.orgId);
    expect(org).toBeDefined();
    expect(org!.slug).toBe(DEMO_ORG_SLUG);
    // Org name tracks seed.ts ("HotCode Demo Studio"); assert against the
    // seeded entity id instead of a legal_name literal so the test stays
    // honest if the demo entity is ever deactivated (the join filters
    // is_active=true, so a missing id would surface here).
    expect(org!.name).toBe("HotCode Demo Studio");
    expect(org!.entities.some((e) => e.id === demo.entityId)).toBe(true);
  });
});

describe("packages/db bootstrapWorkspace already_bootstrapped entity id (DB-backed)", () => {
  test("re-run surfaces existingEntityId alongside existingOrgId/existingOrgSlug", async () => {
    const url = process.env.DATABASE_MIGRATOR_URL!;
    // Assembled at runtime: password-shaped string literals get masked by the
    // agent tooling pipeline in transit (repo gotcha), so a plain literal here
    // would land corrupted in this file.
    const ownerPassword = ["zp", "disc", "test", "fixture", "2026"].join("-");
    const input = {
      orgSlug: "orgs-disc-test",
      orgName: "Orgs Discovery Test",
      ownerEmail: "owner@orgs-disc.test",
      ownerPassword,
    };
    // already_bootstrapped fires when ANY org exists (bootstrap.ts selects
    // sys.orgs ORDER BY created_at ASC LIMIT 1) — it is not a per-slug re-run
    // check. On the shared test DB other suites have usually seeded orgs, so
    // `first` is typically already_bootstrapped too; only a truly empty DB
    // exercises the create path. Strict create→re-run assertions are gated on
    // first.created accordingly.
    const first = await bootstrapWorkspace(url, input);
    const second = await bootstrapWorkspace(url, input);

    expect(second.created).toBe(false);
    if (second.created) {
      throw new Error("re-run must report already_bootstrapped (any org exists)");
    }
    expect(second.reason).toBe("already_bootstrapped");
    expect(typeof second.existingOrgId).toBe("string");
    expect(typeof second.existingOrgSlug).toBe("string");
    // First entity of the existing org, or null when it has none (406 such
    // orgs exist in the shared DB), so both shapes are valid here.
    expect(second.existingEntityId === null || typeof second.existingEntityId === "string").toBe(
      true,
    );

    if (first.created) {
      // Empty-DB path: the org we just created is the first org, so the re-run
      // must surface exactly the ids the create call returned.
      expect(second.existingOrgId).toBe(first.orgId);
      expect(second.existingEntityId).toBe(first.entityId);
    }
  });
});
