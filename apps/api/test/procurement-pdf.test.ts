import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { newUuidV7 } from "@zeroerp/contracts";
import { createZeroErpDb, LocalFsBlobStore, runInOrgTx, runMigrations, sql } from "@zeroerp/db";
import { thaiLocalizationPack } from "@zeroerp/pack-th";
import { createZeroErpRuntime, type ZeroErpRuntime } from "@zeroerp/runtime";
import { renderPurchaseOrderPdf } from "../src/services/procurement-pdf.service.ts";

const migratorUrl = process.env.DATABASE_MIGRATOR_URL!;
const appUrl = process.env.DATABASE_URL!;

describe("Procurement Typst PO PDF rendering", () => {
  let runtime: ZeroErpRuntime;
  let migratorDb: ReturnType<typeof createZeroErpDb>;
  const orgId = newUuidV7();
  const entityId = newUuidV7();
  const userId = newUuidV7();
  let poId = "";

  beforeAll(async () => {
    await runMigrations(migratorUrl);
    const zdb = createZeroErpDb({ appUrl });
    migratorDb = createZeroErpDb({ appUrl: migratorUrl });
    runtime = createZeroErpRuntime({
      db: zdb,
      blobStore: new LocalFsBlobStore(tmpdir()),
      packs: [thaiLocalizationPack],
    });

    await sql`INSERT INTO sys.orgs (id, slug, name) VALUES (${orgId}, ${`pdf-po-${orgId.slice(-12)}`}, 'PO PDF Org')`.execute(
      migratorDb.db,
    );
    await sql`
      INSERT INTO sys.entities (id, org_id, legal_name, legal_name_local, tax_id, branch_code, legal_type, timezone, functional_currency, functional_currency_scale, active_pack_id)
      VALUES (${entityId}, ${orgId}, 'ZeroERP Thailand Co., Ltd.', 'บริษัท ซีโร่อีอาร์พี ไทย จำกัด', '0105560001234', '00000', 'thai_co_ltd', 'Asia/Bangkok', 'THB', 2, 'pack.th')
    `.execute(migratorDb.db);

    let vendorId = "";
    await runInOrgTx(zdb.db, orgId, async (tx) => {
      const v = await runtime.contacts.createContact(tx, {
        orgId,
        entityId,
        contactType: "vendor",
        legalType: "corporate",
        name: "Bangkok Paper Supply Co., Ltd.",
        nameLocal: "บริษัท กรุงเทพกระดาษ จำกัด",
        taxId: "0105559998888",
        paymentTermsDays: 30,
      });
      vendorId = v.id;
    });

    const created = await runtime.procurementOrchestrator.createPurchaseOrder({
      orgId,
      entityId,
      vendorId,
      orderDate: "2026-12-27",
      expectedDeliveryDate: "2026-12-31",
      currency: "THB",
      createdByUserId: userId,
      createdByActor: `user:${userId}`,
      notes: "Deliver to HQ loading bay",
      lines: [
        {
          vendorSku: "BP-A4-80G",
          description: "A4 80gsm Copy Paper",
          qtyOrdered: "20",
          unitPriceTx: "450.00",
        },
      ],
    });
    poId = created.id;
  });

  afterAll(async () => {
    await migratorDb?.close();
    await runtime?.db.close();
  });

  test("renders bilingual EN/TH Purchase Order PDF via Typst", async () => {
    const res = await renderPurchaseOrderPdf(runtime, { orgId, entityId, poId });
    expect(res.poNumber).toMatch(/^PO-202612-\d{4}$/);
    expect(res.revisionNo).toBe(1);
    expect(res.pdfBytes.byteLength).toBeGreaterThan(1000);
    // Verify PDF magic header %PDF-
    expect(new TextDecoder().decode(res.pdfBytes.slice(0, 5))).toBe("%PDF-");
  });

  test("ResendEmailAdapter encodes PDF attachments as base64 in outgoing payload", async () => {
    const { ResendEmailAdapter } = await import("@zeroerp/runtime");
    const pdf = await renderPurchaseOrderPdf(runtime, { orgId, entityId, poId });
    let capturedBody = "";
    const adapter = new ResendEmailAdapter({
      apiKey: "re_test_key",
      from: "erp@zeroerp.local",
      fetchImpl: (async (_url, init) => {
        capturedBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ id: "msg_123" }), { status: 200 });
      }) as typeof fetch,
    });
    const sent = await adapter.send({
      to: "vendor@example.com",
      subject: `Purchase Order ${pdf.poNumber}`,
      text: "Attached",
      html: "<p>Attached</p>",
      attachments: [
        {
          filename: `${pdf.poNumber}.pdf`,
          content: pdf.pdfBytes,
          contentType: "application/pdf",
        },
      ],
    });
    expect(sent.status).toBe("sent");
    const parsed = JSON.parse(capturedBody) as {
      attachments?: Array<{ filename: string; content: string }>;
    };
    expect(parsed.attachments?.[0]?.filename).toBe(`${pdf.poNumber}.pdf`);
    expect(parsed.attachments?.[0]?.content.length).toBeGreaterThan(1000);
  });
});
