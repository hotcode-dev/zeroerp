/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "contracts-zero-internal-deps",
      severity: "error",
      from: { path: "^packages/contracts/src" },
      to: { path: "^(packages/(?!contracts)|apps/)" },
    },
    {
      name: "contracts-root-no-server-imports",
      severity: "error",
      from: {
        path: "^packages/contracts/src/(index|primitives|events|drafts|procurement|ui-schema|ota)\\.ts$",
      },
      to: {
        path: "^packages/contracts/src/(server|ports|module|localization)\\.ts$",
      },
    },
    {
      name: "db-only-contracts",
      severity: "error",
      from: { path: "^packages/db/src" },
      to: { path: "^(packages/(?!contracts|db)|apps/)" },
    },
    {
      name: "module-sdk-only-contracts",
      severity: "error",
      from: { path: "^packages/module-sdk/src" },
      to: { path: "^(packages/(?!contracts|module-sdk)|apps/)" },
    },
    {
      name: "core-no-ledger-or-layer3",
      severity: "error",
      from: { path: "^packages/core/src" },
      to: { path: "^(packages/(?!contracts|db|module-sdk|core)|apps/)" },
    },
    {
      name: "ledger-no-core-or-layer3",
      severity: "error",
      from: { path: "^packages/ledger/src" },
      to: { path: "^(packages/(?!contracts|db|ledger)|apps/)" },
    },
    {
      name: "pack-th-only-contracts",
      severity: "error",
      from: { path: "^packages/pack-th/src" },
      to: { path: "^(packages/(?!contracts|pack-th)|apps/)" },
    },
    {
      name: "pack-global-only-contracts",
      severity: "error",
      from: { path: "^packages/pack-global/src" },
      to: { path: "^(packages/(?!contracts|pack-global)|apps/)" },
    },
    {
      name: "connectors-only-contracts-and-sdk",
      severity: "error",
      from: { path: "^packages/connectors/src" },
      to: { path: "^(packages/(?!contracts|module-sdk|connectors)|apps/)" },
    },
    {
      name: "runtime-no-packs-or-adapters",
      severity: "error",
      from: { path: "^packages/runtime/src" },
      to: { path: "^(packages/(?!contracts|db|core|ledger|runtime)|apps/)" },
    },
    {
      name: "mcp-only-contracts-no-llm",
      severity: "error",
      from: { path: "^packages/mcp/src" },
      to: { path: "^(packages/(?!contracts|mcp)|apps/)" },
    },
    {
      name: "mcp-no-llm-sdks",
      severity: "error",
      from: { path: "^packages/mcp/src" },
      to: { path: "node_modules/(@google/genai|openai|@anthropic-ai)" },
    },
    {
      name: "ai-only-contracts",
      severity: "error",
      from: { path: "^packages/ai/src" },
      to: { path: "^(packages/(?!contracts|ai)|apps/)" },
    },
    {
      name: "channels-only-contracts",
      severity: "error",
      from: { path: "^packages/channels/src" },
      to: { path: "^(packages/(?!contracts|channels)|apps/)" },
    },
    {
      name: "ota-only-contracts",
      severity: "error",
      from: { path: "^packages/ota/src" },
      to: { path: "^(packages/(?!contracts|ota)|apps/)" },
    },
    {
      name: "einvoice-only-contracts",
      severity: "error",
      from: { path: "^packages/einvoice/src" },
      to: { path: "^(packages/(?!contracts|einvoice)|apps/)" },
    },
    {
      name: "app-browser-only-contracts",
      severity: "error",
      from: { path: "^apps/app/src" },
      to: { path: "^(packages/(?!contracts)|apps/(?!app))" },
    },
    {
      name: "app-no-contracts-server-subpath",
      severity: "error",
      from: { path: "^apps/app/src" },
      to: {
        path: "^packages/contracts/src/(server|ports|module|localization)\\.ts$",
      },
    },
    {
      name: "no-cross-app-imports",
      severity: "error",
      from: { path: "^apps/([^/]+)/src" },
      to: { path: "^apps/(?!$1/)[^/]+/" },
    },
  ],
  options: {
    exclude: { path: "(^|/)(build|\\.svelte-kit|dist)/|^apps/mobile/(ios|android)/" },
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.base.json" },
  },
};
