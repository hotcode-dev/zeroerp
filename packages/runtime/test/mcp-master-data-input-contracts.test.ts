import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import type {
  McpCreateAccountInput,
  McpCreateContactInput,
  McpCreateItemInput,
  McpGatewayPort,
  McpUpdateContactInput,
  McpUpdateItemInput,
} from "@zeroerp/contracts/server";
import type { ZeroErpKysely } from "@zeroerp/db";
import type { DraftService } from "../src/drafts.service.ts";
import { DbMcpGateway } from "../src/mcp-gateway.ts";

// Exact type equality. TypeScript method parameters are bivariant under
// `implements`, so an inline shape re-declared on either the port or the
// implementation could silently drift WIDER than the canonical contract with no
// type error — a real data-integrity hazard on the financial master-data
// surface. Pinning exact equality between the canonical named type, the port's
// declared parameter, and DbMcpGateway's accepted parameter makes any re-inline
// / widening / narrowing resolve to `false`, which fails `bun run typecheck`.
// The drift hazard is therefore closed at compile time, not by review.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

describe("MCP master-data input contracts — single source of truth", () => {
  test("McpGatewayPort parameters are exactly the canonical named input types", () => {
    const account = true as Equals<
      McpCreateAccountInput,
      Parameters<McpGatewayPort["createAccount"]>[0]
    >;
    const contact = true as Equals<
      McpCreateContactInput,
      Parameters<McpGatewayPort["createContact"]>[0]
    >;
    const updateContact = true as Equals<
      McpUpdateContactInput,
      Parameters<McpGatewayPort["updateContact"]>[0]
    >;
    const item = true as Equals<McpCreateItemInput, Parameters<McpGatewayPort["createItem"]>[0]>;
    const updateItem = true as Equals<
      McpUpdateItemInput,
      Parameters<McpGatewayPort["updateItem"]>[0]
    >;

    expect([account, contact, updateContact, item, updateItem]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  test("DbMcpGateway implementation parameters are exactly the canonical named input types", () => {
    const account = true as Equals<
      McpCreateAccountInput,
      Parameters<DbMcpGateway["createAccount"]>[0]
    >;
    const contact = true as Equals<
      McpCreateContactInput,
      Parameters<DbMcpGateway["createContact"]>[0]
    >;
    const updateContact = true as Equals<
      McpUpdateContactInput,
      Parameters<DbMcpGateway["updateContact"]>[0]
    >;
    const item = true as Equals<McpCreateItemInput, Parameters<DbMcpGateway["createItem"]>[0]>;
    const updateItem = true as Equals<
      McpUpdateItemInput,
      Parameters<DbMcpGateway["updateItem"]>[0]
    >;

    expect([account, contact, updateContact, item, updateItem]).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
  });

  test("DbMcpGateway still exposes the master-data CRUD methods after the refactor", () => {
    // The constructor only stores its dependencies (empty body), so stubs are
    // safe here — no transaction is opened until a method is invoked.
    const gateway = new DbMcpGateway(
      undefined as unknown as ZeroErpKysely,
      undefined as unknown as DraftService,
      newUuidV7(),
      newUuidV7(),
      "master-data-input-contracts",
    );

    expect(typeof gateway.createAccount).toBe("function");
    expect(typeof gateway.createContact).toBe("function");
    expect(typeof gateway.updateContact).toBe("function");
    expect(typeof gateway.createItem).toBe("function");
    expect(typeof gateway.updateItem).toBe("function");
  });
});
