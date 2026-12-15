import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BUILTIN_CONNECTORS } from "@zeroerp/connectors";
import { newUuidV7 } from "@zeroerp/contracts";
import { budgetsModule, payrollModule, peopleModule, reimbursementsModule } from "@zeroerp/core";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx } from "@zeroerp/db";
import { globalLocalizationPack } from "@zeroerp/pack-global";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, encryptSecret } from "@zeroerp/runtime";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createApiApp } from "../../../../apps/api/src/app.ts";
import { AuthService } from "../../../../apps/api/src/services/auth.service.ts";

export interface E2ESessionMetadata {
  baseUrl: string;
  mockIssuerUrl: string;
  orgId: string;
  orgSlug: string;
  entityId: string;
  owner: {
    userId: string;
    email: string;
    password: string;
    cookieToken: string;
  };
  employee: {
    userId: string;
    email: string;
    password: string;
    cookieToken: string;
  };
  ssoUser: {
    email: string;
    name: string;
  };
  storageStatePath: string;
  employeeStorageStatePath: string;
  routes: string[];
}

export const E2E_SESSION_FILE = resolve(process.cwd(), "test-results/e2e-session.json");
export const OWNER_STORAGE_STATE_FILE = resolve(
  process.cwd(),
  "test-results/owner-storage-state.json",
);
export const EMPLOYEE_STORAGE_STATE_FILE = resolve(
  process.cwd(),
  "test-results/employee-storage-state.json",
);

const APP_URL =
  process.env.DATABASE_URL ?? "postgres://zeroerp_app:zeroerp_app_dev@localhost:5432/zeroerp";
const MCP_URL =
  process.env.DATABASE_MCP_URL ??
  "postgres://zeroerp_mcp_ro_draft:zeroerp_mcp_dev@localhost:5432/zeroerp";
const WORKER_URL =
  process.env.DATABASE_WORKER_URL ??
  "postgres://zeroerp_worker_ro_draft:zeroerp_worker_dev@localhost:5432/zeroerp";

