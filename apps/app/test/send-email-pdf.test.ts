import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { sendProcurementEmailPdf } from "../src/lib/send-email-pdf.ts";

const { apiFetchMock, toastSuccessMock, toastErrorMock, toastInfoMock } = vi.hoisted(() => ({
  apiFetchMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastInfoMock: vi.fn(),
}));

vi.mock("#lib/api/client.ts", () => ({
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

vi.mock("svelte-sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccessMock(...args),
    error: (...args: unknown[]) => toastErrorMock(...args),
    info: (...args: unknown[]) => toastInfoMock(...args),
  },
}));

const PO_ENDPOINT = "/api/v1/procurement/purchase-orders/po-1/email";
const RFQ_ENDPOINT = "/api/v1/procurement/rfqs/rfq-1/email";
const SKIPPED_PO =
  "Email provider is set to 'none'. Configure ZEROERP_EMAIL_PROVIDER (smtp/resend) to send outbound emails, or download the PDF directly.";
const SKIPPED_RFQ =
  "Email provider is 'none'. Configure SMTP/Resend or download the RFQ PDF directly.";

type EmailPdfOpts = Parameters<typeof sendProcurementEmailPdf>[0];
type MockedOpts = Omit<EmailPdfOpts, "setSending" | "closeDialog" | "onSent"> & {
  setSending: Mock;
  closeDialog: Mock;
  onSent: Mock;
};

