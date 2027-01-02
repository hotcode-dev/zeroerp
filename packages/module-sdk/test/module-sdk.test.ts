import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  createModuleRouter,
  createModuleTestHarness,
  defineModule,
  defineTier1Screen,
  jsonResponse,
  Tier1RelativePathSchema,
  validationResponse,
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
            permission: "ext.notes:write",
            fields: [{ name: "title", labelEn: "Title", type: "text", required: true }],
          },
          deleteAction: {
            pathTemplate: "/notes/:id",
            permission: "ext.notes:write",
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
      permissions: [
        { key: "ext.notes:read", labelEn: "Read Notes" },
        { key: "ext.notes:write", labelEn: "Manage Notes" },
      ],
      ui: {
        navItems: [
          {
            id: "notes",
            labelEn: "Notes",
            href: "/modules/ext.notes/notes",
            permission: "ext.notes:read",
            surface: "erp",
          },
        ],
        tier1Schemas: [screen],
      },
      registerRoutes(ctx) {
        return createModuleRouter(ctx, [
          {
            method: "GET",
            path: "/notes",
            permission: "ext.notes:read",
            async handler() {
              const items = await ctx.storage.list({ recordType: "note", limit: 50 });
              return jsonResponse({ items: items.map((r) => ({ id: r.id, ...r.data })) });
            },
          },
          {
            method: "POST",
            path: "/notes",
            permission: "ext.notes:write",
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
            permission: "ext.notes:write",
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

    const harness = createModuleTestHarness(notesModule, {
      permissions: ["ext.notes:read", "ext.notes:write"],
    });

    // Read-only user cannot POST to write-only route
    const forbidden = await harness.request("POST", "/notes", {
      permissions: ["ext.notes:read"],
      body: { title: "Unauthorized" },
    });
    expect(forbidden.status).toBe(403);

    // Writer creates note
    const created = await harness.request("POST", "/notes", {
      body: { title: "Q4 Close Checklist" },
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { id: string; title: string };
    expect(createdBody.title).toBe("Q4 Close Checklist");

    // Read-only user can read
    const listed = await harness.request("GET", "/notes", { permissions: ["ext.notes:read"] });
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

  test("validates Tier-1 form blocks, file_attachment fields, and conditional rowActions", () => {
    const screen = defineTier1Screen({
      schemaVersion: 1,
      id: "claims",
      titleEn: "Claims",
      permission: "ext.claims:read:own",
      blocks: [
        {
          type: "form",
          id: "profile-form",
          titleEn: "My Profile",
          sourcePath: "/me",
          submitPath: "/me",
          method: "PUT",
          permission: "ext.claims:write:own",
          fields: [
            { name: "employeeCode", labelEn: "Code", type: "text", readOnly: true },
            {
              name: "receiptSha256",
              labelEn: "Receipt",
              type: "file_attachment",
              uploadPath: "/receipts",
              accept: "image/*,application/pdf",
            },
          ],
        },
        {
          type: "table",
          id: "claims-table",
          titleEn: "Claims",
          sourcePath: "/claims",
          columns: [{ key: "status", labelEn: "Status", format: "badge" }],
          rowActions: [
            {
              id: "approve",
              labelEn: "Approve",
              method: "POST",
              pathTemplate: "/claims/:id/approve",
              permission: "ext.claims:approve:all",
              visibleWhen: { field: "status", equals: "submitted" },
            },
            {
              id: "reject",
              labelEn: "Reject",
              method: "POST",
              pathTemplate: "/claims/:id/reject",
              permission: "ext.claims:approve:all",
              variant: "destructive",
              promptField: {
                name: "reason",
                labelEn: "Reason",
                required: false,
              },
              visibleWhen: { field: "status", equals: "submitted" },
            },
          ],
        },
      ],
    });
    expect(screen.blocks).toHaveLength(2);

    // Reject path traversal in form submitPath or rowAction pathTemplate
    expect(() =>
      defineTier1Screen({
        schemaVersion: 1,
        id: "bad-form",
        titleEn: "Bad",
        blocks: [
          {
            type: "form",
            id: "f1",
            titleEn: "Bad Form",
            sourcePath: "/me",
            submitPath: "/../admin",
            method: "PUT",
            fields: [{ name: "name", labelEn: "Name", type: "text" }],
          },
        ],
      }),
    ).toThrow();

    expect(() =>
      defineTier1Screen({
        schemaVersion: 1,
        id: "bad-action",
        titleEn: "Bad Action",
        blocks: [
          {
            type: "table",
            id: "t1",
            titleEn: "Bad Table",
            sourcePath: "/claims",
            columns: [{ key: "id", labelEn: "ID" }],
            rowActions: [
              {
                id: "evil",
                labelEn: "Evil",
                method: "POST",
                pathTemplate: "https://evil.example/steal",
              },
            ],
          },
        ],
      }),
    ).toThrow();
  });
});

describe("validationResponse single-source 400 VALIDATION_ERROR helper", () => {
  // The 4 payroll-module guards and the router's caught-ZodError branch all
  // emitted this same wire shape inline (Ponytail Rung 2 dedupe). These tests
  // pin the shared contract so any future divergence fails the suite.
  test("emits 400 with code/message/issues and passes issues through unchanged", async () => {
    const issues = [{ path: ["title"], message: "Required" }];
    const res = validationResponse("Invalid payload.", issues);

    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({
      code: "VALIDATION_ERROR",
      message: "Invalid payload.",
      issues,
    });
  });

  test("accepts an empty issues array and serializes it as-is", async () => {
    const res = validationResponse("Bad body.", []);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: "VALIDATION_ERROR",
      message: "Bad body.",
      issues: [],
    });
  });

  test("router maps a handler-thrown ZodError to the same wire shape", async () => {
    const strictModule = defineModule({
      moduleApiVersion: 1,
      id: "ext.strict",
      version: "0.1.0",
      kind: "feature",
      builtin: false,
      registerRoutes(ctx) {
        return createModuleRouter(ctx, [
          {
            method: "POST",
            path: "/strict",
            async handler({ request }) {
              // Throwing ZodError exercises the router's catch-branch dedupe site.
              z.object({ title: z.string() }).parse(await request.json());
              return jsonResponse({ ok: true });
            },
          },
        ]);
      },
    });

    const harness = createModuleTestHarness(strictModule);
    const res = await harness.request("POST", "/strict", { body: {} });

    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; message: string; issues: unknown[] };
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.message).toContain("title");
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues).toHaveLength(1);
  });
});
