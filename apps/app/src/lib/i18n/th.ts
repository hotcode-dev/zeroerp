import type { I18nDict } from "./en.ts";

export const th: {
  [K in keyof I18nDict]: I18nDict[K] extends string ? string : Record<string, string>;
} = {
  appName: "ZeroERP",
  nav: {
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
  },
  inbox: {
    title: "รายการรออนุมัติ",
    routineTitle: "รายการปกติ (อนุมัติพร้อมกันได้)",
    needsAttentionTitle: "ต้องตรวจสอบเป็นพิเศษ",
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
    printInvoice: "พิมพ์ใบแจ้งหนี้ (PDF)",
    editCorrect: "แก้ไขโดยกลับรายการ",
    voidDoc: "ยกเลิกเอกสาร",
  },
  settings: {
    title: "ตั้งค่าพื้นที่ทำงาน",
    modulesTitle: "จัดการโมดูล",
    builtinLocked: "โมดูลหลัก (ล็อก)",
    enableWithDeps: "เปิดใช้งานพร้อมโมดูลที่จำเป็น",
    cascadeDisable: "ปิดใช้งานพร้อมโมดูลที่พึ่งพา",
    language: "ภาษา",
    pairingTitle: "เชื่อมต่อแชท (Telegram / LINE)",
    generatePairingToken: "สร้างรหัสเชื่อมต่อ (อายุ 5 นาที)",
  },
};
