import type { z } from "zod";
import type {
  McpGatewayPort,
  ModuleAttachmentPort,
  ModuleDraftStagingPort,
  ModuleStoragePort,
  PdfRendererPort,
  TaxSnapshotQueryPort,
} from "./ports.ts";
import type {
  CurrencyCode,
  DecimalString,
  FiscalDate,
  ModuleSlug,
  PermissionString,
  UUIDv7,
} from "./primitives.ts";
import type { ModuleNavSlot, Tier1UiSchema, Tier2HtmlJsPage } from "./ui-schema.ts";

export type { Tier2HtmlJsPage } from "./ui-schema.ts";

export type { ModuleNavSlot, Tier1UiSchema };

export interface ModuleServiceAccessor {
  getService<T = Record<string, unknown>>(moduleId: ModuleSlug): T;
}

export interface ModuleServiceContext {
  readonly orgId: UUIDv7;
  readonly modules: ModuleServiceAccessor;
  readonly storage: ModuleStoragePort;
}

export interface ModuleRouteHandler {
  fetch(request: Request): Response | Promise<Response>;
}

export interface ModuleRoutePrincipal {
  readonly userId: UUIDv7;
  readonly permissions: readonly string[];
  hasPermission(permission: string): boolean;
}

export interface ModuleRouteContext {
  readonly orgId: UUIDv7;
  readonly entityId: UUIDv7;
  readonly principal: ModuleRoutePrincipal;
  readonly modules: ModuleServiceAccessor;
  readonly storage: ModuleStoragePort;
  readonly drafts?: ModuleDraftStagingPort;
  readonly attachments?: ModuleAttachmentPort;
  readonly pdfRenderer?: PdfRendererPort;
  readonly config?: Record<string, unknown>;
  readonly ledger?: {
    listAccountCodes(): Promise<readonly string[]>;
  };
  readonly users?: {
    listOrgUsers(): Promise<
      readonly {
        id: UUIDv7;
        email: string;
        displayName: string | null;
        isActive: boolean;
      }[]
    >;
  };
}

export interface ModuleDraftContext {
  readonly orgId: UUIDv7;
  readonly entityId: UUIDv7;
  readonly modules: ModuleServiceAccessor;
  readonly storage: ModuleStoragePort;
}

export type DraftHandlerMap = Readonly<
  Record<
    string,
    (payload: Record<string, unknown>, ctx: ModuleDraftContext) => Promise<Record<string, unknown>>
  >
>;

export type ReadOnlyModuleStoragePort = Pick<ModuleStoragePort, "get" | "list">;

export interface McpToolRegistrationContext {
  readonly gateway: McpGatewayPort;
  readonly taxSnapshots?: TaxSnapshotQueryPort;
  readonly storage?: ReadOnlyModuleStoragePort;
}

export interface ModuleCliContext {
  readonly orgId: UUIDv7;
  readonly entityId: UUIDv7;
  readonly storage: ModuleStoragePort;
  readonly json: boolean;
}

export interface ModuleSkillDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly instructionsMarkdown: string;
}

export interface ModuleCliCommand {
  readonly name: string;
  readonly description: string;
  readonly argsSchema?: z.ZodType;
  run(args: Record<string, unknown>, ctx: ModuleCliContext): Promise<unknown>;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: z.ZodType;
  readonly readOnly: boolean;
  execute(
    args: unknown,
    ctx: McpToolRegistrationContext,
  ): Promise<{ markdown: string; approvalUrl?: string }>;
}

export interface ModuleRecordSchemaSpec {
  readonly currentVersion: number;
  readonly schema: z.ZodType;
  readonly upcasters?: Readonly<Record<number, (raw: unknown) => unknown>>;
}

export interface ModulePermissionDefinition {
  readonly key: PermissionString;
  readonly labelEn: string;
  readonly labelLocal?: string;
  readonly descriptionEn?: string;
  readonly scope?: "org" | "entity" | "own";
}

export interface ModuleContributedRoleDefinition {
  readonly slug: string;
  readonly name: string;
  readonly description?: string;
  readonly permissions: readonly PermissionString[];
}

export type LocaleCode = string;
export type ModuleTranslationCatalog = Readonly<Record<string, string>>;
export type ModuleTranslations = Readonly<Record<LocaleCode, ModuleTranslationCatalog>>;

export interface ZeroErpModule {
  readonly moduleApiVersion: 1;
  readonly id: ModuleSlug;
  readonly description?: string;
  readonly translations?: ModuleTranslations;
  readonly packageName?: string;
  readonly version: string;
  readonly kind: "system" | "feature" | "localization" | "connector";
  readonly builtin: boolean;
  readonly requires?: Readonly<Record<ModuleSlug, string>>;
  readonly optionalRequires?: Readonly<Record<ModuleSlug, string>>;
  readonly configSchema?: z.ZodType;
  readonly partyExtensionSchema?: z.ZodType;
  readonly documentExtensionSchema?: z.ZodType;
  readonly recordSchemas?: Readonly<Record<string, ModuleRecordSchemaSpec>>;
  readonly permissions?: readonly ModulePermissionDefinition[];
  readonly contributedRoles?: readonly ModuleContributedRoleDefinition[];
  readonly defaultRoleGrants?: Readonly<Record<string, readonly PermissionString[]>>;
  provideServices?(ctx: ModuleServiceContext): Record<string, unknown>;
  registerRoutes?(ctx: ModuleRouteContext): ModuleRouteHandler;
  registerDraftHandlers?(ctx: ModuleDraftContext): DraftHandlerMap;
  registerMcpTools?(ctx: McpToolRegistrationContext): readonly McpToolDefinition[];
  registerCliCommands?(): readonly ModuleCliCommand[];
  readonly skills?: readonly ModuleSkillDefinition[];
  readonly ui?: {
    navItems?: readonly ModuleNavSlot[];
    tier1Schemas?: readonly Tier1UiSchema[];
    tier2Pages?: readonly Tier2HtmlJsPage[];
  };
}

export interface NormalizedConnectorEvent {
  readonly externalEventId: string;
  readonly eventDate: FiscalDate;
  readonly amountTx: DecimalString;
  readonly currency: CurrencyCode;
  readonly description: string;
  readonly reference?: string;
  readonly feeTx?: DecimalString;
  readonly rawPayload: Record<string, unknown>;
}

export interface ExternalConnector extends ZeroErpModule {
  readonly kind: "connector";
  readonly connectorApiVersion: 1;
  readonly provider: string;
  verifyWebhook?(
    req: Request,
    rawBody: ArrayBuffer,
    secrets: Readonly<Record<string, string>>,
  ): Promise<boolean>;
  parseWebhookEvent?(rawBody: string): NormalizedConnectorEvent[];
  pullEvents?(input: {
    config: Readonly<Record<string, unknown>>;
    secrets: Readonly<Record<string, string>>;
    cursor: Readonly<Record<string, unknown>>;
    sinceDate?: FiscalDate;
    maxPages?: number;
  }): Promise<{
    events: NormalizedConnectorEvent[];
    nextCursor: Record<string, unknown>;
    hasMore: boolean;
  }>;
}