async function startMockOidcServer(ssoEmail: string, ssoName: string) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const publicJwk = await exportJWK(publicKey);
  publicJwk.kid = "e2e-oidc-key-1";
  publicJwk.alg = "RS256";
  publicJwk.use = "sig";

  const codeToNonce = new Map<string, string>();
  const codeToClient = new Map<string, string>();

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const origin = `http://127.0.0.1:${server.port}`;

      if (url.pathname === "/.well-known/openid-configuration") {
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          jwks_uri: `${origin}/.well-known/jwks.json`,
        });
      }
      if (url.pathname === "/.well-known/jwks.json") {
        return Response.json({ keys: [publicJwk] });
      }
      if (url.pathname === "/authorize") {
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const state = url.searchParams.get("state") ?? "";
        const nonce = url.searchParams.get("nonce") ?? "";
        const clientId = url.searchParams.get("client_id") ?? "e2e-client";
        const code = `e2e-code-${randomBytes(8).toString("hex")}`;
        codeToNonce.set(code, nonce);
        codeToClient.set(code, clientId);
        const target = new URL(redirectUri);
        target.searchParams.set("code", code);
        target.searchParams.set("state", state);
        return Response.redirect(target.toString(), 302);
      }
      if (url.pathname === "/token" && req.method === "POST") {
        const form = new URLSearchParams(await req.text());
        const code = form.get("code") ?? "";
        const nonce = codeToNonce.get(code) ?? "";
        const clientId = codeToClient.get(code) ?? "e2e-client";
        const idToken = await new SignJWT({
          email: ssoEmail,
          email_verified: true,
          name: ssoName,
          nonce,
        })
          .setProtectedHeader({ alg: "RS256", kid: "e2e-oidc-key-1" })
          .setIssuer(origin)
          .setSubject(`e2e-sub-${ssoEmail}`)
          .setAudience(clientId)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(privateKey);

        return Response.json({
          access_token: `e2e-access-${randomBytes(8).toString("hex")}`,
          token_type: "Bearer",
          expires_in: 300,
          id_token: idToken,
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  return { server, issuerUrl: `http://127.0.0.1:${server.port}` };
}

async function main() {
  const port = Number(process.env.E2E_PORT ?? "4177");
  const baseUrl = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;
  const staticSpaDir = resolve(process.cwd(), "apps/app/build");

  if (!existsSync(resolve(staticSpaDir, "index.html"))) {
    throw new Error(
      `Built SPA not found at ${staticSpaDir}/index.html. Run 'bun run build' before E2E.`,
    );
  }

  const db = createZeroErpDb({ appUrl: APP_URL, mcpUrl: MCP_URL, workerUrl: WORKER_URL });
  const blobStore = new LocalFsBlobStore("/tmp/zeroerp-e2e-blobs");
  const secretsKey = randomBytes(32).toString("hex");
  const jwtSecret = "e2e-only-jwt-secret-key-0123456789abcdef";

  const orgId = newUuidV7();
  const suffix = orgId.slice(-8);
  const orgSlug = `e2e-${suffix}`;
  const domain = `e2e-${suffix}.acme.test`;
  const entityId = newUuidV7();
  const ownerId = newUuidV7();
  const employeeId = newUuidV7();
  const ownerEmail = `owner@${domain}`;
  const ownerPassword = "OwnerPassword123!";
  const employeeEmail = `alice@${domain}`;
  const employeePassword = "AlicePassword123!";

  const { server: mockOidcServer, issuerUrl: mockIssuerUrl } = await startMockOidcServer(
    employeeEmail,
    "Alice Employee",
  );

  const runtime = createZeroErpRuntime({
    db,
    blobStore,
    packs: [thaiLocalizationPack, globalLocalizationPack],
    modules: [
      budgetsModule,
      peopleModule,
      reimbursementsModule,
      payrollModule,
      ...BUILTIN_CONNECTORS,
    ],
    pdfRenderer: {
      async render(input) {
        const content = `%PDF-1.4\n% ZeroERP E2E Payslip: ${String(input.data.employeeName ?? "")} Net=${String(input.data.netPay ?? "")}\n`;
        return new TextEncoder().encode(content);
      },
    },
  });

  // Seed isolated org, entity, users, roles, COA, fiscal period, modules, and OIDC provider
  await db.db
    .insertInto("sys.orgs")
    .values({ id: orgId, name: `Acme E2E ${suffix}`, slug: orgSlug })
    .execute();

  const [ownerHash, employeeHash] = await Promise.all([
    Bun.password.hash(ownerPassword),
    Bun.password.hash(employeePassword),
  ]);

  await db.db
    .insertInto("sys.users")
    .values([
      {
        id: ownerId,
        email: ownerEmail,
        email_normalized: ownerEmail,
        password_hash: ownerHash,
        display_name: "Carol Owner",
        locale: "en",
        default_view: "founder",
      },
      {
        id: employeeId,
        email: employeeEmail,
        email_normalized: employeeEmail,
        password_hash: employeeHash,
        display_name: "Ms. Alice Somchai",
        locale: "en",
        default_view: "founder",
      },
    ])
    .execute();

  const ownerRoleId = newUuidV7();
  const employeeRoleId = newUuidV7();

  await runInOrgTx(db.db, orgId, async (tx) => {
    await tx
      .insertInto("sys.entities")
      .values({
        id: entityId,
        org_id: orgId,
        legal_name: "Acme TH Co., Ltd.",
        legal_type: "thai_co_ltd",
        functional_currency: "THB",
        functional_currency_scale: 2,
        active_pack_id: "pack.th",
        branch_code: "00000",
        timezone: "Asia/Bangkok",
        is_active: true,
      })
      .execute();

    await tx
      .insertInto("sys.roles")
      .values([
        {
          id: ownerRoleId,
          org_id: orgId,
          slug: "owner",
          name: "Owner",
          description: "Full access owner",
          is_system: true,
          is_locked: true,
        },
        {
          id: employeeRoleId,
          org_id: orgId,
          slug: "employee",
          name: "Employee",
          description: "Employee self-service portal role",
          is_system: true,
          is_locked: false,
        },
      ])
      .execute();

    await tx
      .insertInto("sys.role_permissions")
      .values([
        { org_id: orgId, role_id: ownerRoleId, permission: "*" },
        { org_id: orgId, role_id: employeeRoleId, permission: "ext.people:read:own" },
        { org_id: orgId, role_id: employeeRoleId, permission: "ext.people:write:own" },
        { org_id: orgId, role_id: employeeRoleId, permission: "ext.reimbursements:read:own" },
        { org_id: orgId, role_id: employeeRoleId, permission: "ext.reimbursements:submit:own" },
        { org_id: orgId, role_id: employeeRoleId, permission: "ext.payroll:read:own" },
      ])
      .execute();

    const ownerMembershipId = newUuidV7();
    const empMembershipId = newUuidV7();
    await tx
      .insertInto("sys.org_memberships")
      .values([
        { id: ownerMembershipId, org_id: orgId, user_id: ownerId, is_active: true },
        { id: empMembershipId, org_id: orgId, user_id: employeeId, is_active: true },
      ])
      .execute();

    await tx
      .insertInto("sys.org_membership_roles")
      .values([
        {
          id: newUuidV7(),
          org_id: orgId,
          membership_id: ownerMembershipId,
          role_id: ownerRoleId,
          entity_id: null,
        },
        {
          id: newUuidV7(),
          org_id: orgId,
          membership_id: empMembershipId,
          role_id: employeeRoleId,
          entity_id: entityId,
        },
      ])
      .execute();

    // Seed Thai COA + system accounts + open fiscal period
    const coa = thaiLocalizationPack.coaTemplate();
    for (const acct of coa.accounts) {
      const acctId = newUuidV7();
      await tx
        .insertInto("ledger.accounts")
        .values({
          id: acctId,
          org_id: orgId,
          entity_id: entityId,
          code: acct.code,
          name_en: acct.nameEn,
          name_local: acct.nameLocal ?? null,
          account_type: acct.accountType,
          normal_balance: acct.normalBalance,
          is_control_account: Boolean(acct.isControlAccount),
          is_active: true,
        })
        .execute();
      if (acct.systemRole) {
        await tx
          .insertInto("ledger.entity_system_accounts")
          .values({
            org_id: orgId,
            entity_id: entityId,
            role: acct.systemRole,
            account_id: acctId,
          })
          .onConflict((oc) => oc.columns(["entity_id", "role"]).doNothing())
          .execute();
      }
    }

    await tx
      .insertInto("ledger.fiscal_periods")
      .values({
        id: newUuidV7(),
        org_id: orgId,
        entity_id: entityId,
        name: "2026-12",
        start_date: "2026-12-01",
        end_date: "2026-12-31",
        status: "open",
      })
      .execute();

    // Configure mock OIDC SSO provider for this org
    const encryptedSecret = encryptSecret(
      JSON.stringify({ clientSecret: "e2e-mock-secret" }),
      secretsKey,
    );
    await tx
      .insertInto("sys.org_sso_providers")
      .values({
        id: newUuidV7(),
        org_id: orgId,
        provider_id: "auth.oidc",
        protocol: "oidc",
        display_name: "Acme OIDC SSO",
        enabled: true,
        config_jsonb: JSON.stringify({
          clientId: "e2e-client",
          issuerUrl: mockIssuerUrl,
          scopes: ["openid", "email", "profile"],
        }),
        secrets_encrypted: encryptedSecret,
        allowed_domains: [domain],
        jit_provisioning: false,
        default_role_id: employeeRoleId,
      })
      .execute();
  });

  // Enable ext.budgets, ext.people, ext.reimbursements, and ext.payroll
  await runtime.moduleRegistry.setModuleEnabled(db.db, {
    orgId,
    moduleId: "ext.budgets",
    enabled: true,
    enableWithDependencies: true,
  });
  await runtime.moduleRegistry.setModuleEnabled(db.db, {
    orgId,
    moduleId: "ext.reimbursements",
    enabled: true,
    enableWithDependencies: true,
  });
  await runtime.moduleRegistry.setModuleEnabled(db.db, {
    orgId,
    moduleId: "ext.payroll",
    enabled: true,
    enableWithDependencies: true,
  });

  const authService = new AuthService(db.db, {
    jwtSecret,
    cookieName: "zeroerp_sid",
    cookieSecure: false,
  });

  const [ownerSession, empSession] = await Promise.all([
    authService.createSessionForUser({ orgId, userId: ownerId, surface: "web_cookie" }),
    authService.createSessionForUser({ orgId, userId: employeeId, surface: "web_cookie" }),
  ]);

  const { app } = createApiApp({
    runtime,
    config: {
      publicOrigin: baseUrl,
      corsAllowedOrigins: [baseUrl],
      cookieSecure: false,
      jwtSecret,
      secretsKey,
      staticSpaDir,
    },
  });

  // Pre-seed Alice's ext.people profile & ext.payroll compensation so portal/payroll specs work smoothly
  const ownerHeaders = {
    cookie: `zeroerp_sid=${ownerSession.cookieToken!}`,
    "x-zeroerp-csrf": "1",
    "x-zeroerp-entity-id": entityId,
    "content-type": "application/json",
  };
  await app.request("/api/v1/m/ext.people/profiles", {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({
      userId: employeeId,
      employeeCode: "EMP-001",
      displayName: "Ms. Alice Somchai",
      email: employeeEmail,
      department: "Engineering",
      jobTitle: "Software Engineer",
      bankName: "KBANK",
      bankAccountNo: "012-3-45678-9",
    }),
  });
  await app.request("/api/v1/m/ext.payroll/compensation", {
    method: "POST",
    headers: ownerHeaders,
    body: JSON.stringify({
      userId: employeeId,
      baseSalaryMonthly: "45000.00",
      currency: "THB",
      taxId13: "1100700000001",
      ssoEnrolled: true,
      ssoSection: "33",
    }),
  });

  // Write Playwright storageState & E2E metadata for tests & ZeroVisual QA
  mkdirSync(resolve(process.cwd(), "test-results"), { recursive: true });
  const parsedBase = new URL(baseUrl);

  const buildStorageState = (token: string) => ({
    cookies: [
      {
        name: "zeroerp_sid",
        value: token,
        domain: parsedBase.hostname,
        path: "/",
        expires: Math.floor(Date.now() / 1000) + 3600,
        httpOnly: true,
        secure: false,
        sameSite: "Lax",
      },
    ],
    origins: [
      {
        origin: baseUrl,
        localStorage: [{ name: "zeroerp_entity_id", value: entityId }],
      },
    ],
  });

  writeFileSync(
    OWNER_STORAGE_STATE_FILE,
    JSON.stringify(buildStorageState(ownerSession.cookieToken!), null, 2),
  );
  writeFileSync(
    EMPLOYEE_STORAGE_STATE_FILE,
    JSON.stringify(buildStorageState(empSession.cookieToken!), null, 2),
  );

  const metadata: E2ESessionMetadata = {
    baseUrl,
    mockIssuerUrl,
    orgId,
    orgSlug,
    entityId,
    owner: {
      userId: ownerId,
      email: ownerEmail,
      password: ownerPassword,
      cookieToken: ownerSession.cookieToken!,
    },
    employee: {
      userId: employeeId,
      email: employeeEmail,
      password: employeePassword,
      cookieToken: empSession.cookieToken!,
    },
    ssoUser: {
      email: employeeEmail,
      name: "Alice Employee",
    },
    storageStatePath: OWNER_STORAGE_STATE_FILE,
    employeeStorageStatePath: EMPLOYEE_STORAGE_STATE_FILE,
    routes: [
      `${baseUrl}/login?orgSlug=${orgSlug}`,
      `${baseUrl}/`,
      `${baseUrl}/settings`,
      `${baseUrl}/portal`,
      `${baseUrl}/modules/ext.payroll/runs`,
      `${baseUrl}/modules/ext.payroll/my-payslips`,
    ],
  };
  writeFileSync(E2E_SESSION_FILE, JSON.stringify(metadata, null, 2));

  const apiServer = Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch: (req, srv) => app.fetch(req, { remoteAddress: srv.requestIP(req)?.address }),
  });

  console.log(`[e2e-server] Ready at ${baseUrl} (orgSlug=${orgSlug}, mockOIDC=${mockIssuerUrl})`);

  const shutdown = async () => {
    apiServer.stop();
    mockOidcServer.stop();
    await db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error("[e2e-server] Fatal startup error:", err);
    process.exit(1);
  });
}
