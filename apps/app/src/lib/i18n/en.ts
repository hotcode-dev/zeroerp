export const en = {
  appName: "ZeroERP",
  nav: {
    inbox: "Inbox",
    documents: "Documents",
    ledger: "Ledger",
    reports: "Reports",
    settings: "Settings",
    logout: "Sign Out",
  },
  views: {
    founder: "Founder View",
    cpa: "CPA View",
  },
  inbox: {
    title: "Approval Inbox",
    routineTitle: "Routine (Ready for Bulk Approve)",
    needsAttentionTitle: "Needs Attention (Manual Review Required)",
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
    printInvoice: "Print Invoice (PDF)",
    editCorrect: "Edit & Correct",
    voidDoc: "Void",
  },
  settings: {
    title: "Workspace Settings",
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
