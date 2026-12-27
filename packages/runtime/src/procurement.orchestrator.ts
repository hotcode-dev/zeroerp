import {
  type BillPoLinkInput,
  type CounterpartyLegalType,
  type CurrencyCode,
  type DecimalString,
  type DraftWarning,
  type FiscalDate,
  type GoodsReceiptType,
  newUuidV7,
  type PurchaseOrderLineInput,
  type PurchaseOrderStatus,
  type UUIDv7,
} from "@zeroerp/contracts";
import {
  type DocumentService,
  ProcurementDomainError,
  type ProcurementService,
} from "@zeroerp/core";
import { runInOrgTx, type ZeroErpKysely } from "@zeroerp/db";
import Decimal from "decimal.js";
import type { DraftService } from "./drafts.service.ts";
import type { FxResolverService } from "./fx-resolver.service.ts";
import type { LocalizationPackRegistry } from "./pack-registry.ts";

function addDaysToFiscalDate(date: FiscalDate, days: number): FiscalDate {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days)); // financial-math-ok
  return dt.toISOString().slice(0, 10) as FiscalDate;
}

export class ProcurementOrchestrator {
  constructor(
    private readonly db: ZeroErpKysely,
    private readonly procurement: ProcurementService,
    private readonly documents: DocumentService,
    private readonly drafts: DraftService,
    private readonly packs: LocalizationPackRegistry,
    private readonly fxResolver: FxResolverService,
  ) {}

