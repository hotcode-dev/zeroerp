import {
  ModuleNavSlotSchema,
  ModuleSlugSchema,
  type Tier1UiSchema,
  Tier1UiSchemaValidator,
} from "@zeroerp/contracts";
import type { ZeroErpModule } from "@zeroerp/contracts/server";

const SEMVER_SIMPLE_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/**
 * Validates and returns a normative Tier-1 declarative UI screen schema.
 * Rejects path traversal, unknown block types, and invalid field identifiers at definition time.
 */
export function defineTier1Screen(screen: Tier1UiSchema): Tier1UiSchema {
  return Tier1UiSchemaValidator.parse(screen);
}

/**
 * Validates and returns a `ZeroErpModule` definition (slug, semver, nav slots, and Tier-1 screens).
 */
export function defineModule<T extends ZeroErpModule>(mod: T): T {
  ModuleSlugSchema.parse(mod.id);
  if (mod.moduleApiVersion !== 1) {
    throw new Error(
      `Unsupported moduleApiVersion for '${mod.id}': ${String(mod.moduleApiVersion)}`,
    );
  }
  if (!SEMVER_SIMPLE_RE.test(mod.version)) {
    throw new Error(`Invalid semver version '${mod.version}' for module '${mod.id}'`);
  }
  if (mod.ui?.navItems) {
    for (const item of mod.ui.navItems) {
      ModuleNavSlotSchema.parse(item);
    }
  }
  if (mod.ui?.tier1Schemas) {
    for (const schema of mod.ui.tier1Schemas) {
      Tier1UiSchemaValidator.parse(schema);
    }
  }
  return mod;
}
