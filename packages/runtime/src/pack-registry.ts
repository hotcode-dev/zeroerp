import type { LocalizationPack } from "@zeroerp/contracts/server";

/**
 * Static, immutable in-memory registry of LocalizationPacks (`packApiVersion: 1`).
 * Replaces the Phase 1 dynamic plugin/module dependency graph and `LISTEN/NOTIFY` listener.
 */
export class LocalizationPackRegistry {
  private readonly packs: ReadonlyMap<string, LocalizationPack>;

  constructor(packs: readonly LocalizationPack[]) {
    const map = new Map<string, LocalizationPack>();
    for (const pack of packs) {
      if (pack.kind !== "localization") {
        throw new Error(`Invalid pack kind for "${pack.id}": expected "localization"`);
      }
      if (pack.packApiVersion !== 1) {
        throw new Error(
          `Unsupported packApiVersion ${String(pack.packApiVersion)} for pack "${pack.id}" (expected 1)`,
        );
      }
      if (map.has(pack.id)) {
        throw new Error(`Duplicate LocalizationPack id: "${pack.id}"`);
      }
      map.set(pack.id, pack);
    }
    this.packs = map;
  }

  has(id: string): boolean {
    return this.packs.has(id);
  }

  get(id: string): LocalizationPack {
    const pack = this.packs.get(id);
    if (!pack) {
      throw new Error(`Unknown LocalizationPack: "${id}"`);
    }
    return pack;
  }

  /** Alias for `get(id)` preserving compatibility with untouched Phase 1 callers. */
  getLocalizationPack(id: string): LocalizationPack {
    return this.get(id);
  }

  list(): readonly LocalizationPack[] {
    return [...this.packs.values()];
  }
}
