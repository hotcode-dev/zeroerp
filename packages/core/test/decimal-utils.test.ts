import { describe, expect, test } from "bun:test";
import Decimal from "decimal.js";
import { computeFunctionalBase, toDec2, toDec6 } from "../src/decimal-utils.ts";

describe("decimal-utils", () => {
  describe("toDec6", () => {
    test("rounds to 6 decimal places with ROUND_HALF_UP", () => {
      expect(toDec6("1.2345678")).toBe("1.234568");
      expect(toDec6("1.2345671")).toBe("1.234567");
      expect(toDec6("1.2345675")).toBe("1.234568");
    });

    test("handles integer strings", () => {
      expect(toDec6("100")).toBe("100.000000");
      expect(toDec6("0")).toBe("0.000000");
    });

    test("handles number inputs", () => {
      expect(toDec6(1.5)).toBe("1.500000");
      expect(toDec6(0)).toBe("0.000000");
    });

    test("handles Decimal inputs", () => {
      expect(toDec6(new Decimal("1.23456789"))).toBe("1.234568");
      expect(toDec6(new Decimal(42))).toBe("42.000000");
    });

    test("handles negative values", () => {
      expect(toDec6("-1.2345678")).toBe("-1.234568");
      // -0.0000001 rounds to 0 (not -0) since the 7th digit < 5
      expect(toDec6("-0.0000001")).toBe("0.000000");
    });

    test("handles very small values", () => {
      expect(toDec6("0.0000001")).toBe("0.000000");
      expect(toDec6("0.0000005")).toBe("0.000001");
    });

    test("handles very large values", () => {
      // 999999.9999999 rounds up to 1000000.000000 (carry cascade)
      expect(toDec6("999999.9999999")).toBe("1000000.000000");
      expect(toDec6("123456789.123456789")).toBe("123456789.123457");
    });
  });

  describe("toDec2", () => {
    test("rounds to 2 decimal places with ROUND_HALF_UP", () => {
      expect(toDec2("1.235")).toBe("1.24");
      expect(toDec2("1.234")).toBe("1.23");
      expect(toDec2("1.2351")).toBe("1.24");
    });

    test("handles integer strings", () => {
      expect(toDec2("100")).toBe("100.00");
      expect(toDec2("0")).toBe("0.00");
    });

    test("handles number inputs", () => {
      expect(toDec2(1.5)).toBe("1.50");
      expect(toDec2(0)).toBe("0.00");
    });

    test("handles Decimal inputs", () => {
      expect(toDec2(new Decimal("1.235"))).toBe("1.24");
      expect(toDec2(new Decimal(42))).toBe("42.00");
    });

    test("handles negative values", () => {
      expect(toDec2("-1.235")).toBe("-1.24");
      // -0.001 rounds to 0 (not -0) since the 3rd digit < 5
      expect(toDec2("-0.001")).toBe("0.00");
    });

    test("handles values with more than 2 decimal places", () => {
      expect(toDec2("1.23456789")).toBe("1.23");
      expect(toDec2("99.999")).toBe("100.00");
    });
  });

  describe("consistency between toDec2 and toDec6", () => {
    test("toDec2 result is a valid input for toDec6", () => {
      const dec2 = toDec2("1.235");
      const dec6 = toDec6(dec2);
      expect(dec6).toBe("1.240000");
    });

    test("toDec6 result is a valid input for toDec2", () => {
      const dec6 = toDec6("1.2345678");
      const dec2 = toDec2(dec6);
      expect(dec2).toBe("1.23");
    });
  });

  describe("computeFunctionalBase", () => {
    test("multiplies the tx-currency total by the fx rate at the given scale", () => {
      expect(computeFunctionalBase("100.00", "35.5", 2)).toBe("3550.00");
      expect(computeFunctionalBase("1.00", "1", 2)).toBe("1.00");
      expect(computeFunctionalBase("0", "33.5", 2)).toBe("0.00");
    });

    test("rounds ties HALF_UP to the functional scale (HALF_EVEN would give 33.34)", () => {
      // 1.00 × 33.345 = 33.345 -> 33.35 (HALF_UP); ROUND_HALF_EVEN -> 33.34.
      expect(computeFunctionalBase("1.00", "33.345", 2)).toBe("33.35");
      // 2.00 × 33.345 = 66.690 exact -> no rounding needed.
      expect(computeFunctionalBase("2.00", "33.345", 2)).toBe("66.69");
      // Below the tie threshold rounds down.
      expect(computeFunctionalBase("1.00", "33.334", 2)).toBe("33.33");
    });

    test("honors a 6-place functional scale (NUMERIC(20,6) columns)", () => {
      // 1.5 × 33.3333 = 49.99995 -> 6 places -> 49.999950
      expect(computeFunctionalBase("1.5", "33.3333", 6)).toBe("49.999950");
      expect(computeFunctionalBase("1", "1", 6)).toBe("1.000000");
    });

    test("accepts numeric fx rates", () => {
      expect(computeFunctionalBase("100", 35.5, 2)).toBe("3550.00");
    });

    test("rounds negative totals away from zero on ties (same chain as the inlined sites)", () => {
      expect(computeFunctionalBase("-1.00", "33.345", 2)).toBe("-33.35");
    });
  });
});
