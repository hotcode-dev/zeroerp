import type { I18nDict } from "./en.ts";

export const th: {
  [K in keyof I18nDict]: I18nDict[K] extends string ? string : Record<string, string>;
} = {
  appName: "ZeroERP",
  tagline: "ระบบบัญชีคู่ที่บังคับความถูกต้องระดับ PostgreSQL",
  nav: {
    workspace: "พื้นที่ทำงาน",
    compliance: "บัญชีและภาษี",
    system: "ระบบ",
    inbox: "กล่องอนุมัติ",
    documents: "เอกสารการค้า",
    ledger: "สมุดบัญชีแยกประเภท",
    reports: "รายงานและภาษี",
    settings: "ตั้งค่า",
    logout: "ออกจากระบบ",
  },
  views: {
    founder: "มุมมองผู้ก่อตั้ง",
    cpa: "มุมมองนักบัญชี (CPA)",
    founderShort: "ผู้ก่อตั้ง",
    cpaShort: "CPA",
  },
  inbox: {
    title: "รายการรออนุมัติ",
    subtitle: "ตรวจสอบรายการร่างที่จัดเตรียมไว้ก่อนบันทึกลงสมุดบัญชีคู่แบบแก้ไขไม่ได้",
    routineTitle: "รายการปกติ",
    routineSubtitle: "รายการที่ไม่มีคำเตือน สามารถเลือกอนุมัติพร้อมกันได้",
    needsAttentionTitle: "ต้องตรวจสอบเป็นพิเศษ",
    needsAttentionSubtitle: "รายการที่มีคำเตือนด้านนโยบายหรือความผิดปกติ ต้องตรวจสอบทีละรายการ",
    needsAttentionNotice: "รายการที่มีคำเตือนจะถูกกันออกจากการอนุมัติพร้อมกันและต้องตรวจสอบทีละรายการ",
    approve: "อนุมัติและลงบัญชี",
    bulkApprove: "อนุมัติรายการที่เลือก",
    reject: "ปฏิเสธ",
    review: "ตรวจสอบ",
    empty: "ไม่มีรายการรออนุมัติ",
    conflictTitle: "รายการถูกแก้ไขระหว่างการตรวจสอบ",
    conflictHint: "กรุณาตรวจสอบฟิลด์ที่เปลี่ยนแปลงก่อนอนุมัติเวอร์ชันล่าสุด",
  },
  documents: {
    title: "เอกสารการค้าและใบกำกับภาษี",
    subtitle: "ใบแจ้งหนี้ เอกสารฝั่งซื้อ พิมพ์ PDF และการแก้ไขโดยกลับรายการบัญชี",
    printInvoice: "พิมพ์ใบแจ้งหนี้ (PDF)",
    editCorrect: "แก้ไขโดยกลับรายการ",
    voidDoc: "ยกเลิกเอกสาร",
  },
  ledger: {
    title: "ผังบัญชีและงวดบัญชี",
    subtitle: "ผังบัญชีและสถานะการล็อกงวดบัญชีระดับ PostgreSQL",
  },
  reports: {
    title: "รายงานทางการเงินและภาษี",
    subtitle: "งบทดลอง งบกำไรขาดทุน งบดุล และไฟล์ยื่นภาษีไทย (ภ.พ. 30 / ภ.ง.ด. 3, 53 / ภ.พ. 36)",
  },
  settings: {
    title: "ตั้งค่าพื้นที่ทำงาน",
    subtitle: "จัดการโมดูล เชื่อมต่อแชท Telegram/LINE และการจดทะเบียน VAT 7%",
    modulesTitle: "จัดการโมดูล",
    builtinLocked: "โมดูลหลัก (ล็อก)",
    enableWithDeps: "เปิดใช้งานพร้อมโมดูลที่จำเป็น",
    cascadeDisable: "ปิดใช้งานพร้อมโมดูลที่พึ่งพา",
    language: "ภาษา",
    pairingTitle: "เชื่อมต่อแชท (Telegram / LINE)",
    generatePairingToken: "สร้างรหัสเชื่อมต่อ (อายุ 5 นาที)",
  },
};