  private async resolveFxForPo(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    currency: CurrencyCode;
    functionalCurrency: CurrencyCode;
    orderDate: FiscalDate;
    packId: string;
    explicitFxRate?: DecimalString;
  }): Promise<{ fxRate: DecimalString; fxRateDate: FiscalDate; fxRateSource: string }> {
    if (input.currency === input.functionalCurrency) {
      return { fxRate: "1", fxRateDate: input.orderDate, fxRateSource: "system" };
    }
    const resolved = await this.fxResolver.resolveOrFetch({
      orgId: input.orgId,
      entityId: input.entityId,
      baseCurrency: input.currency,
      quoteCurrency: input.functionalCurrency,
      docDate: input.orderDate,
      rateType: "central_bank_sell",
      packId: input.packId,
      ...(input.explicitFxRate ? { explicitFxRate: input.explicitFxRate } : {}),
    });
    return {
      fxRate: resolved.rate,
      fxRateDate: resolved.rateDate,
      fxRateSource: resolved.source,
    };
  }

  private estimatePoTax(input: {
    packId: string;
    taxRegime: "non_vat" | "vat_registered" | "sales_tax";
    currency: CurrencyCode;
    functionalCurrency: CurrencyCode;
    fxRate: DecimalString;
    orderDate: FiscalDate;
    vendorLegalType: CounterpartyLegalType;
    lines: readonly PurchaseOrderLineInput[];
  }): DecimalString {
    const pack = this.packs.get(input.packId);
    const computed = pack.computeDocumentTaxes(
      {
        docType: "bill",
        taxRegime: input.taxRegime,
        currency: input.currency,
        functionalCurrency: input.functionalCurrency,
        fxRate: input.fxRate,
        counterpartyLegalType: input.vendorLegalType,
        lines: input.lines.map((line, idx) => {
          const lineAmt = new Decimal(line.qtyOrdered)
            .mul(line.unitPriceTx)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2);
          return {
            lineNo: idx + 1, // financial-math-ok
            description: line.description,
            accountId: line.accountId ?? newUuidV7(),
            quantity: line.qtyOrdered,
            unitPriceTx: line.unitPriceTx,
            lineAmountTx: lineAmt,
            taxPoint: line.taxPoint ?? "accrual",
            taxDeductibility: line.taxDeductibility ?? "deductible",
            isReverseCharge: line.isReverseCharge ?? false,
            taxBorneBy: "payee",
            isContinuousContract: false,
            ...(line.explicitTaxRate ? { explicitTaxRate: line.explicitTaxRate } : {}),
            ...(line.whtIncomeType ? { whtIncomeType: line.whtIncomeType } : {}),
          };
        }),
      },
      input.orderDate,
    );
    return computed.taxTotalTx;
  }

  async createPurchaseOrder(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    vendorId: UUIDv7;
    orderDate: FiscalDate;
    expectedDeliveryDate?: FiscalDate;
    currency: CurrencyCode;
    fxRate?: DecimalString;
    paymentTermsDays?: number;
    paymentTermsLabel?: string;
    shippingAddress?: string;
    notes?: string;
    createdByUserId?: UUIDv7;
    createdByActor: string;
    lines: readonly PurchaseOrderLineInput[];
  }) {
    const pre = await runInOrgTx(this.db, input.orgId, async (tx) => {
      const entity = await tx
        .selectFrom("sys.entities")
        .selectAll()
        .where("id", "=", input.entityId)
        .executeTakeFirstOrThrow();
      const vendor = await tx
        .selectFrom("ops.contacts")
        .select(["id", "legal_type"])
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.vendorId)
        .executeTakeFirst();
      if (!vendor) {
        throw new ProcurementDomainError("VENDOR_NOT_FOUND", "Vendor contact not found.", 404);
      }
      const pack = this.packs.get(entity.active_pack_id);
      const regime = await this.documents.resolveDocumentTaxRegime(tx, {
        entityId: input.entityId,
        taxDate: input.orderDate,
        fallbackPackId: pack.id,
        fallbackPackVersion: pack.version,
      });
      return { entity, vendor, regime, pack };
    });

    const fx = await this.resolveFxForPo({
      orgId: input.orgId,
      entityId: input.entityId,
      currency: input.currency,
      functionalCurrency: pre.entity.functional_currency as CurrencyCode,
      orderDate: input.orderDate,
      packId: pre.pack.id,
      ...(input.fxRate ? { explicitFxRate: input.fxRate } : {}),
    });

    const pack = pre.pack;
    const estimatedTaxTx = this.estimatePoTax({
      packId: pack.id,
      taxRegime: pre.regime.taxRegime,
      currency: input.currency,
      functionalCurrency: pre.entity.functional_currency as CurrencyCode,
      fxRate: fx.fxRate,
      orderDate: input.orderDate,
      vendorLegalType: pre.vendor.legal_type as CounterpartyLegalType,
      lines: input.lines,
    });

    return runInOrgTx(this.db, input.orgId, (tx) =>
      this.procurement.createPurchaseOrder(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        vendorId: input.vendorId,
        orderDate: input.orderDate,
        ...(input.expectedDeliveryDate ? { expectedDeliveryDate: input.expectedDeliveryDate } : {}),
        currency: input.currency,
        fxRate: fx.fxRate,
        fxRateDate: fx.fxRateDate,
        fxRateSource: fx.fxRateSource,
        ...(input.paymentTermsDays !== undefined
          ? { paymentTermsDays: input.paymentTermsDays }
          : {}),
        ...(input.paymentTermsLabel ? { paymentTermsLabel: input.paymentTermsLabel } : {}),
        ...(input.shippingAddress ? { shippingAddress: input.shippingAddress } : {}),
        ...(input.notes ? { notes: input.notes } : {}),
        taxRegime: pre.regime.taxRegime,
        packId: pack.id,
        packVersion: pack.version,
        estimatedTaxTx,
        functionalScale: pre.entity.functional_currency_scale,
        ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
        createdByActor: input.createdByActor,
        lines: input.lines,
      }),
    );
  }

  async updateOrRevisePurchaseOrder(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    poId: UUIDv7;
    expectedDeliveryDate?: FiscalDate | null;
    paymentTermsDays?: number | null;
    paymentTermsLabel?: string | null;
    shippingAddress?: string | null;
    notes?: string | null;
    changedByUserId: UUIDv7;
    revisionReason?: string;
    lines: readonly (PurchaseOrderLineInput & { id?: string | undefined })[];
  }) {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const entity = await tx
        .selectFrom("sys.entities")
        .selectAll()
        .where("id", "=", input.entityId)
        .executeTakeFirstOrThrow();
      const po = await this.procurement.getPurchaseOrder(tx, input.entityId, input.poId);
      if (!po) {
        throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
      }
      const estimatedTaxTx = this.estimatePoTax({
        packId: po.header.pack_id,
        taxRegime: po.header.tax_regime as "non_vat" | "vat_registered" | "sales_tax",
        currency: po.header.currency as CurrencyCode,
        functionalCurrency: entity.functional_currency as CurrencyCode,
        fxRate: po.header.fx_rate,
        orderDate: po.header.order_date as FiscalDate,
        vendorLegalType: po.header.vendor_legal_type as CounterpartyLegalType,
        lines: input.lines,
      });

      return this.procurement.updateOrRevisePurchaseOrder(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        poId: input.poId,
        ...(input.expectedDeliveryDate !== undefined
          ? { expectedDeliveryDate: input.expectedDeliveryDate }
          : {}),
        ...(input.paymentTermsDays !== undefined
          ? { paymentTermsDays: input.paymentTermsDays }
          : {}),
        ...(input.paymentTermsLabel !== undefined
          ? { paymentTermsLabel: input.paymentTermsLabel }
          : {}),
        ...(input.shippingAddress !== undefined ? { shippingAddress: input.shippingAddress } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        estimatedTaxTx,
        functionalScale: entity.functional_currency_scale,
        changedByUserId: input.changedByUserId,
        ...(input.revisionReason ? { revisionReason: input.revisionReason } : {}),
        lines: input.lines,
      });
    });
  }

  /**
   * Generates a pre-linked `core.expense` (Vendor Bill) draft in `sys.drafts` from a Purchase Order,
   * automatically linking lines in `ops.procurement_bill_links` and flagging any match variance.
   */
  async createBillDraftFromPo(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    poId: UUIDv7;
    billDate: FiscalDate;
    defaultExpenseAccountId?: UUIDv7;
    sourceActor: "human" | "agent_mcp" | "system_worker";
    actorId: string;
    sourceChannel: string;
    lines?: readonly {
      poLineId: UUIDv7;
      quantity: DecimalString;
      unitPriceTx?: DecimalString | undefined;
      accountId?: UUIDv7 | undefined;
      goodsReceiptLineId?: UUIDv7 | undefined;
    }[];
  }) {
    const context = await runInOrgTx(this.db, input.orgId, async (tx) => {
      const po = await this.procurement.getPurchaseOrder(tx, input.entityId, input.poId);
      if (!po) {
        throw new ProcurementDomainError("PO_NOT_FOUND", "Purchase order not found.", 404);
      }
      if (po.header.status === "draft" || po.header.status === "cancelled") {
        throw new ProcurementDomainError(
          "PO_NOT_BILLABLE",
          `Cannot generate a Vendor Bill from PO in status '${po.header.status}'.`,
          422,
        );
      }

      // Resolve fallback expense account if a PO line has no account_id.
      let fallbackAccountId = input.defaultExpenseAccountId;
      if (!fallbackAccountId) {
        const expAcc = await tx
          .selectFrom("ledger.accounts")
          .select("id")
          .where("entity_id", "=", input.entityId)
          .where("account_type", "=", "expense")
          .where("is_active", "=", true)
          .orderBy("code", "asc")
          .executeTakeFirst();
        fallbackAccountId = expAcc?.id;
      }

      return { po, fallbackAccountId };
    });

    const { po, fallbackAccountId } = context;
    const poLineMap = new Map(po.lines.map((l) => [l.id, l]));

    const selectedLines: Array<{
      poLine: (typeof po.lines)[number];
      qty: Decimal;
      unitPriceTx: Decimal;
      accountId: string;
      goodsReceiptLineId?: string;
    }> = [];

    if (input.lines && input.lines.length > 0) {
      for (const reqLine of input.lines) {
        const poLine = poLineMap.get(reqLine.poLineId);
        if (!poLine) {
          throw new ProcurementDomainError(
            "PO_LINE_NOT_FOUND",
            `PO line ${reqLine.poLineId} not found.`,
            422,
          );
        }
        const acctId = reqLine.accountId ?? poLine.account_id ?? fallbackAccountId;
        if (!acctId) {
          throw new ProcurementDomainError(
            "EXPENSE_ACCOUNT_REQUIRED",
            `Line #${poLine.line_no} requires a GL expense account to create a Vendor Bill draft.`,
            422,
          );
        }
        selectedLines.push({
          poLine,
          qty: new Decimal(reqLine.quantity),
          unitPriceTx: new Decimal(reqLine.unitPriceTx ?? poLine.unit_price_tx),
          accountId: acctId,
          ...(reqLine.goodsReceiptLineId ? { goodsReceiptLineId: reqLine.goodsReceiptLineId } : {}),
        });
      }
    } else {
      for (const poLine of po.lines) {
        const ceiling =
          poLine.match_mode === "three_way"
            ? new Decimal(poLine.qty_received_net)
            : new Decimal(poLine.qty_ordered);
        const remaining = ceiling.minus(poLine.qty_billed);
        if (remaining.lte(0)) continue;
        const acctId = poLine.account_id ?? fallbackAccountId;
        if (!acctId) {
          throw new ProcurementDomainError(
            "EXPENSE_ACCOUNT_REQUIRED",
            `Line #${poLine.line_no} requires a GL expense account to create a Vendor Bill draft.`,
            422,
          );
        }
        selectedLines.push({
          poLine,
          qty: remaining,
          unitPriceTx: new Decimal(poLine.unit_price_tx),
          accountId: acctId,
        });
      }
    }

    if (selectedLines.length === 0) {
      throw new ProcurementDomainError(
        "NO_BILLABLE_PO_LINES",
        "No unbilled PO/received quantities are available to generate a Vendor Bill draft. For 3-way match items, record a Goods Receipt first or pass explicit line quantities.",
        422,
      );
    }

    let totalAmount = new Decimal(0);
    const draftLines = selectedLines.map((s) => {
      const lineAmt = s.qty.mul(s.unitPriceTx).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      totalAmount = totalAmount.plus(lineAmt);
      return {
        ...(s.poLine.item_id ? { itemId: s.poLine.item_id } : {}),
        description: s.poLine.description,
        accountId: s.accountId,
        quantity: s.qty.toFixed(6),
        unitPriceTx: s.unitPriceTx.toFixed(6),
        lineAmountTx: lineAmt.toFixed(2),
        taxPoint: s.poLine.tax_point,
        taxDeductibility: s.poLine.tax_deductibility,
        isReverseCharge: s.poLine.is_reverse_charge,
        ...(s.poLine.explicit_tax_rate ? { explicitTaxRate: s.poLine.explicit_tax_rate } : {}),
        ...(s.poLine.wht_income_type ? { whtIncomeType: s.poLine.wht_income_type } : {}),
      };
    });

    const termsDays = po.header.payment_terms_days ?? 30;
    const dueDate = addDaysToFiscalDate(input.billDate, termsDays);

    const draft = await this.drafts.createDraft(this.db, {
      orgId: input.orgId,
      entityId: input.entityId,
      moduleId: "core.invoicing",
      kind: "core.expense",
      payload: {
        contactId: po.header.vendor_id,
        docDate: input.billDate,
        dueDate,
        taxDate: input.billDate,
        currency: po.header.currency,
        fxRate: po.header.fx_rate,
        amount: totalAmount.toFixed(2),
        description: `Vendor Bill for ${po.header.po_number}`,
        purchaseOrderId: po.header.id,
        poNumber: po.header.po_number,
        lines: draftLines,
      },
      sourceActor: input.sourceActor,
      actorId: input.actorId,
      sourceChannel: input.sourceChannel,
    });

    const linkInputs: BillPoLinkInput[] = selectedLines.map((s, idx) => ({
      documentLineNo: idx + 1, // financial-math-ok
      purchaseOrderId: po.header.id,
      poLineId: s.poLine.id,
      ...(s.goodsReceiptLineId ? { goodsReceiptLineId: s.goodsReceiptLineId } : {}),
      matchedQty: s.qty.toFixed(6),
      billedUnitPriceTx: s.unitPriceTx.toFixed(6),
    }));

    const matchResult = await this.linkExistingDraftToPo({
      orgId: input.orgId,
      entityId: input.entityId,
      draftId: draft.id,
      links: linkInputs,
    });

    return { draftId: draft.id, matchResult };
  }

  /**
   * Links an existing pending Vendor Bill draft in `sys.drafts` to 1..N PO/GRN lines,
   * evaluates 2-way/3-way variances, and synchronizes `PROCUREMENT_VARIANCE` warnings
   * and `risk_tier` on `sys.drafts`.
   */
  async linkExistingDraftToPo(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    draftId: UUIDv7;
    links: readonly BillPoLinkInput[];
  }) {
    return runInOrgTx(this.db, input.orgId, async (tx) => {
      const draftRow = await tx
        .selectFrom("sys.drafts")
        .selectAll()
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.draftId)
        .forUpdate()
        .executeTakeFirst();

      if (!draftRow) {
        throw new ProcurementDomainError("DRAFT_NOT_FOUND", "Draft not found.", 404);
      }
      if (draftRow.status !== "pending") {
        throw new ProcurementDomainError(
          "DRAFT_NOT_PENDING",
          `Only pending drafts can be linked to Purchase Orders (status: ${draftRow.status}).`,
          422,
        );
      }

      const payload = (
        typeof draftRow.payload_jsonb === "string"
          ? JSON.parse(draftRow.payload_jsonb)
          : draftRow.payload_jsonb
      ) as Record<string, unknown>;
      const fxRate = (typeof payload.fxRate === "string" ? payload.fxRate : "1") as DecimalString;

      const matchResult = await this.procurement.evaluateAndLinkBillDraft(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        draftId: input.draftId,
        fxRate,
        links: input.links,
      });

      const existingWarnings: DraftWarning[] = Array.isArray(draftRow.warnings_jsonb)
        ? (draftRow.warnings_jsonb as DraftWarning[])
        : typeof draftRow.warnings_jsonb === "string"
          ? (JSON.parse(draftRow.warnings_jsonb) as DraftWarning[])
          : [];

      const nonProcWarnings = existingWarnings.filter((w) => w.code !== "PROCUREMENT_VARIANCE");
      const nextWarnings = [...nonProcWarnings, ...matchResult.warnings];
      const nextRiskTier = nextWarnings.length > 0 ? "needs_attention" : "routine";

      await tx
        .updateTable("sys.drafts")
        .set({
          warnings_jsonb: JSON.stringify(nextWarnings),
          risk_tier: nextRiskTier,
          updated_at: new Date(),
        })
        .where("entity_id", "=", input.entityId)
        .where("id", "=", input.draftId)
        .execute();

      return matchResult;
    });
  }

  /**
   * Records a Goods Receipt (GRN) or Return-to-Vendor (RTV), optionally staging a draft
   * `core.credit_note` in `sys.drafts` when returning goods against a previously billed PO.
   */
  async createGoodsReceipt(input: {
    orgId: UUIDv7;
    entityId: UUIDv7;
    purchaseOrderId: UUIDv7;
    receiptType: GoodsReceiptType;
    originalReceiptId?: UUIDv7;
    receiptDate: FiscalDate;
    deliveryNoteNo?: string;
    attachmentSha256?: string;
    notes?: string;
    receivedByUserId: UUIDv7;
    createCreditNoteDraft?: boolean;
    lines: readonly {
      poLineId: UUIDv7;
      qtyReceived: DecimalString;
      qtyRejected?: DecimalString | undefined;
      rejectionReason?: string | undefined;
      notes?: string | undefined;
    }[];
  }): Promise<{
    id: string;
    receiptNumber: string;
    poStatus: PurchaseOrderStatus;
    creditNoteDraftId?: string;
  }> {
    const res = await runInOrgTx(this.db, input.orgId, async (tx) => {
      const created = await this.procurement.createGoodsReceipt(tx, {
        orgId: input.orgId,
        entityId: input.entityId,
        purchaseOrderId: input.purchaseOrderId,
        receiptType: input.receiptType,
        ...(input.originalReceiptId ? { originalReceiptId: input.originalReceiptId } : {}),
        receiptDate: input.receiptDate,
        ...(input.deliveryNoteNo ? { deliveryNoteNo: input.deliveryNoteNo } : {}),
        ...(input.attachmentSha256 ? { attachmentSha256: input.attachmentSha256 } : {}),
        ...(input.notes ? { notes: input.notes } : {}),
        receivedByUserId: input.receivedByUserId,
        lines: input.lines,
      });

      let creditNoteSeed: {
        vendorId: string;
        currency: string;
        fxRate: string;
        parentDocumentId: string;
        amountTx: string;
        poNumber: string;
      } | null = null;

      if (input.receiptType === "return" && input.createCreditNoteDraft) {
        const po = await this.procurement.getPurchaseOrder(
          tx,
          input.entityId,
          input.purchaseOrderId,
        );
        const postedLink = po?.billLinks.find((l) => l.commercial_document_id !== null);
        if (po && postedLink?.commercial_document_id) {
          const linePriceMap = new Map(po.lines.map((l) => [l.id, l.unit_price_tx]));
          let returnAmount = new Decimal(0);
          for (const l of input.lines) {
            const p = linePriceMap.get(l.poLineId) ?? "0";
            returnAmount = returnAmount.plus(new Decimal(l.qtyReceived).mul(p));
          }
          if (returnAmount.gt(0)) {
            creditNoteSeed = {
              vendorId: po.header.vendor_id,
              currency: po.header.currency,
              fxRate: po.header.fx_rate,
              parentDocumentId: postedLink.commercial_document_id,
              amountTx: returnAmount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
              poNumber: po.header.po_number,
            };
          }
        }
      }

      return { created, creditNoteSeed };
    });

    let creditNoteDraftId: string | undefined;
    if (res.creditNoteSeed) {
      const cnDraft = await this.drafts.createDraft(this.db, {
        orgId: input.orgId,
        entityId: input.entityId,
        moduleId: "core.invoicing",
        kind: "core.credit_note",
        payload: {
          parentDocumentId: res.creditNoteSeed.parentDocumentId,
          contactId: res.creditNoteSeed.vendorId,
          docDate: input.receiptDate,
          currency: res.creditNoteSeed.currency,
          fxRate: res.creditNoteSeed.fxRate,
          amount: res.creditNoteSeed.amountTx,
          description: `Return to Vendor (${res.created.receiptNumber}) for ${res.creditNoteSeed.poNumber}`,
        },
        sourceActor: "human",
        actorId: input.receivedByUserId,
        sourceChannel: "web",
      });
      creditNoteDraftId = cnDraft.id;
    }

    return {
      ...res.created,
      ...(creditNoteDraftId ? { creditNoteDraftId } : {}),
    };
  }
}
