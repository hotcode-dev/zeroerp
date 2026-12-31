import {
  type CurrencyCode,
  type DecimalString,
  type FiscalDate,
  newUuidV7,
  type SalesQuotationLineInput,
  type SalesQuotationStatus,
  todayFiscalDate,
  type UUIDv7,
} from "@zeroerp/contracts";
import type { DbTx } from "@zeroerp/db";
import Decimal from "decimal.js";
import { toDec2, toDec6 } from "./decimal-utils.ts";
import { buildItemAccountMap } from "./items.service.ts";
import type { SequenceService } from "./sequences.service.ts";

export class QuotationDomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus = 422,
  ) {
    super(message);
    this.name = "QuotationDomainError";
  }
}

export interface PreparedQuotationLine {
  id: UUIDv7;
  lineNo: number;
  itemId: string | null;
  accountId: string | null;
  description: string;
  quantity: DecimalString;
  unitPriceTx: DecimalString;
  discountTx: DecimalString;
  lineAmountTx: DecimalString;
  taxPoint: "cash" | "accrual";
}

export async function insertQuotationLines(
  tx: DbTx,
  orgId: string,
  entityId: string,
  quotationId: string,
  lines: readonly PreparedQuotationLine[],
): Promise<void> {
  for (const line of lines) {
    await tx
      .insertInto("ops.sales_quotation_lines")
      .values({
        id: line.id,
        org_id: orgId,
        entity_id: entityId,
        quotation_id: quotationId,
        line_no: line.lineNo,
        item_id: line.itemId,
        account_id: line.accountId,
        description: line.description,
        quantity: line.quantity,
        unit_price_tx: line.unitPriceTx,
        discount_tx: line.discountTx,
        line_amount_tx: line.lineAmountTx,
        tax_point: line.taxPoint,
      })
      .execute();
  }
}

export interface ComputedQuotationTotals {
  lines: PreparedQuotationLine[];
  subtotalTx: DecimalString;
  discountTotalTx: DecimalString;
  taxRate: DecimalString;
  estimatedTaxTx: DecimalString;
  grandTotalTx: DecimalString;
  grandTotalBase: DecimalString;
}

/**
 * Resolves the payment terms to persist on a quotation: an explicit input
 * override wins, then the customer's stored label, then a default derived
 * from payment_terms_days (0 = "Due on Receipt", N = "Net N days").
 */
export function resolvePaymentTerms(
  paymentTerms: string | undefined,
  customer: { payment_terms_label: string | null; payment_terms_days: number | null },
): string | null {
  return (
    paymentTerms ??
    customer.payment_terms_label ??
    (customer.payment_terms_days !== null
      ? customer.payment_terms_days === 0
        ? "Due on Receipt"
        : `Net ${customer.payment_terms_days} days`
      : null)
  );
}

