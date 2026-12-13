import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  createModuleRouter,
  createModuleTestHarness,
  defineModule,
  defineTier1Screen,
  jsonResponse,
  Tier1RelativePathSchema,
} from "../src/index.ts";

describe("@zeroerp/module-sdk", () => {
  test("rejects path traversal, percent-encoding, and protocol prefixes in Tier-1 paths", () => {
    expect(Tier1RelativePathSchema.safeParse("/records").success).toBe(true);
    expect(Tier1RelativePathSchema.safeParse("/records/:id").success).toBe(true);
    expect(Tier1RelativePathSchema.safeParse("/../admin").success).toBe(false);
    expect(Tier1RelativePathSchema.safeParse("/%2e%2e/admin").success).toBe(false);
    expect(Tier1RelativePathSchema.safeParse("//evil.example/x").success).toBe(false);
    expect(Tier1RelativePathSchema.safeParse("https://evil.example/x").success).toBe(false);
    expect(Tier1RelativePathSchema.safeParse("javascript:alert(1)").success).toBe(false);
    expect(Tier1RelativePathSchema.safeParse("/records?x=1").success).toBe(false);
  });

  test("enforces server-side RBAC, scoped storage, MCP tools, and CLI commands via harness", async () => {
    const screen = defineTier1Screen({
      schemaVersion: 1,
      id: "notes",
      titleEn: "Notes",
      blocks: [
        {
          type: "table",
          id: "notes-table",
          titleEn: "Notes",
          sourcePath: "/notes",
          columns: [{ key: "title", labelEn: "Title" }],
          createForm: {
            buttonLabelEn: "New Note",
            titleEn: "Create Note",
            submitPath: "/notes",
            minRole: "accountant",
            fields: [{ name: "title", labelEn: "Title", type: "text", required: true }],
          },
          deleteAction: {
            pathTemplate: "/notes/:id",
            minRole: "accountant",
            confirmEn: "Delete note?",
          },
        },
      ],
    });

    const notesModule = defineModule({
      moduleApiVersion: 1,
      id: "ext.notes",
      version: "0.1.0",
      kind: "feature",
      builtin: false,
      ui: {
        navItems: [{ id: "notes", labelEn: "Notes", href: "/modules/ext.notes/notes" }],
        tier1Schemas: [screen],
      },
      registerRoutes(ctx) {
        return createModuleRouter(ctx, [
          {
            method: "GET",
            path: "/notes",
            minRole: "member",
            async handler() {
              const items = await ctx.storage.list({ recordType: "note", limit: 50 });
              return jsonResponse({ items: items.map((r) => ({ id: r.id, ...r.data })) });
            },
          },
          {
            method: "POST",
            path: "/notes",
            minRole: "accountant",
            async handler({ request }) {
              const body = z.object({ title: z.string().min(1) }).parse(await request.json());
              const rec = await ctx.storage.put({
                recordType: "note",
                schemaVersion: 1,
                data: { title: body.title },
              });
              return jsonResponse({ id: rec.id, ...rec.data }, 201);
            },
          },
          {
            method: "DELETE",
            path: "/notes/:id",
            minRole: "accountant",
            async handler({ params }) {
              const ok = await ctx.storage.delete("note", params.id ?? "");
              return jsonResponse({ ok }, ok ? 200 : 404);
            },
          },
        ]);
      },
      registerMcpTools() {
        return [
          {
            name: "list_notes",
            description: "List module notes",
            inputSchema: z.object({}),
            readOnly: true,
            async execute(_args, ctx) {
              const items = (await ctx.storage?.list({ recordType: "note", limit: 20 })) ?? [];
              return { markdown: `Found ${items.length} notes` };
            },
          },
        ];
      },
      registerCliCommands() {
        return [
          {
            name: "list",
            description: "List notes",
            async run(_args, ctx) {
              const items = await ctx.storage.list({ recordType: "note", limit: 20 });
              return { count: items.length };
            },
          },
        ];
      },
    });

    const harness = createModuleTestHarness(notesModule, { role: "accountant" });

    // Member cannot POST to accountant-only route
    const forbidden = await harness.request("POST", "/notes", {
      role: "member",
      body: { title: "Unauthorized" },
    });
    expect(forbidden.status).toBe(403);

    // Accountant creates note
    const created = await harness.request("POST", "/notes", {
      body: { title: "Q4 Close Checklist" },
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { id: string; title: string };
    expect(createdBody.title).toBe("Q4 Close Checklist");

    // Member can read
    const listed = await harness.request("GET", "/notes", { role: "member" });
    expect(listed.status).toBe(200);
    const listedBody = (await listed.json()) as { items: Array<{ id: string; title: string }> };
    expect(listedBody.items).toHaveLength(1);

    // MCP tool reads scoped storage
    const tools = harness.getMcpTools();
    expect(tools).toHaveLength(1);
    const mcpRes = await tools[0]!.execute(
      {},
      {
        gateway: { orgId: harness.orgId, entityId: harness.entityId } as never,
        storage: harness.storage,
      },
    );
    expect(mcpRes.markdown).toBe("Found 1 notes");

    // CLI command runs against scoped storage
    const cliRes = await harness.runCliCommand("list");
    expect(cliRes).toEqual({ count: 1 });

    // Delete works
    const deleted = await harness.request("DELETE", `/notes/${createdBody.id}`);
    expect(deleted.status).toBe(200);
  });
});
