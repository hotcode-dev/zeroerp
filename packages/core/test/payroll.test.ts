import { describe, expect, it } from "bun:test";
import { isValidThaiTaxId, newUuidV7 } from "@zeroerp/contracts";
import { createModuleTestHarness } from "@zeroerp/module-sdk";
import Decimal from "decimal.js";
import {
  applyProgressivePitBrackets,
  calculatePayrollLine,
  formatPayDateBeDdMmYyyy,
  formatPnd1RdPrepTxt,
  formatSso110Csv,
  PayrollCalculationError,
  PayrollCompensationSchema,
  payrollModule,
  THAI_PAYROLL_TAX_TABLES,
} from "../src/index.ts";

const VALID_TAX_ID_ALICE = "1100700000001";
const VALID_TAX_ID_BOB = "1100700000019";

describe("Thai payroll statutory calculator (thai-payroll-calc.ts)", () => {
  it("validates Thai 13-digit Tax ID via Mod-11 in @zeroerp/contracts", () => {
    expect(isValidThaiTaxId(VALID_TAX_ID_ALICE)).toBe(true);
    expect(isValidThaiTaxId(VALID_TAX_ID_BOB)).toBe(true);
    expect(isValidThaiTaxId("1100700000002")).toBe(false);
    expect(isValidThaiTaxId("12345")).toBe(false);
  });

  it("matches CUJ 3 exact arithmetic (45,000 THB salary, SSF 33, no PVD/bonus)", () => {
    const res = calculatePayrollLine({
      countryCode: "TH",
      taxYear: 2026,
      baseSalaryMonthly: "45000.00",
      ssoEnrolled: true,
      ssoSection: "33",
      pvdEmployeeRate: "0.00",
      pvdEmployerRate: "0.00",
    });

    expect(res.grossPay).toBe("45000.00");
    expect(res.assessableWage).toBe("15000.00");
    expect(res.ssoEmployee).toBe("750.00");
    expect(res.ssoEmployer).toBe("750.00");
    expect(res.pnd1Wht).toBe("1216.67");
    expect(res.netPay).toBe("43033.33");
  });

  it("enforces SSF floor (1,650), ceiling (15,000), and zero-gross edge cases", () => {
    const zeroGross = calculatePayrollLine({
      countryCode: "TH",
      baseSalaryMonthly: "0.00",
      ssoEnrolled: true,
      ssoSection: "33",
      pvdEmployeeRate: "0.00",
      pvdEmployerRate: "0.00",
    });
    expect(zeroGross.assessableWage).toBe("0.00");
    expect(zeroGross.ssoEmployee).toBe("0.00");
    expect(zeroGross.ssoEmployer).toBe("0.00");

    const belowFloor = calculatePayrollLine({
      countryCode: "TH",
      baseSalaryMonthly: "1000.00",
      ssoEnrolled: true,
      ssoSection: "33",
      pvdEmployeeRate: "0.00",
      pvdEmployerRate: "0.00",
    });
    expect(belowFloor.assessableWage).toBe("1650.00");
    // 1650 * 0.05 = 82.5 -> nearest baht ROUND_HALF_UP = 83
    expect(belowFloor.ssoEmployee).toBe("83.00");
    expect(belowFloor.ssoEmployer).toBe("83.00");

    const exactCeiling = calculatePayrollLine({
      countryCode: "TH",
      baseSalaryMonthly: "15000.00",
      ssoEnrolled: true,
      ssoSection: "33",
      pvdEmployeeRate: "0.00",
      pvdEmployerRate: "0.00",
    });
    expect(exactCeiling.assessableWage).toBe("15000.00");
    expect(exactCeiling.ssoEmployee).toBe("750.00");
  });

  it("computes all 8 Thai PIT progressive brackets accurately", () => {
    const brackets = THAI_PAYROLL_TAX_TABLES[2026]!.pitBrackets;
    // 0% up to 150k
    expect(applyProgressivePitBrackets(new Decimal("150000"), brackets).toFixed(2)).toBe("0.00");
    // 5% on 150k..300k => 7,500
    expect(applyProgressivePitBrackets(new Decimal("300000"), brackets).toFixed(2)).toBe("7500.00");
    // 10% on 300k..500k => +20,000 = 27,500
    expect(applyProgressivePitBrackets(new Decimal("500000"), brackets).toFixed(2)).toBe(
      "27500.00",
    );
    // 15% on 500k..750k => +37,500 = 65,000
    expect(applyProgressivePitBrackets(new Decimal("750000"), brackets).toFixed(2)).toBe(
      "65000.00",
    );
    // 20% on 750k..1M => +50,000 = 115,000
    expect(applyProgressivePitBrackets(new Decimal("1000000"), brackets).toFixed(2)).toBe(
      "115000.00",
    );
    // 25% on 1M..2M => +250,000 = 365,000
    expect(applyProgressivePitBrackets(new Decimal("2000000"), brackets).toFixed(2)).toBe(
      "365000.00",
    );
    // 30% on 2M..5M => +900,000 = 1,265,000
    expect(applyProgressivePitBrackets(new Decimal("5000000"), brackets).toFixed(2)).toBe(
      "1265000.00",
    );
    // 35% above 5M => 5,100,000 => 1,265,000 + 35,000 = 1,300,000
    expect(applyProgressivePitBrackets(new Decimal("5100000"), brackets).toFixed(2)).toBe(
      "1300000.00",
    );
  });

  it("computes marginal bonus delta WHT and PVD deductions with annual cap", () => {
    const withBonus = calculatePayrollLine({
      countryCode: "TH",
      taxYear: 2026,
      baseSalaryMonthly: "45000.00",
      bonus: "50000.00",
      ssoEnrolled: true,
      ssoSection: "33",
      pvdEmployeeRate: "0.05",
      pvdEmployerRate: "0.05",
    });

    // pvdEmployee = 45000 * 0.05 = 2250.00; annual = 27000 (< 15% of 540k and < 500k)
    expect(withBonus.pvdEmployee).toBe("2250.00");
    expect(withBonus.pvdEmployer).toBe("2250.00");
    // Regular net taxable = 540,000 - 100,000 - (60,000 + 9,000 + 27,000) = 344,000
    // Regular annual tax = 7,500 + (44,000 * 0.10) = 11,900 -> monthly = 991.6666...
    // With +50,000 bonus -> net taxable 394,000 (all in 10% bracket) -> bonusWht = 5,000.00
    // Total PND.1 WHT = 5,991.67
    expect(withBonus.pnd1Wht).toBe("5991.67");
    expect(withBonus.grossPay).toBe("95000.00");
    expect(withBonus.netPay).toBe("86008.33");
  });

  it("computes gross-to-net with zero Thai statutory deductions for non-Thai entities", () => {
    const usLine = calculatePayrollLine({
      countryCode: "US",
      baseSalaryMonthly: "5000.00",
      allowances: "500.00",
      ssoEnrolled: true,
      ssoSection: "33",
      pvdEmployeeRate: "0.04",
      pvdEmployerRate: "0.04",
    });
    expect(usLine.grossPay).toBe("5500.00");
    expect(usLine.ssoEmployee).toBe("0.00");
    expect(usLine.ssoEmployer).toBe("0.00");
    expect(usLine.pnd1Wht).toBe("0.00");
    expect(usLine.pvdEmployee).toBe("200.00");
    expect(usLine.netPay).toBe("5300.00");
  });

  it("throws NEGATIVE_NET_PAY when deductions exceed gross", () => {
    expect(() =>
      calculatePayrollLine({
        countryCode: "US",
        baseSalaryMonthly: "1000.00",
        ssoEnrolled: false,
        ssoSection: "none",
        pvdEmployeeRate: "1.50",
        pvdEmployerRate: "0.00",
      }),
    ).toThrow(PayrollCalculationError);
  });

  it("formats RD Prep PND.1 pipe-delimited text (stripping pipes) and SSO 1-10 CSV (UTF-8 BOM)", () => {
    expect(formatPayDateBeDdMmYyyy("2026-12-30")).toBe("30122569");

    const txt = formatPnd1RdPrepTxt("2026-12-30", [
      {
        taxId13: VALID_TAX_ID_ALICE,
        displayName: "Ms. Alice|BadPipe Somchai",
        grossPay: "45000.00",
        assessableWage: "15000.00",
        ssoEmployee: "750.00",
        ssoEmployer: "750.00",
        pnd1Wht: "1216.67",
      },
    ]);
    expect(txt).toBe(
      `1|${VALID_TAX_ID_ALICE}|Ms.|Alice BadPipe|Somchai|30122569|45000.00|1216.67|1\r\n`,
    );

    const csv = formatSso110Csv([
      {
        taxId13: VALID_TAX_ID_ALICE,
        displayName: "Ms. Alice Somchai",
        grossPay: "45000.00",
        assessableWage: "15000.00",
        ssoEmployee: "750.00",
        ssoEmployer: "750.00",
        pnd1Wht: "1216.67",
      },
    ]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain(
      "taxId13,prefix,firstName,lastName,assessableWage,ssoEmployee,ssoEmployer",
    );
    expect(csv).toContain(`${VALID_TAX_ID_ALICE},Ms.,Alice,Somchai,15000.00,750.00,750.00`);
  });
});

describe("ext.payroll module routes, staging, reopen, payslips & MCP", () => {
  it("runs full compensation -> calculate -> approve -> reopen -> payslip isolation -> MCP flow", async () => {
    const aliceId = newUuidV7();
    const bobId = newUuidV7();
    let renderedPdfData: Record<string, unknown> | null = null;

    const peopleMock = {
      async getProfileByUserId(userId: string) {
        if (userId === aliceId) {
          return {
            id: newUuidV7(),
            userId: aliceId,
            employeeCode: "EMP-001",
            displayName: "Ms. Alice Somchai",
            bankName: "KBANK",
            bankAccountNo: "012-3-45678-9",
          };
        }
        if (userId === bobId) {
          return {
            id: newUuidV7(),
            userId: bobId,
            employeeCode: "EMP-002",
            displayName: "Mr. Bob Chaiyawat",
            bankName: "SCB",
            bankAccountNo: "987-6-54321-0",
          };
        }
        return null;
      },
    };

    const harness = createModuleTestHarness(payrollModule, {
      services: { "ext.people": peopleMock },
      config: { countryCode: "TH", baseCurrency: "THB", entityLegalName: "Acme TH Co., Ltd." },
      accountCodes: ["5240", "5245", "5246", "2155", "2160", "2165", "2166"],
      pdfRenderer: {
        async render(input) {
          renderedPdfData = input.data;
          return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"
        },
      },
    });

    // 1. Create compensation for Alice & Bob
    const compAlice = await harness.request("POST", "/compensation", {
      body: {
        userId: aliceId,
        baseSalaryMonthly: "45000.00",
        currency: "THB",
        taxId13: VALID_TAX_ID_ALICE,
        ssoEnrolled: true,
        ssoSection: "33",
      },
    });
    expect(compAlice.status).toBe(201);

    const compBob = await harness.request("POST", "/compensation", {
      body: {
        userId: bobId,
        baseSalaryMonthly: "30000.00",
        currency: "THB",
        taxId13: VALID_TAX_ID_BOB,
        ssoEnrolled: true,
        ssoSection: "33",
      },
    });
    expect(compBob.status).toBe(201);

    // 2. Create 2026-12 payroll run
    const createRunRes = await harness.request("POST", "/runs", {
      body: { periodMonth: "2026-12", payDate: "2026-12-30" },
    });
    expect(createRunRes.status).toBe(201);
    const run = (await createRunRes.json()) as { id: string };

    // 3. Calculate run
    const calcRes = await harness.request("POST", `/runs/${run.id}/calculate`, {
      body: {},
    });
    expect(calcRes.status).toBe(200);
    const calcData = (await calcRes.json()) as {
      status: string;
      employeeCount: number;
      lines: Array<{ userId: string; pnd1Wht: string; netPay: string; ssoEmployee: string }>;
    };
    expect(calcData.status).toBe("calculated");
    expect(calcData.employeeCount).toBe(2);
    const aliceLine = calcData.lines.find((l) => l.userId === aliceId)!;
    expect(aliceLine.ssoEmployee).toBe("750.00");
    expect(aliceLine.pnd1Wht).toBe("1216.67");
    expect(aliceLine.netPay).toBe("43033.33");

    // 4. Approve & stage balanced core.journal draft
    const approveRes = await harness.request("POST", `/runs/${run.id}/approve`);
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as {
      status: string;
      draftId: string;
      revision: number;
    };
    expect(approved.status).toBe("staged");
    expect(approved.revision).toBe(1);
    expect(harness.stagedDrafts.has("payroll:2026-12:rev1")).toBe(true);

    const stagedDraft = harness.draftsById.get(approved.draftId)!;
    expect(stagedDraft.kind).toBe("core.journal");
    const jLines = stagedDraft.payload.lines as Array<{ debit: string; credit: string }>;
    const sumDR = jLines.reduce((acc, l) => acc.plus(l.debit), new Decimal(0));
    const sumCR = jLines.reduce((acc, l) => acc.plus(l.credit), new Decimal(0));
    expect(sumDR.equals(sumCR)).toBe(true);

    // 5. Reopen is blocked while draft is still pending
    const blockedReopen = await harness.request("POST", `/runs/${run.id}/reopen`);
    expect(blockedReopen.status).toBe(409);

    // 6. Simulate rejecting the draft in Drafts Inbox -> reopen succeeds and increments revision
    stagedDraft.status = "rejected";
    const reopenRes = await harness.request("POST", `/runs/${run.id}/reopen`);
    expect(reopenRes.status).toBe(200);
    const reopened = (await reopenRes.json()) as { status: string; revision: number };
    expect(reopened.status).toBe("draft");
    expect(reopened.revision).toBe(2);

    // Recalculate & re-approve -> rev2 idempotency key
    expect((await harness.request("POST", `/runs/${run.id}/calculate`, { body: {} })).status).toBe(
      200,
    );
    expect((await harness.request("POST", `/runs/${run.id}/approve`)).status).toBe(200);
    expect(harness.stagedDrafts.has("payroll:2026-12:rev2")).toBe(true);

    // 7. Exports
    const pnd1Res = await harness.request("GET", `/runs/${run.id}/export/pnd1-rdprep`);
    expect(pnd1Res.status).toBe(200);
    expect(pnd1Res.headers.get("content-disposition")).toContain("pnd1-2026-12.txt");
    const pnd1Text = await pnd1Res.text();
    expect(pnd1Text).toContain(VALID_TAX_ID_ALICE);
    expect(pnd1Text).toContain("|30122569|45000.00|1216.67|1");

    const ssoRes = await harness.request("GET", `/runs/${run.id}/export/sso-110`);
    expect(ssoRes.status).toBe(200);
    expect(ssoRes.headers.get("content-disposition")).toContain("sso-110-2026-12.csv");

    // 8. Employee Portal :own payslip isolation
    const aliceSlipsRes = await harness.request("GET", "/my-payslips", {
      permissions: ["ext.payroll:read:own"],
      userId: aliceId,
    });
    expect(aliceSlipsRes.status).toBe(200);
    const aliceSlips = (await aliceSlipsRes.json()) as { items: Array<Record<string, unknown>> };
    expect(aliceSlips.items.length).toBe(1);
    expect(aliceSlips.items[0]?.netPay).toBe("43033.33");
    expect(JSON.stringify(aliceSlips)).not.toContain(bobId);
    expect(JSON.stringify(aliceSlips)).not.toContain(VALID_TAX_ID_BOB);

    // Alice downloads her PDF payslip
    const alicePdfRes = await harness.request("GET", `/my-payslips/${run.id}/pdf`, {
      permissions: ["ext.payroll:read:own"],
      userId: aliceId,
    });
    expect(alicePdfRes.status).toBe(200);
    expect(alicePdfRes.headers.get("content-type")).toBe("application/pdf");
    const pdfPayload = renderedPdfData as Record<string, unknown> | null;
    expect(pdfPayload?.employeeName).toBe("Ms. Alice Somchai");
    expect(pdfPayload?.netPay).toBe("43033.33");

    // Stranger gets 404 on PDF download
    const strangerPdfRes = await harness.request("GET", `/my-payslips/${run.id}/pdf`, {
      permissions: ["ext.payroll:read:own"],
      userId: newUuidV7(),
    });
    expect(strangerPdfRes.status).toBe(404);

    // 9. MCP tools expose aggregate totals only (zero individual salaries or national IDs)
    const mcpTools = harness.getMcpTools();
    const listTool = mcpTools.find((t) => t.name === "list_payroll_runs")!;
    const summaryTool = mcpTools.find((t) => t.name === "get_payroll_summary")!;
    const listOut = await listTool.execute({ limit: 10 }, {} as never);
    const summaryOut = await summaryTool.execute({}, {} as never);
    expect(listOut.markdown).toContain("2026-12");
    expect(listOut.markdown).not.toContain(VALID_TAX_ID_ALICE);
    expect(listOut.markdown).not.toContain("43033.33");
    expect(summaryOut.markdown).toContain("Cumulative Gross");
    expect(summaryOut.markdown).not.toContain(VALID_TAX_ID_ALICE);
  });

  it("rejects approval with 422 MISSING_PAYROLL_ACCOUNTS when required COA accounts are absent", async () => {
    const aliceId = newUuidV7();
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
      accountCodes: ["1110", "2155"], // Missing 5240, 5245, 2160, 2165
    });

    await harness.request("POST", "/compensation", {
      body: {
        userId: aliceId,
        baseSalaryMonthly: "45000.00",
        taxId13: VALID_TAX_ID_ALICE,
      },
    });
    const run = (await (
      await harness.request("POST", "/runs", {
        body: { periodMonth: "2026-12", payDate: "2026-12-30" },
      })
    ).json()) as { id: string };
    await harness.request("POST", `/runs/${run.id}/calculate`, { body: {} });

    const approveRes = await harness.request("POST", `/runs/${run.id}/approve`);
    expect(approveRes.status).toBe(422);
    const errBody = (await approveRes.json()) as { code: string; missingAccounts: string[] };
    expect(errBody.code).toBe("MISSING_PAYROLL_ACCOUNTS");
    expect(errBody.missingAccounts).toContain("5240");
    expect(errBody.missingAccounts).toContain("2165");
  });
});

