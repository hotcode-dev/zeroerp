import { describe, expect, test } from "bun:test";
import { ENTITY_SCOPE_ARGS, JSON_FLAG, main } from "../src/index.ts";

// Drift guard for the Rung-2 dedupe of the entity-scope citty args: the
// orgId/entityId required-string pair (and the repeated --json flag) are
// single-sourced as ENTITY_SCOPE_ARGS / JSON_FLAG and spread into 8 commands
// (mcp, m, and the 6 procurement list subcommands). bun test erases types,
// so a reverted spread, a divergent inline copy, or an edited shared const is
// only caught by these runtime assertions plus `bun run typecheck` on the
// inferred `defineCommand<const T>` arg types.
type CommandLike = {
  args?: Record<string, Record<string, unknown>>;
  subCommands?: Record<string, CommandLike>;
};

const ENTITY_SCOPE_EXPECTED = {
  orgId: { type: "string", required: true },
  entityId: { type: "string", required: true },
} as const;
const JSON_FLAG_EXPECTED = { json: { type: "boolean", default: false } } as const;

const root = main as unknown as CommandLike;
const sub = (name: string): CommandLike => {
  const cmd = root.subCommands?.[name];
  if (!cmd) throw new Error(`missing top-level command: ${name}`);
  return cmd;
};
const procurementSub = (name: string): CommandLike => {
  const cmd = sub("procurement").subCommands?.[name];
  if (!cmd) throw new Error(`missing procurement subcommand: ${name}`);
  return cmd;
};

const ENTITY_SCOPE_COMMANDS: Array<[string, CommandLike]> = [
  ["mcp", sub("mcp")],
  ["m", sub("m")],
  ["procurement overview", procurementSub("overview")],
  ["procurement po", procurementSub("po")],
  ["procurement pr", procurementSub("pr")],
  ["procurement rfq", procurementSub("rfq")],
  ["procurement grn", procurementSub("grn")],
  ["procurement catalog", procurementSub("catalog")],
];

describe("entity-scope args dedupe (ENTITY_SCOPE_ARGS / JSON_FLAG single source)", () => {
  test("shared consts pin the single-sourced schema", () => {
    expect(ENTITY_SCOPE_ARGS).toEqual(ENTITY_SCOPE_EXPECTED);
    expect(JSON_FLAG).toEqual(JSON_FLAG_EXPECTED);
  });

  test("all 8 entity-scoped commands resolve the required orgId/entityId pair", () => {
    expect(ENTITY_SCOPE_COMMANDS).toHaveLength(8);
    for (const [name, cmd] of ENTITY_SCOPE_COMMANDS) {
      expect(cmd.args?.orgId, name).toEqual(ENTITY_SCOPE_EXPECTED.orgId);
      expect(cmd.args?.entityId, name).toEqual(ENTITY_SCOPE_EXPECTED.entityId);
    }
  });

  test("the 7 json-emitting commands keep the shared --json flag (mcp does not)", () => {
    for (const name of ["m", "overview", "po", "pr", "rfq", "grn", "catalog"]) {
      const cmd = name === "m" ? sub("m") : procurementSub(name);
      expect(cmd.args?.json, name).toEqual(JSON_FLAG_EXPECTED.json);
    }
    expect(sub("mcp").args?.json).toBeUndefined();
  });

  test("per-command extras survive the spread at each call site", () => {
    expect(sub("mcp").args?.apiKeyId).toEqual({ type: "string", default: "cli-stdio" });
    const m = sub("m");
    expect(m.args?.moduleId).toMatchObject({ type: "positional", required: true });
    expect(m.args?.command).toMatchObject({ type: "positional", required: true });
    expect(m.args?.argsJson).toEqual({ type: "string", default: "{}" });
    expect(procurementSub("po").args?.status).toEqual({ type: "string" });
    expect(procurementSub("pr").args?.status).toEqual({ type: "string" });
  });
});
