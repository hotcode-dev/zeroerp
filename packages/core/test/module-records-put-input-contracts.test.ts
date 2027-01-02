import { describe, expect, test } from "bun:test";
import { newUuidV7 } from "@zeroerp/contracts";
import type { ModuleStoragePort, ModuleStoragePutInput } from "@zeroerp/contracts/server";
import type { ZeroErpKysely } from "@zeroerp/db";
import { InMemoryModuleStorage } from "@zeroerp/module-sdk";
import { ModuleRecordsService } from "../src/module-records.service.ts";

// Exact type equality via the conditional-type identity trick (same convention
// as packages/runtime/test/mcp-master-data-input-contracts.test.ts).
// ModuleStoragePort.put's parameters are bivariant under `implements`, so an
// inline shape re-declared on the port or either implementation could silently
// drift WIDER than the canonical contract with no error — a drift hazard on
// the module record storage surface (put is the only write path into
// ops.module_records). bun test erases types, so only `bun run typecheck`
// catches drift; the guards below make that enforcement explicit.
type Equals<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends <T>() => T extends Y ? 1 : 2 ? true : false;

// Constraint-based assertion that typecheck ENFORCES: `Assert<T>` requires T to
// satisfy `extends true`, so a `false` result fails `bun run typecheck` with
// TS2344 ("Type 'false' does not satisfy the constraint 'true'").
type Assert<T extends true> = T;

// Port-side guard: ModuleStoragePort.put must accept exactly the canonical
// named input type. The alias breaks typecheck (TS2344) the moment the port
// re-inlines, widens, or narrows the shape.
type _GuardPortPut = Assert<Equals<ModuleStoragePutInput, Parameters<ModuleStoragePort["put"]>[0]>>;

// Implementation-side guards: both ModuleStoragePort implementations must
// accept exactly the canonical named input type — no inline copies may remain.
type _GuardCorePut = Assert<
  Equals<ModuleStoragePutInput, Parameters<ModuleRecordsService["put"]>[0]>
>;
type _GuardSdkPut = Assert<
  Equals<ModuleStoragePutInput, Parameters<InMemoryModuleStorage["put"]>[0]>
>;

describe("ModuleStoragePort.put input — single source of truth", () => {
  test("both implementations still expose the full storage port surface", () => {
    // ModuleRecordsService's constructor only stores its dependencies and
    // InMemoryModuleStorage's only stores a module id (empty bodies), so stub
    // construction is safe — no transaction is opened until a method is invoked.
    const service = new ModuleRecordsService(undefined as unknown as ZeroErpKysely, {
      orgId: newUuidV7(),
      entityId: newUuidV7(),
      moduleId: "put-input-guard",
    });
    const memory = new InMemoryModuleStorage("put-input-guard");

    for (const port of [service, memory] as const) {
      expect(typeof port.put).toBe("function");
      expect(typeof port.get).toBe("function");
      expect(typeof port.list).toBe("function");
      expect(typeof port.delete).toBe("function");
      expect(typeof port.restore).toBe("function");
    }
  });
});
