#let data = json(sys.inputs.data_file)
#set page(paper: "a4", margin: 16mm)
#set text(font: "Sarabun", lang: "th", size: 10pt)

#align(center)[
  #text(size: 14pt, weight: "bold")[หนังสือรับรองการหักภาษี ณ ที่จ่าย (มาตรา 50 ทวิ)] \
  #text(size: 11pt)[Withholding Tax Certificate (Section 50 Tawi)]
]

#v(0.8em)
#grid(
  columns: (1fr, auto),
  [แบบยื่นภาษี: *#data.at("pndFormLabel", default: "ภ.ง.ด. 53")*],
  [เลขที่หนังสือรับรอง: *#data.docNumber* · เล่มที่ #data.at("bookNo", default: "001")]
)

#v(0.8em)
#box(stroke: 0.5pt, inset: 8pt, width: 100%)[
  *ผู้มีหน้าที่หักภาษี ณ ที่จ่าย (Payer):* #data.issuerName \
  เลขประจำตัวผู้เสียภาษี: #data.at("issuerTaxId", default: "-") (#data.at("issuerBranchLabel", default: "สำนักงานใหญ่"))
]

#v(0.6em)
#box(stroke: 0.5pt, inset: 8pt, width: 100%)[
  *ผู้ถูกหักภาษี ณ ที่จ่าย (Payee):* #data.counterpartyName \
  เลขประจำตัวผู้เสียภาษี: #data.at("counterpartyTaxId", default: "-") (#data.at("counterpartyBranchLabel", default: "สำนักงานใหญ่"))
]

#v(0.8em)
#table(
  columns: (1fr, auto, auto, auto),
  [*ประเภทเงินได้พึงประเมิน*], [*วัน เดือน ปี ที่จ่าย*], [*จำนวนเงินที่จ่าย (บาท)*], [*ภาษีที่หักและนำส่งไว้ (บาท)*],
  data.at("incomeTypeLabel", default: "ค่าบริการ / วิชาชีพ"),
  data.at("paymentDateBe", default: data.issueDate),
  data.paidBaseThb,
  data.whtAmountThb,
)

#v(0.8em)
*รวมเงินภาษีที่หักนำส่ง (ตัวอักษร):* #data.amountInWordsTh \
*ผู้จ่ายเงิน:* #data.at("taxBorneByLabel", default: "หัก ณ ที่จ่าย")

#v(2em)
#align(right)[
  ลงชื่อ .................................................. ผู้จ่ายเงิน \
  วันที่ออกหนังสือรับรอง: #data.at("issueDateBe", default: data.issueDate)
]
