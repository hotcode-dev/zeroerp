import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import type { E2ESessionMetadata } from "./seed-e2e.ts";

export function loadE2ESession(): E2ESessionMetadata {
  const path = resolve(process.cwd(), "test-results/e2e-session.json");
  return JSON.parse(readFileSync(path, "utf8")) as E2ESessionMetadata;
}

export function attachErrorCollectors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      // Ignore expected 401/403 network logs during negative auth tests
      if (!text.includes("status of 401") && !text.includes("status of 403")) {
        consoleErrors.push(text);
      }
    }
  });

  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });

  return { consoleErrors, pageErrors };
}
