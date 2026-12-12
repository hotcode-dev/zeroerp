import type { DraftEnvelope } from "@zeroerp/contracts";
import { apiFetch } from "./client.ts";

export interface ContactOption {
  id: string;
  name: string;
  contact_type: string;
  legal_type: string;
}

export interface DocumentAccountOption {
  id: string;
  code: string;
  name_en: string;
  account_type: string;
  is_active: boolean;
}

export type DocumentDraftKind = "core.expense" | "core.invoice";

export interface NewDocumentSubmitInput {
  moduleId: "core.expenses" | "core.invoicing";
  kind: DocumentDraftKind;
  postImmediately: boolean;
  payload: {
    contactId: string;
    contactName: string;
    vendorName?: string;
    accountId: string;
    docDate: string;
    dueDate?: string;
    currency: string;
    fxRate?: string;
    amount: string;
    description: string;
    taxPoint?: "cash" | "accrual";
    taxDeductibility?: "deductible" | "non_deductible" | "exempt";
    isReverseCharge?: boolean;
    taxBorneBy?: "payee" | "payer_one_time" | "payer_recurring";
    isContinuousContract?: boolean;
    whtIncomeType?: string;
  };
}

export async function loadDocumentFormRefs(): Promise<{
  contacts: ContactOption[];
  accounts: DocumentAccountOption[];
}> {
  const [contactsRes, accountsRes] = await Promise.all([
    apiFetch<{ items: ContactOption[] }>("/api/v1/contacts"),
    apiFetch<{ items: DocumentAccountOption[] }>("/api/v1/ledger/accounts"),
  ]);
  return {
    contacts: contactsRes.items,
    accounts: accountsRes.items,
  };
}

export async function quickCreateContact(input: {
  name: string;
  contactType: "vendor" | "customer";
  legalType: "corporate" | "individual" | "foreign_corporate";
}): Promise<ContactOption> {
  const created = await apiFetch<{ id: string }>("/api/v1/contacts", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return {
    id: created.id,
    name: input.name,
    contact_type: input.contactType,
    legal_type: input.legalType,
  };
}

export async function createDocumentDraft(
  input: NewDocumentSubmitInput,
): Promise<{ draft: DraftEnvelope; docNumber?: string }> {
  const draft = await apiFetch<DraftEnvelope>("/api/v1/drafts", {
    method: "POST",
    body: JSON.stringify({
      moduleId: input.moduleId,
      kind: input.kind,
      payload: input.payload,
    }),
  });

  if (!input.postImmediately) {
    return { draft };
  }

  const posted = await apiFetch<{ docNumber: string }>(`/api/v1/drafts/${draft.id}/approve`, {
    method: "POST",
    idempotencyKey: `web-create-post-${draft.id}-v${draft.version}`,
    body: JSON.stringify({
      expectedVersion: draft.version,
      contentSha256: draft.contentSha256,
    }),
  });
  return { draft, docNumber: posted.docNumber };
}
