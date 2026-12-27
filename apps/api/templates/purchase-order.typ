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
    *PO No.:* #data.poNumber (Rev #str(data.revisionNo)) \
    *Date:* #data.orderDate \
    #if "expectedDeliveryDate" in data and data.expectedDeliveryDate != none [
      *Expected Delivery:* #data.expectedDeliveryDate \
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
    *Vendor / ผู้ขาย:* \
    #text(weight: "bold")[#data.vendorName] \
    #if "vendorNameLocal" in data and data.vendorNameLocal != none [ #data.vendorNameLocal \ ]
    Tax ID: #data.at("vendorTaxId", default: "-") \
    #if "paymentTerms" in data and data.paymentTerms != none [ Payment Terms: #data.paymentTerms ]
  ],
  [
    *Ship To / สถานที่จัดส่ง:* \
    #data.at("shippingAddress", default: data.issuerName) \
    #if "notes" in data and data.notes != none [
      #v(0.4em)
      *Notes:* #data.notes
    ]
  ]
)

#v(1em)

#table(
  columns: (auto, auto, 1fr, auto, auto, auto),
  align: (left, left, left, right, right, right),
  inset: 6pt,
  stroke: 0.5pt + luma(200),
  [*\#*], [*SKU*], [*Description / รายการ*], [*Qty*], [*Unit Price*], [*Amount (#data.currency)*],
  ..data.lines.enumerate().map(((i, l)) => (
    str(i + 1),
    l.at("vendorSku", default: "-"),
    l.description,
    l.qtyOrdered,
    l.unitPriceTx,
    l.lineAmountTx,
  )).flatten()
)

#v(0.8em)
#align(right)[
  #table(
    columns: (auto, 90pt),
    align: (right, right),
    stroke: none,
    inset: 4pt,
    [Subtotal:], [#data.currency #data.subtotalTx],
    [Estimated Tax:], [#data.currency #data.estimatedTaxTx],
    [*Grand Total:*], [*#data.currency #data.grandTotalTx*],
  )
]

#v(2em)
#grid(
  columns: (1fr, 1fr),
  gutter: 24pt,
  [
    #line(length: 100%, stroke: 0.5pt + luma(140))
    Prepared By / ผู้จัดทำ
  ],
  [
    #line(length: 100%, stroke: 0.5pt + luma(140))
    Authorized Approval / ผู้อนุมัติ
  ]
)
