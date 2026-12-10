export const en = {
  appName: "ZeroERP",
  tagline: "PostgreSQL-enforced double-entry ledger",
  nav: {
    workspace: "Workspace",
    directory: "Directory",
    compliance: "Accounting & Tax",
    system: "System",
    inbox: "Approval Inbox",
    documents: "Documents",
    settlements: "Settlements",
    contacts: "Contacts",
    items: "Items",
    ledger: "Ledger",
    reports: "Reports",
    settings: "Settings",
    logout: "Sign Out",
  },
  views: {
    founder: "Founder View",
    cpa: "CPA View",
    founderShort: "Founder",
    cpaShort: "CPA",
  },
  inbox: {
    title: "Approval Inbox",
    subtitle: "Review AI-staged drafts before immutable double-entry ledger posting.",
    routineTitle: "Routine Drafts",
    routineSubtitle: "Zero-warning operational entries ready for bulk posting.",
    needsAttentionTitle: "Needs Attention",
    needsAttentionSubtitle:
      "Drafts with policy or anomaly warnings require individual human verification.",
    needsAttentionNotice:
      "Drafts with warnings are excluded from Bulk Approve and require individual review.",
    approve: "Approve & Post",
    bulkApprove: "Bulk Approve Selected",
    reject: "Reject",
    review: "Inspect",
    empty: "No pending drafts.",
    conflictTitle: "Draft Modified Concurrently",
    conflictHint: "Review the changed fields below before approving the latest version.",
  },
  documents: {
    title: "Commercial Documents",
    subtitle:
      "Issued invoices, vendor bills, printable PDFs, and immutable Edit & Correct reversals.",
    printInvoice: "Print Invoice (PDF)",
    editCorrect: "Edit & Correct",
    voidDoc: "Void",
  },
  ledger: {
    title: "Ledger & Fiscal Periods",
    subtitle: "Chart of Accounts and race-free PostgreSQL fiscal period locks.",
  },
  reports: {
    title: "Financial & Tax Reports",
    subtitle:
      "Deterministic Trial Balance, P&L, Balance Sheet, and Thailand statutory tax exports.",
  },
  settings: {
    title: "Workspace Settings",
    subtitle: "Manage modules, legal entities, MCP API keys, chat pairing, and tax regimes.",
    modulesTitle: "Module Manager",
    builtinLocked: "Built-in (Locked)",
    enableWithDeps: "Enable with Dependencies",
    cascadeDisable: "Disable with Dependents",
    language: "Language",
    pairingTitle: "Chat Pairing (Telegram / LINE)",
    generatePairingToken: "Generate 5-Minute Pairing Token",
  },
} as const;

export type I18nDict = typeof en;
