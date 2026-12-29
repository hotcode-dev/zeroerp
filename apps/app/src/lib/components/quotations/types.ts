import type { TaxPoint } from "@zeroerp/contracts";
import type { BadgeVariant } from "$lib/components/ui/badge";

export interface QuotationListRow {
  id: string;
  quotation_number: string;
  status: string;
  customer_id: string;
  customer_name: string;
  customer_name_local: string | null;
  issue_date: string;
  valid_until: string | null;
  currency: string;
  subtotal_tx: string;
  discount_total_tx: string;
  tax_rate: string;
  estimated_tax_tx: string;
  grand_total_tx: string;
  reference: string | null;
  converted_draft_id: string | null;
  converted_document_id: string | null;
  created_by_actor: string;
}

export interface QuotationDetail {
  header: QuotationListRow & {
    customer_tax_id: string | null;
    customer_email: string | null;
    customer_address: string | null;
    payment_terms: string | null;
    notes: string | null;
    terms_and_conditions: string | null;
    declined_reason: string | null;
  };
  lines: Array<{
    id: string;
    line_no: number;
    item_id: string | null;
    item_sku: string | null;
    item_name: string | null;
    account_id: string | null;
    description: string;
    quantity: string;
    unit_price_tx: string;
    discount_tx: string;
    line_amount_tx: string;
    tax_point: TaxPoint;
  }>;
}

export interface QuotationContactOption {
  id: string;
  name: string;
  contact_type: string;
  email?: string | null;
  payment_terms_label?: string | null;
  payment_terms_days?: number | null;
}

export interface QuotationItemOption {
  id: string;
  sku: string | null;
  name: string;
  default_account_id: string | null;
  default_tax_point: TaxPoint;
  unit_price: string | null;
}

export interface QuotationAccountOption {
  id: string;
  code: string;
  name_en: string;
  account_type: string;
  is_active: boolean;
}

export interface QuotationSavePayload {
  customerId: string;
  issueDate: string;
  validUntil?: string | null;
  currency: string;
  taxRate: string;
  reference?: string | null;
  paymentTerms?: string | null;
  notes?: string | null;
  termsAndConditions?: string | null;
  lines: Array<{
    itemId?: string;
    accountId?: string;
    description: string;
    quantity: string;
    unitPriceTx: string;
    discountTx: string;
    taxPoint: TaxPoint;
  }>;
}

export function quotationStatusVariant(status: string): BadgeVariant {
  if (status === "accepted" || status === "converted") return "success";
  if (status === "sent") return "warning";
  if (status === "declined" || status === "cancelled" || status === "expired") return "destructive";
  return "outline";
}

export function quotationStatusLabel(status: string): string {
  switch (status) {
    case "draft":
      return "Draft";
    case "sent":
      return "Sent";
    case "accepted":
      return "Accepted";
    case "converted":
      return "Converted";
    case "declined":
      return "Declined";
    case "expired":
      return "Expired";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}
