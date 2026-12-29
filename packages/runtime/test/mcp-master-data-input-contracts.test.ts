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

// Exact type equality via the conditional-type identity trick. TypeScript
// method parameters are bivariant under `implements`, so an inline shape
// re-declared on either the port or the implementation could silently drift
// WIDER than the canonical contract with no error — a data-integrity hazard on
// the financial master-data surface (accounts/contacts/items).
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails `bun run typecheck` with
// TS2344 ("Type 'false' does not satisfy the constraint 'true'"). An earlier
// `true as Equals<X, Y>` cast enforced nothing — TypeScript permits `true as
// false`, and the cast is erased at runtime — so the guards below replace it.
type Assert<T extends true> = T;

// Port-side guards: McpGatewayPort's declared parameters must be exactly the
// canonical named input types. Each alias breaks typecheck (TS2344) the moment
// the port re-inlines, widens, or narrows one of these shapes.
type _GuardPortCreateAccount = Assert<
  Equals<McpCreateAccountInput, Parameters<McpGatewayPort["createAccount"]>[0]>
>;
type _GuardPortCreateContact = Assert<
  Equals<McpCreateContactInput, Parameters<McpGatewayPort["createContact"]>[0]>
>;
type _GuardPortUpdateContact = Assert<
  Equals<McpUpdateContactInput, Parameters<McpGatewayPort["updateContact"]>[0]>
>;
type _GuardPortCreateItem = Assert<
  Equals<McpCreateItemInput, Parameters<McpGatewayPort["createItem"]>[0]>
>;
type _GuardPortUpdateItem = Assert<
  Equals<McpUpdateItemInput, Parameters<McpGatewayPort["updateItem"]>[0]>
>;

// Implementation-side guards: DbMcpGateway's accepted parameters must be
// exactly the canonical named input types. Bivariance would otherwise let the
// implementation drift wider than the schema the LLM sees over MCP.
type _GuardImplCreateAccount = Assert<
  Equals<McpCreateAccountInput, Parameters<DbMcpGateway["createAccount"]>[0]>
>;
type _GuardImplCreateContact = Assert<
  Equals<McpCreateContactInput, Parameters<DbMcpGateway["createContact"]>[0]>
>;
type _GuardImplUpdateContact = Assert<
  Equals<McpUpdateContactInput, Parameters<DbMcpGateway["updateContact"]>[0]>
>;
type _GuardImplCreateItem = Assert<
  Equals<McpCreateItemInput, Parameters<DbMcpGateway["createItem"]>[0]>
>;
type _GuardImplUpdateItem = Assert<
  Equals<McpUpdateItemInput, Parameters<DbMcpGateway["updateItem"]>[0]>
>;

describe("MCP master-data input contracts — single source of truth", () => {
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
