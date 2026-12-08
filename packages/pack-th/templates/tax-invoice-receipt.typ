#let data = json(sys.inputs.data_file)
#set page(paper: "a4", margin: 18mm)
#set text(font: "Sarabun", lang: "th", size: 10pt)

#grid(
  columns: (1fr, auto),
  [
    #text(size: 15pt, weight: "bold")[#data.issuerName] \
    #if "issuerNameLocal" in data and data.issuerNameLocal != none [ #data.issuerNameLocal \ ]
    เลขประจำตัวผู้เสียภาษี: #data.at("issuerTaxId", default: "-") (#data.at("issuerBranchLabel", default: "สำนักงานใหญ่"))
  ],
  align(right)[
    #text(size: 14pt, weight: "bold")[ใบกำกับภาษี / ใบเสร็จรับเงิน] \
    #text(size: 11pt, weight: "bold")[TAX INVOICE / RECEIPT] \
    เลขที่: #data.docNumber \
    วันที่: #data.at("issueDateBe", default: data.issueDate)
  ]
)

#v(1em)
*ลูกค้า (Customer):* #data.counterpartyName \
*เลขประจำตัวผู้เสียภาษี:* #data.at("counterpartyTaxId", default: "-") (#data.at("counterpartyBranchLabel", default: "สำนักงานใหญ่"))

#v(1em)
#table(
  columns: (auto, 1fr, auto),
  [*ลำดับ*], [*รายการ (Description)*], [*จำนวนเงิน (THB)*],
  ..data.lines.enumerate().map(((i, l)) => (
    str(i + 1),
    l.description,
    l.lineAmountTx,
  )).flatten()
)

#v(1em)
#align(right)[
  มูลค่าสินค้า/บริการ: #data.subtotalTx \
  ภาษีมูลค่าเพิ่ม 7%: #data.taxTotalTx \
  *ยอดรวมสุทธิ: #data.grandTotalTx* \
  (#data.at("amountInWords", default: ""))
]
