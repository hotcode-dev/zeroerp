export * from "./secret-resolver.ts";
export * from "./stripe.connector.ts";
export * from "./wise.connector.ts";

import type { ExternalConnector } from "@zeroerp/contracts/server";
import { stripeConnector } from "./stripe.connector.ts";
import { wiseConnector } from "./wise.connector.ts";

export const BUILTIN_CONNECTORS: readonly ExternalConnector[] = [stripeConnector, wiseConnector];
