#let data = json(sys.inputs.data_file)
#set page(paper: "a4", margin: 16mm)
#set text(font: "Sarabun", size: 9.5pt)

#grid(
  columns: (1fr, auto),
  [
    #text(size: 15pt, weight: "bold")[#data.issuerName] \
    #if "issuerNameLocal" in data and data.issuerNameLocal != none [ #data.issuerNameLocal \ ]
    Tax ID: #data.at("issuerTaxId", default: "-") (Branch: #data.at("issuerBranch", default: "00000"))
  ],
  align(right)[
    #text(size: 15pt, weight: "bold")[#data.title] \
    *Quotation No.:* #data.quotationNumber \
    *Issue Date:* #data.issueDate \
    #if "validUntil" in data and data.validUntil != none [
      *Valid Until:* #data.validUntil \
    ]
    #if "reference" in data and data.reference != none [
      *Reference:* #data.reference \
    ]
    *Status:* #upper(data.status)
  ]
)

#v(0.8em)
#line(length: 100%, stroke: 0.6pt + luma(180))
#v(0.8em)

#grid(
  columns: (1fr, 1fr),
  gutter: 12pt,
  [
    *Customer / ลูกค้า:* \
    #text(weight: "bold")[#data.customerName] \
    #if "customerNameLocal" in data and data.customerNameLocal != none [ #data.customerNameLocal \ ]
    Tax ID: #data.at("customerTaxId", default: "-") \
    #if "customerAddress" in data and data.customerAddress != none [ #data.customerAddress \ ]
  ],
  [
    #if "paymentTerms" in data and data.paymentTerms != none [
      *Payment Terms / เงื่อนไขการชำระเงิน:* \
      #data.paymentTerms
      #v(0.4em)
    ]
    #if "notes" in data and data.notes != none [
      *Notes / หมายเหตุ:* \
      #data.notes
    ]
  ]
)

#v(1em)

#table(
  columns: (auto, auto, 1fr, auto, auto, auto, auto),
  align: (left, left, left, right, right, right, right),
  inset: 6pt,
  stroke: 0.5pt + luma(200),
  [*\#*], [*SKU*], [*Description / รายการ*], [*Qty*], [*Unit Price*], [*Discount*], [*Amount (#data.currency)*],
  ..data.lines.enumerate().map(((i, l)) => (
    str(i + 1),
    l.at("itemSku", default: "-"),
    l.description,
    l.quantity,
    l.unitPriceTx,
    l.discountTx,
    l.lineAmountTx,
  )).flatten()
)

#v(0.8em)
#align(right)[
  #table(
    columns: (auto, 100pt),
    align: (right, right),
    stroke: none,
    inset: 4pt,
    [Subtotal:], [#data.currency #data.subtotalTx],
    ..if data.hasDiscount { ([Discount:], [- #data.currency #data.discountTotalTx]) } else { () },
    [Estimated Tax (#data.taxRateLabel):], [#data.currency #data.estimatedTaxTx],
    [*Grand Total:*], [*#data.currency #data.grandTotalTx*],
  )
]

#if "termsAndConditions" in data and data.termsAndConditions != none [
  #v(1em)
  *Terms & Conditions / ข้อกำหนดและเงื่อนไข:* \
  #text(size: 8.5pt, fill: luma(60))[#data.termsAndConditions]
]

#v(2em)
#grid(
  columns: (1fr, 1fr),
  gutter: 24pt,
  [
    #line(length: 100%, stroke: 0.5pt + luma(140))
    Prepared By / ผู้เสนอราคา
  ],
  [
    #line(length: 100%, stroke: 0.5pt + luma(140))
    Customer Acceptance / ผู้อนุมัติสั่งซื้อ
  ]
)
