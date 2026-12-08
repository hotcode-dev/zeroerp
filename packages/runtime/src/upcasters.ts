export type UpcastFn = (payload: Record<string, unknown>) => Record<string, unknown>;

export type UpcastResult =
  | { status: "ok"; schemaVersion: number; payload: Record<string, unknown> }
  | { status: "re_extract_required"; fromVersion: number; targetVersion: number; reason: string };

/**
 * Pure draft JSONB schema upcaster registry (`v1 -> v2 -> current`).
 * Un-upcastable drafts return `re_extract_required` instead of throwing HTTP 500.
 */
export class UpcasterRegistry {
  private readonly chains = new Map<
    string,
    { currentVersion: number; steps: Map<number, UpcastFn> }
  >();

  register(kind: string, currentVersion: number, steps: Record<number, UpcastFn> = {}): void {
    const map = new Map<number, UpcastFn>();
    for (const [k, fn] of Object.entries(steps)) {
      map.set(Number(k), fn);
    }
    this.chains.set(kind, { currentVersion, steps: map });
  }

  upcast(kind: string, schemaVersion: number, payload: Record<string, unknown>): UpcastResult {
    const chain = this.chains.get(kind);
    if (!chain || schemaVersion === chain.currentVersion) {
      return { status: "ok", schemaVersion, payload };
    }
    if (schemaVersion > chain.currentVersion) {
      return {
        status: "re_extract_required",
        fromVersion: schemaVersion,
        targetVersion: chain.currentVersion,
        reason: `Draft schemaVersion ${schemaVersion} is newer than server version ${chain.currentVersion}`,
      };
    }

    let current = { ...payload };
    let ver = schemaVersion;
    while (ver < chain.currentVersion) {
      const fn = chain.steps.get(ver);
      if (!fn) {
        return {
          status: "re_extract_required",
          fromVersion: schemaVersion,
          targetVersion: chain.currentVersion,
          reason: `No upcaster registered for ${kind} v${ver} -> v${ver + 1}`,
        };
      }
      current = fn(current);
      ver += 1;
    }

    return { status: "ok", schemaVersion: ver, payload: current };
  }
}
