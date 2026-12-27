import { defineConfig, type Project } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? "4177");
const baseURL = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${port}`;
const isMobileMode = process.env.E2E_VIEWPORT === "mobile";

const desktopUse = {
  browserName: "chromium" as const,
  viewport: { width: 1440, height: 900 },
};

const mobileUse = {
  browserName: "chromium" as const,
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
};

const defaultViewportUse = isMobileMode ? mobileUse : desktopUse;

/**
 * Per-flow E2E Playwright project definitions.
 * Run any single flow with: `bun x playwright test --project=flow:<name>`
 */
const flowProjects: Project[] = [
  {
    name: "flow:auth",
    testMatch: /flows\/auth\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:dashboard",
    testMatch: /flows\/dashboard\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:parties",
    testMatch: /flows\/parties\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:documents",
    testMatch: /flows\/documents\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:procurement",
    testMatch: /flows\/procurement\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:inbox-drafts",
    testMatch: /flows\/inbox-drafts\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:settlements-reconciliation",
    testMatch: /flows\/settlements-reconciliation\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:ledger-reports",
    testMatch: /flows\/ledger-reports\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:settings-rbac",
    testMatch: /flows\/settings-rbac\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "flow:portal",
    testMatch: /flows\/portal\.spec\.ts/,
    use: defaultViewportUse,
  },
];

/**
 * Per-module E2E Playwright project definitions.
 * Run any single module with: `bun x playwright test --project=module:<name>`
 */
const moduleProjects: Project[] = [
  {
    name: "module:budgets",
    testMatch: /modules\/ext-budgets\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "module:people",
    testMatch: /modules\/ext-people\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "module:reimbursements",
    testMatch: /modules\/ext-reimbursements\.spec\.ts/,
    use: defaultViewportUse,
  },
  {
    name: "module:payroll",
    testMatch: /modules\/ext-payroll\.spec\.ts/,
    use: defaultViewportUse,
  },
];

export default defineConfig({
  testDir: "./apps/app/e2e",
  outputDir: "./test-results",
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL,
    testIdAttribute: "data-testid",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    ...flowProjects,
    ...moduleProjects,
    {
      name: "visual-a11y",
      testMatch: /visual-a11y\.spec\.ts/,
      use: desktopUse,
    },
    {
      name: "mobile-chromium",
      testMatch: /(flows\/(auth|portal)\.spec\.ts|visual-a11y\.spec\.ts)/,
      use: mobileUse,
    },
  ],
  webServer: {
    command: "bun apps/app/e2e/helpers/seed-e2e.ts",
    url: `${baseURL}/api/v1/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
    env: {
      ...process.env,
      E2E_PORT: String(port),
      E2E_BASE_URL: baseURL,
    },
  },
});