describe("shared payroll-run fetch-or-404 guard (loadRunOrNotFound)", () => {
  it("returns 404 NOT_FOUND on all six /runs/:id routes when the run does not exist", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const missingRunId = newUuidV7();
    const probes: ReadonlyArray<{ method: "GET" | "POST"; path: string; body?: unknown }> = [
      { method: "GET", path: `/runs/${missingRunId}` },
      { method: "POST", path: `/runs/${missingRunId}/calculate`, body: {} },
      { method: "POST", path: `/runs/${missingRunId}/reopen`, body: {} },
      { method: "POST", path: `/runs/${missingRunId}/approve`, body: {} },
      { method: "GET", path: `/runs/${missingRunId}/export/pnd1-rdprep` },
      { method: "GET", path: `/runs/${missingRunId}/export/sso-110` },
    ];

    const failures: string[] = [];
    for (const probe of probes) {
      const res = await harness.request(probe.method, probe.path, { body: probe.body });
      const body = await res.json();
      const expected = { code: "NOT_FOUND", message: "Payroll run not found." };
      if (res.status !== 404 || JSON.stringify(body) !== JSON.stringify(expected)) {
        failures.push(`${probe.method} ${probe.path} -> ${res.status} ${JSON.stringify(body)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("passes the stored run row through to handlers when it exists", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH", baseCurrency: "THB" },
    });
    const created = await harness.request("POST", "/runs", {
      body: { periodMonth: "2026-12", payDate: "2026-12-30" },
    });
    expect(created.status).toBe(201);
    const run = (await created.json()) as { id: string; status: string };
    expect(run.status).toBe("draft");

    const fetched = await harness.request("GET", `/runs/${run.id}`);
    expect(fetched.status).toBe(200);
    const fetchedBody = (await fetched.json()) as { id: string; status: string };
    expect(fetchedBody.id).toBe(run.id);
    expect(fetchedBody.status).toBe("draft");
  });

  it("keeps the distinct 'Payslip not found.' guard on /my-payslips/:runId/pdf (not folded in)", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
      pdfRenderer: {
        async render() {
          return new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-"
        },
      },
    });
    const res = await harness.request("GET", `/my-payslips/${newUuidV7()}/pdf`, {
      permissions: ["ext.payroll:read:own"],
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "NOT_FOUND", message: "Payslip not found." });
  });
});

describe("Thai tax-ID field schema (ThaiTaxId13FieldSchema) dedupe guard", () => {
  // The 3x inline taxId13 definitions were deduped onto one file-local constant.
  // These tests pin the shared validation contract so a future divergence in any
  // of the three schemas (message, trim, required/optional) fails the suite.
  const SHARED_MESSAGE = "Invalid 13-digit Thai Tax ID / National ID (Mod-11 checksum failed)";
  const INVALID_TAX_ID = "1100700000002"; // fails Mod-11 checksum

  it("PayrollCompensationSchema.taxId13 is required, trims, and reports the exact Mod-11 message", () => {
    const field = PayrollCompensationSchema.shape.taxId13;

    expect(field.safeParse(VALID_TAX_ID_ALICE).success).toBe(true);
    // .trim() runs before the checksum: padded input is normalized, not rejected
    expect(field.safeParse(`  ${VALID_TAX_ID_ALICE}  `).success).toBe(true);

    const missing = field.safeParse(undefined);
    expect(missing.success).toBe(false);

    const bad = field.safeParse(INVALID_TAX_ID);
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.message).toBe(SHARED_MESSAGE);
  });

  it("POST /compensation rejects an invalid taxId13 with 400 and the exact shared message", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const res = await harness.request("POST", "/compensation", {
      body: { userId: newUuidV7(), baseSalaryMonthly: "45000.00", taxId13: INVALID_TAX_ID },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; issues: Array<{ message: string }> };
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.issues[0]?.message).toBe(SHARED_MESSAGE);
  });

  it("PATCH /compensation/:id keeps taxId13 optional but validates it with the shared message when present", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const created = await harness.request("POST", "/compensation", {
      body: { userId: newUuidV7(), baseSalaryMonthly: "45000.00", taxId13: VALID_TAX_ID_ALICE },
    });
    expect(created.status).toBe(201);
    const comp = (await created.json()) as { id: string };

    // Omitting taxId13 stays valid (optional patch field).
    const okPatch = await harness.request("PATCH", `/compensation/${comp.id}`, {
      body: { baseSalaryMonthly: "50000.00" },
    });
    expect(okPatch.status).toBe(200);

    // An invalid taxId13 is rejected with the exact shared message.
    const badPatch = await harness.request("PATCH", `/compensation/${comp.id}`, {
      body: { taxId13: INVALID_TAX_ID },
    });
    expect(badPatch.status).toBe(400);
    const badBody = (await badPatch.json()) as { code: string; issues: Array<{ message: string }> };
    expect(badBody.code).toBe("VALIDATION_ERROR");
    expect(badBody.issues[0]?.message).toBe(SHARED_MESSAGE);

    // A valid replacement taxId13 (padded, exercising .trim()) is accepted.
    const goodPatch = await harness.request("PATCH", `/compensation/${comp.id}`, {
      body: { taxId13: ` ${VALID_TAX_ID_BOB} ` },
    });
    expect(goodPatch.status).toBe(200);
  });
});

describe("compensation field set single source (CompensationCoreFields) dedupe guard", () => {
  // The 9 field definitions shared by PayrollCompensationSchema (stored
  // record) and CreateCompensationInputSchema (create input) were deduped
  // onto one file-local const (Ponytail Rung 2). These tests pin the
  // produced record's field-level values, defaults, and key order so a
  // future drift in either schema fails the suite.
  const EXPECTED_KEY_ORDER = [
    "userId",
    "baseSalaryMonthly",
    "currency",
    "taxId13",
    "ssoEnrolled",
    "ssoSection",
    "pvdEmployeeRate",
    "pvdEmployerRate",
    "annualAllowances",
    "isActive",
  ] as const;

  const DEFAULT_ALLOWANCES = {
    spouse: "0.00",
    children: "0.00",
    parents: "0.00",
    lifeInsurance: "0.00",
    other: "0.00",
  };

  const minimalInput = {
    userId: newUuidV7(),
    baseSalaryMonthly: "45000.00",
    taxId13: VALID_TAX_ID_ALICE,
  };

  it("PayrollCompensationSchema applies every shared default and preserves field order", () => {
    const parsed = PayrollCompensationSchema.parse(minimalInput);

    // Field-level values of the canonical compensation record.
    expect(parsed.userId).toBe(minimalInput.userId);
    expect(parsed.baseSalaryMonthly).toBe("45000.00");
    expect(parsed.currency).toBe("THB");
    expect(parsed.taxId13).toBe(VALID_TAX_ID_ALICE);
    expect(parsed.ssoEnrolled).toBe(true);
    expect(parsed.ssoSection).toBe("33");
    expect(parsed.pvdEmployeeRate).toBe("0.00");
    expect(parsed.pvdEmployerRate).toBe("0.00");
    expect(parsed.annualAllowances).toEqual(DEFAULT_ALLOWANCES);
    expect(parsed.isActive).toBe(true);

    // Key order = core fields, then annualAllowances, then isActive.
    expect(Object.keys(parsed)).toEqual([...EXPECTED_KEY_ORDER]);
  });

  it("POST /compensation produces a stored record with the same field-level defaults", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const created = await harness.request("POST", "/compensation", {
      body: { ...minimalInput },
    });
    expect(created.status).toBe(201);
    const record = (await created.json()) as Record<string, unknown>;

    // The generated record carries the shared defaults end-to-end.
    expect(record.currency).toBe("THB");
    expect(record.ssoEnrolled).toBe(true);
    expect(record.ssoSection).toBe("33");
    expect(record.pvdEmployeeRate).toBe("0.00");
    expect(record.pvdEmployerRate).toBe("0.00");
    expect(record.isActive).toBe(true);
    expect(record.annualAllowances).toEqual(DEFAULT_ALLOWANCES);

    // GET re-parses the stored row through the same schema: the record
    // survives the storage round-trip with identical field-level values.
    const listed = await harness.request("GET", "/compensation");
    expect(listed.status).toBe(200);
    const { items } = (await listed.json()) as { items: Array<Record<string, unknown>> };
    const stored = items.find((item) => item.userId === minimalInput.userId);
    expect(stored).toBeDefined();
    expect(stored!.currency).toBe("THB");
    expect(stored!.ssoEnrolled).toBe(true);
    expect(stored!.ssoSection).toBe("33");
    expect(stored!.pvdEmployeeRate).toBe("0.00");
    expect(stored!.pvdEmployerRate).toBe("0.00");
    expect(stored!.isActive).toBe(true);
    expect(stored!.annualAllowances).toEqual(DEFAULT_ALLOWANCES);
  });
});

describe("VALIDATION_ERROR 400 single-source helper (validationResponse) dedupe guard", () => {
  // The 4 inline guards in payroll-module.ts were deduped onto the shared
  // validationResponse helper (Ponytail Rung 2). These tests pin the wire
  // shape — status 400, code VALIDATION_ERROR, byte-identical messages, and
  // issues passthrough — for every route that previously emitted them.
  const EXPECTED_GUARD_MESSAGES = {
    createCompensation: "Invalid compensation profile payload.",
    patchCompensation: "Invalid compensation update payload.",
    createRun: "Invalid payroll run payload.",
    calculateRun: "Invalid calculation adjustments payload.",
  } as const;

  // Parses the 400 body for assertions; no assertions live here (each test
  // pins the wire shape inline so the anti-slop gate sees behavioural
  // assertions in every test body).
  async function validationBody(res: Response) {
    return (await res.json()) as { code: string; message: string; issues: unknown[] };
  }

  it("POST /compensation with a missing required userId returns the shared 400 shape", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const res = await harness.request("POST", "/compensation", { body: {} });
    const body = await validationBody(res);

    expect(res.status).toBe(400);
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.message).toBe(EXPECTED_GUARD_MESSAGES.createCompensation);
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it("PATCH /compensation/:id with an invalid enum returns the shared 400 shape", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const created = await harness.request("POST", "/compensation", {
      body: {
        userId: newUuidV7(),
        baseSalaryMonthly: "45000.00",
        taxId13: VALID_TAX_ID_ALICE,
      },
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const res = await harness.request("PATCH", `/compensation/${id}`, {
      body: { ssoSection: "bogus" },
    });
    const body = await validationBody(res);

    expect(res.status).toBe(400);
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.message).toBe(EXPECTED_GUARD_MESSAGES.patchCompensation);
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it("POST /runs with a missing periodMonth returns the shared 400 shape", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const res = await harness.request("POST", "/runs", { body: {} });
    const body = await validationBody(res);

    expect(res.status).toBe(400);
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.message).toBe(EXPECTED_GUARD_MESSAGES.createRun);
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues.length).toBeGreaterThan(0);
  });

  it("POST /runs/:id/calculate with a non-UUID adjustment userId returns the shared 400 shape", async () => {
    const harness = createModuleTestHarness(payrollModule, {
      config: { countryCode: "TH" },
    });
    const created = await harness.request("POST", "/runs", {
      body: { periodMonth: "2026-12", payDate: "2026-12-30" },
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const res = await harness.request("POST", `/runs/${id}/calculate`, {
      body: { adjustments: [{ userId: "not-a-uuid" }] },
    });
    const body = await validationBody(res);

    expect(res.status).toBe(400);
    expect(body.code).toBe("VALIDATION_ERROR");
    expect(body.message).toBe(EXPECTED_GUARD_MESSAGES.calculateRun);
    expect(Array.isArray(body.issues)).toBe(true);
    expect(body.issues.length).toBeGreaterThan(0);
  });
});
