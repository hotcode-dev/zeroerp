import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspace } from "../src/lib/state/workspace.svelte.ts";
import AssistantPage from "../src/routes/assistant/+page.svelte";

const h = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock("#lib/api/client.ts", () => ({ apiFetch: h.apiFetch }));
vi.mock("#lib/platform/bridge.ts", () => ({ isNativePlatform: () => false }));

const GROUNDED = {
  answer: "Here is what your books show:\n\n| Total | 1234.56 |",
  toolCalls: ["get_dashboard_summary"],
  remaining: 499,
};

describe("Assistant chat page (/assistant)", () => {
  beforeEach(() => {
    workspace.reset();
    h.apiFetch.mockReset();
    h.apiFetch.mockResolvedValue(GROUNDED);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders the empty hint and the grounded answer after a send", async () => {
    render(AssistantPage);
    expect(screen.getByTestId("assistant-page")).toBeTruthy();
    expect(screen.getByTestId("assistant-messages").textContent).toContain(
      workspace.t.assistant.emptyHint,
    );

    await fireEvent.input(screen.getByTestId("assistant-input"), {
      target: { value: "What is my current AR/AP aging?" },
    });
    await fireEvent.click(screen.getByTestId("assistant-send"));

    await waitFor(() => expect(h.apiFetch).toHaveBeenCalledTimes(1));
    expect(h.apiFetch).toHaveBeenCalledWith(
      "/api/v1/assistant/chat",
      expect.objectContaining({ method: "POST" }),
    );
    const init = h.apiFetch.mock.calls[0]![1] as { body: string };
    expect(JSON.parse(init.body)).toEqual({ message: "What is my current AR/AP aging?" });

    expect(await screen.findByText(/1234\.56/)).toBeTruthy();
    // The user turn renders too.
    expect(screen.getByTestId("assistant-messages").textContent).toContain(
      "What is my current AR/AP aging?",
    );
  });

  it("sends prior turns as history capped at the 20-message schema limit (M3)", async () => {
    render(AssistantPage);
    // 11 exchanges = 22 prior turns by the 12th send; history must cap at 20.
    for (let i = 0; i < 12; i++) {
      await fireEvent.input(screen.getByTestId("assistant-input"), {
        target: { value: `question ${i}` },
      });
      await fireEvent.click(screen.getByTestId("assistant-send"));
      await waitFor(() => expect(h.apiFetch).toHaveBeenCalledTimes(i + 1));
      // The assistant bubble lands only after the response is fully processed
      // (sending=false), so this also guarantees the next send isn't dropped
      // by the in-flight guard.
      await waitFor(() => expect(screen.getAllByText(/1234\.56/).length).toBe(i + 1));
    }
    const lastInit = h.apiFetch.mock.calls.at(-1)![1] as { body: string };
    const history = JSON.parse(lastInit.body).history as unknown[];
    expect(history).toHaveLength(20);
  });

  it("surfaces the server's quota message via errMessage on failure", async () => {
    h.apiFetch.mockRejectedValue(new Error("Monthly assistant quota reached."));
    render(AssistantPage);
    await fireEvent.input(screen.getByTestId("assistant-input"), { target: { value: "hi" } });
    await fireEvent.click(screen.getByTestId("assistant-send"));
    expect(await screen.findByTestId("assistant-error")).toBeTruthy();
    expect(screen.getByTestId("assistant-messages").textContent).toContain(
      "Monthly assistant quota reached.",
    );
  });
});
