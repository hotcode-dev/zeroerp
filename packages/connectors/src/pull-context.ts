import type { CurrencyCode } from "@zeroerp/contracts";

/**
 * Shared credential/currency preamble for both connectors' pullEvents
 * (Ponytail Rung 2: single source). Resolves the run mode, API key, and
 * normalized statement currency from the same input contract; each connector
 * diverges immediately after this preamble (mock builders vs. live APIs).
 */
export function resolvePullContext(input: {
  config: Readonly<Record<string, unknown>>;
  secrets: Readonly<Record<string, string>>;
}): {
  mode: unknown;
  apiKey: string | undefined;
  currency: CurrencyCode;
} {
  const mode = input.config.mode;
  const apiKey = input.secrets.apiKey;
  const currency = (
    typeof input.config.currency === "string" ? input.config.currency.toUpperCase() : "USD"
  ) as CurrencyCode;
  return { mode, apiKey, currency };
}
