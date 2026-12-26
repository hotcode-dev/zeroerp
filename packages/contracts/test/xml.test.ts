import { describe, expect, test } from "bun:test";
import * as rootContracts from "../src/index.ts";
import { escapeXml } from "../src/server.ts";

describe("@zeroerp/contracts/server escapeXml (shared e-invoice XML escaper)", () => {
  test("escapes all five XML predefined entities", () => {
    expect(escapeXml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&apos;");
  });

  test("escapes each entity independently inside mixed text", () => {
    expect(escapeXml("Acme <Thailand> \"Co.\" & 'Sons'")).toBe(
      "Acme &lt;Thailand&gt; &quot;Co.&quot; &amp; &apos;Sons&apos;",
    );
  });

  test("escapes ampersand first so generated entities are never double-escaped", () => {
    // The `&` produced by escaping `<` must not itself be escaped again.
    expect(escapeXml("<")).toBe("&lt;");
    // A literal `&lt;` in the input must become `&amp;lt;`, not stay `&lt;`.
    expect(escapeXml("&lt;")).toBe("&amp;lt;");
    expect(escapeXml("a & b < c")).toBe("a &amp; b &lt; c");
  });

  test("passes through text without special characters unchanged", () => {
    expect(escapeXml("INV-2026-0042")).toBe("INV-2026-0042");
    expect(escapeXml("ใบกำกับภาษี / Tax Invoice")).toBe("ใบกำกับภาษี / Tax Invoice");
    expect(escapeXml("10,700.00 THB (VAT 7%)")).toBe("10,700.00 THB (VAT 7%)");
  });

  test("handles empty and whitespace-only strings", () => {
    expect(escapeXml("")).toBe("");
    expect(escapeXml("   ")).toBe("   ");
  });

  test("is exported from the server entrypoint but not the browser-safe root", () => {
    // Server-only helper: must not leak into the browser bundle root export.
    expect("escapeXml" in rootContracts).toBe(false);
  });
});
