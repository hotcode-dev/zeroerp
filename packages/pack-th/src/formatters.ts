import type { DecimalString, FiscalDate } from "@zeroerp/contracts";
import Decimal from "decimal.js";

const THAI_MONTHS = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม",
] as const;

const THAI_DIGITS = ["ศูนย์", "หนึ่ง", "สอง", "สาม", "สี่", "ห้า", "หก", "เจ็ด", "แปด", "เก้า"] as const;
const THAI_UNITS = ["", "สิบ", "ร้อย", "พัน", "หมื่น", "แสน"] as const;

function readThaiInteger(numStr: string): string {
  const cleaned = numStr.replace(/^0+/, "") || "0";
  if (cleaned === "0") return "";

  let out = "";
  const len = cleaned.length;
  for (let i = 0; i < len; i++) {
    const d = Number.parseInt(cleaned[i]!, 10);
    const posFromRight = len - 1 - i;
    const unitIdx = posFromRight % 6;

    if (d !== 0) {
      if (unitIdx === 0 && d === 1 && len > 1 && posFromRight % 6 === 0 && i > 0) {
        // Check if any non-zero digit exists in the current 6-digit group before this ones digit
        const groupStart = Math.max(0, i - 5);
        const hasHigherInGroup = cleaned.slice(groupStart, i).replace(/0/g, "").length > 0;
        out += hasHigherInGroup ? "เอ็ด" : "หนึ่ง";
      } else if (unitIdx === 1 && d === 2) {
        out += "ยี่";
      } else if (unitIdx === 1 && d === 1) {
        // Omit หนึ่ง before สิบ
      } else {
        out += THAI_DIGITS[d];
      }
      out += THAI_UNITS[unitIdx];
    }

    if (posFromRight > 0 && unitIdx === 0) {
      out += "ล้าน";
    }
  }
  return out;
}

/**
 * Pure arbitrary-precision Thai Baht spelled-out formatter (Royal Society / Thai RD `50 ทวิ`).
 */
export function formatBahtText(amount: DecimalString): string {
  const dec = new Decimal(amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const isNeg = dec.isNegative();
  const [intPart = "0", fracPart = "00"] = dec.abs().toFixed(2).split(".");

  if (intPart === "0" && fracPart === "00") return "ศูนย์บาทถ้วน";

  let text = isNeg ? "ลบ" : "";
  if (intPart !== "0") {
    text += `${readThaiInteger(intPart)}บาท`;
  }
  if (fracPart === "00") {
    text += "ถ้วน";
  } else {
    text += `${readThaiInteger(fracPart)}สตางค์`;
  }
  return text;
}

export function formatThaiLegalDate(date: FiscalDate, locale: string): string {
  const [yStr, mStr, dStr] = date.split("-");
  const year = Number.parseInt(yStr ?? "2026", 10);
  const monthIdx = Number.parseInt(mStr ?? "1", 10) - 1;
  const day = Number.parseInt(dStr ?? "1", 10);

  if (locale.startsWith("th")) {
    const beYear = year + 543;
    const monthName = THAI_MONTHS[monthIdx] ?? "";
    return `${day} ${monthName} ${beYear}`;
  }
  return date;
}

export function formatThaiAmountInWords(
  amount: DecimalString,
  currency: string,
  locale: string,
): string {
  const dec = new Decimal(amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (currency === "THB" && locale.startsWith("th")) {
    return formatBahtText(dec.toFixed(2));
  }
  return `${currency} ${dec.toFixed(2)}`;
}

export function formatThaiBranchCode(code: string, locale: string): string {
  const padded = code.padStart(5, "0");
  if (padded === "00000") {
    return locale.startsWith("th") ? "สำนักงานใหญ่" : "Head Office";
  }
  return locale.startsWith("th") ? `สาขาที่ ${padded}` : `Branch ${padded}`;
}