export function computeQuotationTotals(input: {
  lines: readonly SalesQuotationLineInput[];
  taxRate?: DecimalString | undefined;
  fxRate: DecimalString;
  functionalScale: number;
}): ComputedQuotationTotals {
  if (input.lines.length === 0) {
    throw new QuotationDomainError(
      "QUOTATION_EMPTY_LINES",
      "Quotation must have at least one line.",
      422,
    );
  }

  const taxRateDec = new Decimal(input.taxRate ?? "0");
  if (taxRateDec.lt(0) || taxRateDec.gt(1)) {
    throw new QuotationDomainError(
      "QUOTATION_INVALID_TAX_RATE",
      "Tax rate must be between 0 and 1 (e.g. 0.07 for 7% VAT).",
      422,
    );
  }

  const fxRateDec = new Decimal(input.fxRate);
  if (fxRateDec.lte(0)) {
    throw new QuotationDomainError("QUOTATION_INVALID_FX_RATE", "FX rate must be > 0.", 422);
  }

  let subtotal = new Decimal(0);
  let discountTotal = new Decimal(0);
  let netLinesTotal = new Decimal(0);

  const prepared: PreparedQuotationLine[] = input.lines.map((l, idx) => {
    const lineNo = idx + 1; // financial-math-ok
    const qty = new Decimal(l.quantity);
    const price = new Decimal(l.unitPriceTx);
    const discount = new Decimal(l.discountTx ?? "0");
    if (qty.lte(0)) {
      throw new QuotationDomainError(
        "QUOTATION_INVALID_QTY",
        `Line ${lineNo} quantity must be > 0.`,
        422,
      );
    }
    if (price.lt(0)) {
      throw new QuotationDomainError(
        "QUOTATION_INVALID_PRICE",
        `Line ${lineNo} unit price must be >= 0.`,
        422,
      );
    }
    const gross = qty.mul(price).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (discount.lt(0) || discount.gt(gross)) {
      throw new QuotationDomainError(
        "QUOTATION_INVALID_DISCOUNT",
        `Line ${lineNo} discount must be between 0 and line gross (${gross.toFixed(2)}).`,
        422,
      );
    }
    const net = gross.minus(discount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    subtotal = subtotal.plus(gross);
    discountTotal = discountTotal.plus(discount);
    netLinesTotal = netLinesTotal.plus(net);

    return {
      id: newUuidV7(),
      lineNo,
      itemId: l.itemId ?? null,
      accountId: l.accountId ?? null,
      description: l.description.trim(),
      quantity: toDec6(qty),
      unitPriceTx: toDec6(price),
      discountTx: toDec2(discount),
      lineAmountTx: toDec2(net),
      taxPoint: l.taxPoint ?? "cash",
    };
  });

  const estimatedTax = netLinesTotal.mul(taxRateDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const grandTotal = netLinesTotal.plus(estimatedTax).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const grandTotalBase = grandTotal
    .mul(fxRateDec)
    .toDecimalPlaces(input.functionalScale, Decimal.ROUND_HALF_UP);

  return {
    lines: prepared,
    subtotalTx: toDec2(subtotal),
    discountTotalTx: toDec2(discountTotal),
    taxRate: toDec6(taxRateDec),
    estimatedTaxTx: toDec2(estimatedTax),
    grandTotalTx: toDec2(grandTotal),
    grandTotalBase: grandTotalBase.toFixed(input.functionalScale),
  };
}

export class SalesQuotationService {
  constructor(private readonly sequences: SequenceService) {}

  async listQuotations(
    tx: DbTx,
    entityId: string,
    opts?: { status?: string; customerId?: string; limit?: number },
  ) {
    let q = tx
      .selectFrom("ops.sales_quotations as sq")
      .innerJoin("ops.contacts as c", (join) =>
        join.onRef("c.id", "=", "sq.customer_id").onRef("c.entity_id", "=", "sq.entity_id"),
      )
      .select([
        "sq.id",
        "sq.quotation_number",
        "sq.status",
        "sq.customer_id",
        "c.name as customer_name",
        "c.name_local as customer_name_local",
        "sq.issue_date",
        "sq.valid_until",
        "sq.currency",
        "sq.subtotal_tx",
        "sq.discount_total_tx",
        "sq.tax_rate",
        "sq.estimated_tax_tx",
        "sq.grand_total_tx",
        "sq.grand_total_base",
        "sq.reference",
        "sq.converted_draft_id",
        "sq.converted_document_id",
        "sq.created_by_actor",
        "sq.created_at",
        "sq.updated_at",
      ])
      .where("sq.entity_id", "=", entityId)
      .orderBy("sq.issue_date", "desc")
      .orderBy("sq.created_at", "desc")
      .limit(Math.min(opts?.limit ?? 100, 200));

    if (opts?.status) q = q.where("sq.status", "=", opts.status);
    if (opts?.customerId) q = q.where("sq.customer_id", "=", opts.customerId);
    return q.execute();
  }

  async getQuotation(tx: DbTx, entityId: string, quotationId: string) {
    const header = await tx
      .selectFrom("ops.sales_quotations as sq")
      .innerJoin("ops.contacts as c", (join) =>
        join.onRef("c.id", "=", "sq.customer_id").onRef("c.entity_id", "=", "sq.entity_id"),
      )
      .select([
        "sq.id",
        "sq.org_id",
        "sq.entity_id",
        "sq.quotation_number",
        "sq.status",
        "sq.customer_id",
        "c.name as customer_name",
        "c.name_local as customer_name_local",
        "c.tax_id as customer_tax_id",
        "c.sub_unit_code as customer_branch_code",
        "c.ext as customer_ext",
        "c.payment_terms_days as customer_payment_terms_days",
        "c.payment_terms_label as customer_payment_terms_label",
        "sq.issue_date",
        "sq.valid_until",
        "sq.currency",
        "sq.fx_rate",
        "sq.subtotal_tx",
        "sq.discount_total_tx",
        "sq.tax_rate",
        "sq.estimated_tax_tx",
        "sq.grand_total_tx",
        "sq.grand_total_base",
        "sq.reference",
        "sq.payment_terms",
        "sq.notes",
        "sq.terms_and_conditions",
        "sq.sent_at",
        "sq.accepted_at",
        "sq.declined_at",
        "sq.declined_reason",
        "sq.converted_draft_id",
        "sq.converted_document_id",
        "sq.created_by_user_id",
        "sq.created_by_actor",
        "sq.created_at",
        "sq.updated_at",
      ])
      .where("sq.entity_id", "=", entityId)
      .where("sq.id", "=", quotationId)
      .executeTakeFirst();

    if (!header) return null;

    const extObj =
      header.customer_ext && typeof header.customer_ext === "object"
        ? (header.customer_ext as Record<string, unknown>)
        : {};
    const customerEmail = typeof extObj.email === "string" ? extObj.email : null;
    const customerAddress = typeof extObj.address === "string" ? extObj.address : null;

    const lines = await tx
      .selectFrom("ops.sales_quotation_lines as l")
      .leftJoin("ops.items as i", (join) =>
        join.onRef("i.id", "=", "l.item_id").onRef("i.entity_id", "=", "l.entity_id"),
      )
      .select([
        "l.id",
        "l.line_no",
        "l.item_id",
        "i.sku as item_sku",
        "i.name as item_name",
        "l.account_id",
        "l.description",
        "l.quantity",
        "l.unit_price_tx",
        "l.discount_tx",
        "l.line_amount_tx",
        "l.tax_point",
      ])
      .where("l.entity_id", "=", entityId)
      .where("l.quotation_id", "=", quotationId)
      .orderBy("l.line_no", "asc")
      .execute();

    return {
      header: {
        ...header,
        customer_email: customerEmail,
        customer_address: customerAddress,
      },
      lines,
    };
  }

  async createQuotation(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      customerId: string;
      issueDate: FiscalDate;
      validUntil?: FiscalDate | undefined;
      currency: CurrencyCode;
      fxRate?: DecimalString | undefined;
      taxRate?: DecimalString | undefined;
      reference?: string | undefined;
      paymentTerms?: string | undefined;
      notes?: string | undefined;
      termsAndConditions?: string | undefined;
      createdByUserId?: string | undefined;
      createdByActor: string;
      lines: readonly SalesQuotationLineInput[];
      /**
       * Optional numbering override. When provided, the quotation number is
       * derived from the freshly generated quotation id via this callback and
       * the SequenceService is NOT consumed — e.g. MCP agent drafts use the
       * `QT-AI-<id-suffix>` scheme (documented in builtin-modules.ts) instead
       * of the gapless `QT-YYYYMM-NNNN` series.
       */
      resolveQuotationNumber?: ((quotationId: string) => string) | undefined;
    },
  ): Promise<{ id: string; quotationNumber: string; grandTotalTx: DecimalString }> {
    const entity = await tx
      .selectFrom("sys.entities")
      .select(["functional_currency_scale", "branch_code"])
      .where("id", "=", input.entityId)
      .executeTakeFirstOrThrow();

    const customer = await tx
      .selectFrom("ops.contacts")
      .select(["id", "payment_terms_label", "payment_terms_days"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.customerId)
      .where("is_active", "=", true)
      .executeTakeFirst();

    if (!customer) {
      throw new QuotationDomainError("CUSTOMER_NOT_FOUND", "Customer contact not found.", 404);
    }

    const fxRate = input.fxRate ?? "1";
    const computed = computeQuotationTotals({
      lines: input.lines,
      taxRate: input.taxRate,
      fxRate,
      functionalScale: entity.functional_currency_scale,
    });

    const quotationId = newUuidV7();
    const quotationNumber = input.resolveQuotationNumber
      ? input.resolveQuotationNumber(quotationId)
      : (
          await this.sequences.nextNumber(tx, {
            orgId: input.orgId,
            entityId: input.entityId,
            branchCode: entity.branch_code,
            docType: "quotation",
            docDate: input.issueDate,
          })
        ).formatted;

    const defaultPaymentTerms = resolvePaymentTerms(input.paymentTerms, customer);

    await tx
      .insertInto("ops.sales_quotations")
      .values({
        id: quotationId,
        org_id: input.orgId,
        entity_id: input.entityId,
        quotation_number: quotationNumber,
        status: "draft",
        customer_id: input.customerId,
        issue_date: input.issueDate,
        valid_until: input.validUntil ?? null,
        currency: input.currency,
        fx_rate: fxRate,
        subtotal_tx: computed.subtotalTx,
        discount_total_tx: computed.discountTotalTx,
        tax_rate: computed.taxRate,
        estimated_tax_tx: computed.estimatedTaxTx,
        grand_total_tx: computed.grandTotalTx,
        grand_total_base: computed.grandTotalBase,
        reference: input.reference ?? null,
        payment_terms: defaultPaymentTerms,
        notes: input.notes ?? null,
        terms_and_conditions: input.termsAndConditions ?? null,
        created_by_user_id: input.createdByUserId ?? null,
        created_by_actor: input.createdByActor,
      })
      .execute();

    await insertQuotationLines(tx, input.orgId, input.entityId, quotationId, computed.lines);

    return {
      id: quotationId,
      quotationNumber,
      grandTotalTx: computed.grandTotalTx,
    };
  }

  async updateQuotation(
    tx: DbTx,
    input: {
      orgId: string;
      entityId: string;
      quotationId: string;
      customerId?: string | undefined;
      issueDate?: FiscalDate | undefined;
      validUntil?: FiscalDate | null | undefined;
      currency?: CurrencyCode | undefined;
      fxRate?: DecimalString | undefined;
      taxRate?: DecimalString | undefined;
      reference?: string | null | undefined;
      paymentTerms?: string | null | undefined;
      notes?: string | null | undefined;
      termsAndConditions?: string | null | undefined;
      lines?: readonly SalesQuotationLineInput[] | undefined;
    },
  ): Promise<{ id: string; grandTotalTx: DecimalString }> {
    const existing = await tx
      .selectFrom("ops.sales_quotations")
      .selectAll()
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.quotationId)
      .forUpdate()
      .executeTakeFirst();

    if (!existing) {
      throw new QuotationDomainError("QUOTATION_NOT_FOUND", "Quotation not found.", 404);
    }
    if (existing.status !== "draft") {
      throw new QuotationDomainError(
        "QUOTATION_NOT_EDITABLE",
        `Only draft quotations can be edited (current status: ${existing.status}).`,
        422,
      );
    }

    const entity = await tx
      .selectFrom("sys.entities")
      .select(["functional_currency_scale"])
      .where("id", "=", input.entityId)
      .executeTakeFirstOrThrow();

    if (input.customerId && input.customerId !== existing.customer_id) {
      const cust = await tx
        .selectFrom("ops.contacts")
        .select(["id"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.customerId)
        .where("is_active", "=", true)
        .executeTakeFirst();
      if (!cust) {
        throw new QuotationDomainError("CUSTOMER_NOT_FOUND", "Customer contact not found.", 404);
      }
    }

    const nextFxRate = input.fxRate ?? existing.fx_rate;
    const nextTaxRate = input.taxRate ?? existing.tax_rate;

    let subtotalTx = existing.subtotal_tx;
    let discountTotalTx = existing.discount_total_tx;
    let taxRate = existing.tax_rate;
    let estimatedTaxTx = existing.estimated_tax_tx;
    let grandTotalTx = existing.grand_total_tx;
    let grandTotalBase = existing.grand_total_base;

    const shouldRecompute =
      input.lines !== undefined || input.taxRate !== undefined || input.fxRate !== undefined;

    if (shouldRecompute) {
      let sourceLines: readonly SalesQuotationLineInput[];
      if (input.lines) {
        sourceLines = input.lines;
      } else {
        const dbLines = await tx
          .selectFrom("ops.sales_quotation_lines")
          .selectAll()
          .where("entity_id", "=", input.entityId)
          .where("quotation_id", "=", input.quotationId)
          .orderBy("line_no", "asc")
          .execute();
        sourceLines = dbLines.map((l) => ({
          ...(l.item_id ? { itemId: l.item_id } : {}),
          ...(l.account_id ? { accountId: l.account_id } : {}),
          description: l.description,
          quantity: l.quantity,
          unitPriceTx: l.unit_price_tx,
          discountTx: l.discount_tx,
          taxPoint: l.tax_point as "cash" | "accrual",
        }));
      }

      const computed = computeQuotationTotals({
        lines: sourceLines,
        taxRate: nextTaxRate,
        fxRate: nextFxRate,
        functionalScale: entity.functional_currency_scale,
      });

      subtotalTx = computed.subtotalTx;
      discountTotalTx = computed.discountTotalTx;
      taxRate = computed.taxRate;
      estimatedTaxTx = computed.estimatedTaxTx;
      grandTotalTx = computed.grandTotalTx;
      grandTotalBase = computed.grandTotalBase;

      if (input.lines) {
        await tx
          .deleteFrom("ops.sales_quotation_lines")
          .where("entity_id", "=", input.entityId)
          .where("quotation_id", "=", input.quotationId)
          .execute();

        await insertQuotationLines(
          tx,
          input.orgId,
          input.entityId,
          input.quotationId,
          computed.lines,
        );
      }
    }

    await tx
      .updateTable("ops.sales_quotations")
      .set({
        ...(input.customerId !== undefined ? { customer_id: input.customerId } : {}),
        ...(input.issueDate !== undefined ? { issue_date: input.issueDate } : {}),
        ...(input.validUntil !== undefined ? { valid_until: input.validUntil } : {}),
        ...(input.currency !== undefined ? { currency: input.currency } : {}),
        fx_rate: nextFxRate,
        subtotal_tx: subtotalTx,
        discount_total_tx: discountTotalTx,
        tax_rate: taxRate,
        estimated_tax_tx: estimatedTaxTx,
        grand_total_tx: grandTotalTx,
        grand_total_base: grandTotalBase,
        ...(input.reference !== undefined ? { reference: input.reference } : {}),
        ...(input.paymentTerms !== undefined ? { payment_terms: input.paymentTerms } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.termsAndConditions !== undefined
          ? { terms_and_conditions: input.termsAndConditions }
          : {}),
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.quotationId)
      .execute();

    return { id: input.quotationId, grandTotalTx };
  }

  async transitionStatus(
    tx: DbTx,
    input: {
      entityId: string;
      quotationId: string;
      toStatus: Extract<
        SalesQuotationStatus,
        "sent" | "accepted" | "declined" | "expired" | "cancelled"
      >;
      reason?: string | undefined;
    },
  ): Promise<{ id: string; status: SalesQuotationStatus }> {
    const q = await tx
      .selectFrom("ops.sales_quotations")
      .select(["id", "status"])
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.quotationId)
      .forUpdate()
      .executeTakeFirst();

    if (!q) {
      throw new QuotationDomainError("QUOTATION_NOT_FOUND", "Quotation not found.", 404);
    }

    const allowed: Record<string, readonly string[]> = {
      draft: ["sent", "accepted", "cancelled"],
      sent: ["accepted", "declined", "expired", "cancelled"],
      accepted: ["cancelled"],
      declined: [],
      expired: [],
      converted: [],
      cancelled: [],
    };

    if (!allowed[q.status]?.includes(input.toStatus)) {
      throw new QuotationDomainError(
        "QUOTATION_INVALID_TRANSITION",
        `Cannot transition quotation from '${q.status}' to '${input.toStatus}'.`,
        422,
      );
    }

    const now = new Date();
    await tx
      .updateTable("ops.sales_quotations")
      .set({
        status: input.toStatus,
        ...(input.toStatus === "sent" ? { sent_at: now } : {}),
        ...(input.toStatus === "accepted" ? { accepted_at: now } : {}),
        ...(input.toStatus === "declined"
          ? { declined_at: now, declined_reason: input.reason ?? null }
          : {}),
        updated_at: now,
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.quotationId)
      .execute();

    return { id: input.quotationId, status: input.toStatus };
  }

  async resolveInvoiceDraftPayload(
    tx: DbTx,
    input: {
      entityId: string;
      quotationId: string;
      invoiceDate?: FiscalDate | undefined;
      defaultAccountId?: string | undefined;
      notes?: string | undefined;
    },
  ): Promise<{
    quotationNumber: string;
    payload: Record<string, unknown>;
  }> {
    const detail = await this.getQuotation(tx, input.entityId, input.quotationId);
    if (!detail) {
      throw new QuotationDomainError("QUOTATION_NOT_FOUND", "Quotation not found.", 404);
    }
    const { header, lines } = detail;
    if (header.status !== "draft" && header.status !== "sent" && header.status !== "accepted") {
      throw new QuotationDomainError(
        "QUOTATION_CANNOT_CONVERT",
        `Quotation in status '${header.status}' cannot be converted to an invoice.`,
        422,
      );
    }

    // Resolve default revenue account fallback if lines don't carry account_id.
    let fallbackAccountId = input.defaultAccountId ?? null;
    if (!fallbackAccountId) {
      const revAcct = await tx
        .selectFrom("ledger.accounts")
        .select(["id"])
        .where("entity_id", "=", input.entityId)
        .where("account_type", "=", "revenue")
        .where("is_active", "=", true)
        .where("archived_at", "is", null)
        .orderBy("code", "asc")
        .executeTakeFirst();
      fallbackAccountId = revAcct?.id ?? null;
    }

    // Also pull default_account_id from catalog items referenced on lines.
    const itemIds = [
      ...new Set(lines.map((l) => l.item_id).filter((id): id is string => Boolean(id))),
    ];
    const itemAccountMap = await buildItemAccountMap(tx, input.entityId, itemIds);

    const draftLines = lines.map((l) => {
      const accountId =
        l.account_id ??
        (l.item_id ? itemAccountMap.get(l.item_id) : undefined) ??
        fallbackAccountId;
      if (!accountId) {
        throw new QuotationDomainError(
          "QUOTATION_MISSING_REVENUE_ACCOUNT",
          `Line #${l.line_no} ("${l.description}") has no revenue account and no active revenue account was found in the Chart of Accounts.`,
          422,
        );
      }
      // If a discount was applied, pass net effective unit price so qty * unitPrice matches lineAmountTx cleanly.
      const qtyDec = new Decimal(l.quantity);
      const netAmountDec = new Decimal(l.line_amount_tx);
      const effectiveUnitPrice = netAmountDec
        .div(qtyDec)
        .toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
        .toFixed(6);

      return {
        ...(l.item_id ? { itemId: l.item_id } : {}),
        description: l.description,
        accountId,
        quantity: l.quantity,
        unitPriceTx: effectiveUnitPrice,
        lineAmountTx: toDec2(netAmountDec),
        taxPoint: l.tax_point,
        taxDeductibility: "deductible",
        isReverseCharge: false,
      };
    });

    const netSubtotal = lines.reduce(
      (acc, l) => acc.plus(new Decimal(l.line_amount_tx)),
      new Decimal(0),
    );
    const docDate: FiscalDate = input.invoiceDate ?? todayFiscalDate();

    return {
      quotationNumber: header.quotation_number,
      payload: {
        contactId: header.customer_id,
        docDate,
        taxDate: docDate,
        currency: header.currency,
        fxRate: header.fx_rate,
        amount: toDec2(netSubtotal),
        description: input.notes?.trim()
          ? `${header.quotation_number}: ${input.notes.trim()}`
          : `Invoice from Quotation ${header.quotation_number}`,
        quotationId: header.id,
        quotationNumber: header.quotation_number,
        lines: draftLines,
      },
    };
  }

  async markConvertedToDraft(
    tx: DbTx,
    input: { entityId: string; quotationId: string; draftId: string },
  ): Promise<void> {
    const now = new Date();
    await tx
      .updateTable("ops.sales_quotations")
      .set({
        status: "converted",
        converted_draft_id: input.draftId,
        accepted_at: now,
        updated_at: now,
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.quotationId)
      .execute();
  }

  async recordConvertedDocument(
    tx: DbTx,
    input: { entityId: string; quotationId: string; documentId: string },
  ): Promise<void> {
    await tx
      .updateTable("ops.sales_quotations")
      .set({
        converted_document_id: input.documentId,
        updated_at: new Date(),
      })
      .where("entity_id", "=", input.entityId)
      .where("id", "=", input.quotationId)
      .execute();
  }
}
