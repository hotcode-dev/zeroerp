#let data = json(sys.inputs.data_file)
#set page(paper: "a4", margin: 18mm)
#set text(font: "Sarabun", lang: "th", size: 10pt)

#align(center)[
  #text(size: 15pt, weight: "bold")[ใบลดหนี้ / CREDIT NOTE (§86/10)] \
  เลขที่: #data.docNumber · วันที่: #data.at("issueDateBe", default: data.issueDate)
]

#v(1em)
*ผู้ออกเอกสาร:* #data.issuerName (Tax ID: #data.at("issuerTaxId", default: "-")) \
*ลูกค้า:* #data.counterpartyName (Tax ID: #data.at("counterpartyTaxId", default: "-")) \
*อ้างอิงใบกำกับภาษีเดิม:* #data.at("originalTaxInvoiceNo", default: "-") \
*เหตุผลในการลดหนี้:* #data.at("reasonCode", default: "-")

#v(1em)
#align(right)[
  มูลค่าตามใบลดหนี้: #data.subtotalTx \
  ภาษีมูลค่าเพิ่ม 7%: #data.taxTotalTx \
  *รวมสุทธิ: #data.grandTotalTx* \
  (#data.at("amountInWords", default: ""))
]
