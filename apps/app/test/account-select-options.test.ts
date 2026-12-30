import { cleanup, fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, expect, it } from "vitest";

import AccountSelectOptionsHost from "./stubs/account-select-options-host.svelte";

const ACCOUNTS = [
  { id: "a1", code: "1000", name_en: "Cash on Hand", account_type: "asset", is_active: true },
  {
    id: "a2",
    code: "2000",
    name_en: "Accounts Payable",
    account_type: "liability",
    is_active: true,
  },
];

async function openOptions() {
  const trigger = document.getElementById("acct-options-trigger");
  expect(trigger).toBeTruthy();
  // bits-ui selects open on pointerdown+pointerup, not click.
  await fireEvent.pointerDown(trigger!);
  await fireEvent.pointerUp(trigger!);
}

function renderedItems() {
  return Array.from(document.querySelectorAll('[data-slot="select-item"]'));
}

function contentElement() {
  return document.querySelector('[data-slot="select-content"]');
}

describe("AccountSelectOptions (shared account-picker options block)", () => {
  afterEach(cleanup);

  it("renders one option per account with the code + truncated name spans", async () => {
    render(AccountSelectOptionsHost, { props: { accounts: ACCOUNTS } });
    await openOptions();

    const items = renderedItems();
    expect(items.length).toBe(2);

    const first = items[0]!;
    expect(first.querySelector(".font-numeric")?.textContent).toBe("1000");
    expect(first.querySelector(".truncate")?.textContent).toBe("Cash on Hand");

    const second = items[1]!;
    expect(second.querySelector(".font-numeric")?.textContent).toBe("2000");
    expect(second.querySelector(".truncate")?.textContent).toBe("Accounts Payable");
  });

  it("defaults the options content max-height to max-h-64", async () => {
    render(AccountSelectOptionsHost, { props: { accounts: ACCOUNTS } });
    await openOptions();
    expect(contentElement()?.classList.contains("max-h-64")).toBe(true);
  });

  it("applies the contentClass override (drafts site uses max-h-60)", async () => {
    render(AccountSelectOptionsHost, {
      props: { accounts: ACCOUNTS, contentClass: "max-h-60" },
    });
    await openOptions();
    const content = contentElement();
    expect(content?.classList.contains("max-h-60")).toBe(true);
    expect(content?.classList.contains("max-h-64")).toBe(false);
  });

  it("renders no options when the account list is empty", async () => {
    render(AccountSelectOptionsHost, { props: { accounts: [] } });
    await openOptions();
    expect(renderedItems().length).toBe(0);
  });
});