function poOpts(overrides: Partial<MockedOpts> = {}): MockedOpts {
  return {
    endpoint: PO_ENDPOINT,
    numberField: "poNumber" as const,
    to: "vendor@example.com",
    message: "Please confirm.",
    messages: { skipped: SKIPPED_PO, failed: "Failed to send email." },
    setSending: vi.fn(),
    closeDialog: vi.fn(),
    onSent: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("sendProcurementEmailPdf (shared procurement email-PDF submit flow)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sent (PO): POSTs endpoint + trimmed body, success toast with poNumber, closes dialog, reloads", async () => {
    apiFetchMock.mockResolvedValue({
      poNumber: "PO-2026-001",
      delivery: { status: "sent" },
    });
    const opts = poOpts();

    await sendProcurementEmailPdf(opts);

    expect(apiFetchMock).toHaveBeenCalledWith(PO_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({ to: "vendor@example.com", message: "Please confirm." }),
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Emailed PO-2026-001 PDF to vendor@example.com.");
    expect(opts.closeDialog).toHaveBeenCalledTimes(1);
    expect(opts.onSent).toHaveBeenCalledTimes(1);
    expect(opts.setSending.mock.calls).toEqual([[true], [false]]);
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
  });

  it("sent (RFQ): uses the rfqs endpoint and reads rfqNumber from the response", async () => {
    apiFetchMock.mockResolvedValue({
      rfqNumber: "RFQ-2026-009",
      delivery: { status: "sent" },
    });
    const opts = poOpts({
      endpoint: RFQ_ENDPOINT,
      numberField: "rfqNumber",
      messages: { skipped: SKIPPED_RFQ, failed: "Failed to send RFQ email." },
    });

    await sendProcurementEmailPdf(opts);

    expect(apiFetchMock).toHaveBeenCalledWith(RFQ_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({ to: "vendor@example.com", message: "Please confirm." }),
    });
    expect(toastSuccessMock).toHaveBeenCalledWith(
      "Emailed RFQ-2026-009 PDF to vendor@example.com.",
    );
    expect(opts.onSent).toHaveBeenCalledTimes(1);
  });

  it("omits the message key entirely when the message is blank or whitespace-only", async () => {
    apiFetchMock.mockResolvedValue({ poNumber: "PO-1", delivery: { status: "sent" } });

    await sendProcurementEmailPdf(poOpts({ message: "   " }));

    expect(apiFetchMock).toHaveBeenCalledWith(PO_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({ to: "vendor@example.com" }),
    });
  });

  it("trims the recipient for both the request body and the success toast", async () => {
    apiFetchMock.mockResolvedValue({ poNumber: "PO-1", delivery: { status: "sent" } });

    await sendProcurementEmailPdf(poOpts({ to: "  vendor@example.com  " }));

    expect(apiFetchMock).toHaveBeenCalledWith(PO_ENDPOINT, {
      method: "POST",
      body: JSON.stringify({ to: "vendor@example.com", message: "Please confirm." }),
    });
    expect(toastSuccessMock).toHaveBeenCalledWith("Emailed PO-1 PDF to vendor@example.com.");
  });

  it("skipped: info toast with the page's provider-misconfig copy, closes dialog, no reload", async () => {
    apiFetchMock.mockResolvedValue({ poNumber: "PO-1", delivery: { status: "skipped" } });
    const opts = poOpts();

    await sendProcurementEmailPdf(opts);

    expect(toastInfoMock).toHaveBeenCalledWith(SKIPPED_PO);
    expect(opts.closeDialog).toHaveBeenCalledTimes(1);
    expect(opts.onSent).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(opts.setSending.mock.calls).toEqual([[true], [false]]);
  });

  it("skipped (RFQ): uses the short RFQ copy passed in by the page", async () => {
    apiFetchMock.mockResolvedValue({ rfqNumber: "RFQ-1", delivery: { status: "skipped" } });
    const opts = poOpts({
      endpoint: RFQ_ENDPOINT,
      numberField: "rfqNumber",
      messages: { skipped: SKIPPED_RFQ, failed: "Failed to send RFQ email." },
    });

    await sendProcurementEmailPdf(opts);

    expect(toastInfoMock).toHaveBeenCalledWith(SKIPPED_RFQ);
    expect(opts.closeDialog).toHaveBeenCalledTimes(1);
  });

  it("failed: error toast with the provider error, dialog stays open, no reload", async () => {
    apiFetchMock.mockResolvedValue({
      poNumber: "PO-1",
      delivery: { status: "failed", error: "smtp handshake timed out" },
    });
    const opts = poOpts();

    await sendProcurementEmailPdf(opts);

    expect(toastErrorMock).toHaveBeenCalledWith("Email failed: smtp handshake timed out");
    expect(opts.closeDialog).not.toHaveBeenCalled();
    expect(opts.onSent).not.toHaveBeenCalled();
    expect(opts.setSending.mock.calls).toEqual([[true], [false]]);
  });

  it("failed without an error string falls back to 'provider error' copy", async () => {
    apiFetchMock.mockResolvedValue({ poNumber: "PO-1", delivery: { status: "failed" } });

    await sendProcurementEmailPdf(poOpts());

    expect(toastErrorMock).toHaveBeenCalledWith("Email failed: provider error");
  });

  it("request rejection: toasts the Error message, no dialog close or reload, flag cleared", async () => {
    apiFetchMock.mockRejectedValue(new Error("network down"));
    const opts = poOpts();

    await sendProcurementEmailPdf(opts);

    expect(toastErrorMock).toHaveBeenCalledWith("network down");
    expect(opts.closeDialog).not.toHaveBeenCalled();
    expect(opts.onSent).not.toHaveBeenCalled();
    expect(opts.setSending.mock.calls).toEqual([[true], [false]]);
  });

  it("non-Error rejection falls back to the page's failed copy", async () => {
    apiFetchMock.mockRejectedValue("boom");
    const opts = poOpts();

    await sendProcurementEmailPdf(opts);

    expect(toastErrorMock).toHaveBeenCalledWith("Failed to send email.");
    expect(opts.setSending.mock.calls).toEqual([[true], [false]]);
  });

  it("blank recipient: no request, no toasts, flag untouched", async () => {
    const opts = poOpts({ to: "   " });

    await sendProcurementEmailPdf(opts);

    expect(apiFetchMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).not.toHaveBeenCalled();
    expect(toastErrorMock).not.toHaveBeenCalled();
    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(opts.setSending).not.toHaveBeenCalled();
    expect(opts.closeDialog).not.toHaveBeenCalled();
    expect(opts.onSent).not.toHaveBeenCalled();
  });

  it("sets the sending flag synchronously before the request and clears it after settle", async () => {
    let settleRequest: (value: unknown) => void = () => {};
    apiFetchMock.mockReturnValue(
      new Promise((resolve) => {
        settleRequest = resolve;
      }),
    );
    const opts = poOpts();

    const pending = sendProcurementEmailPdf(opts);

    expect(opts.setSending.mock.calls).toEqual([[true]]); // set before any await — dialog disables immediately
    settleRequest({ poNumber: "PO-1", delivery: { status: "sent" } });
    await pending;
    expect(opts.setSending.mock.calls).toEqual([[true], [false]]);
  });
});
