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
    *RFQ No.:* #data.rfqNumber \
    *Issue Date:* #data.issueDate \
    #if "dueDate" in data and data.dueDate != none [
      *Response Due:* #data.dueDate \
    ]
    *Currency:* #data.currency
  ]
)

#v(0.8em)
#line(length: 100%, stroke: 0.6pt + luma(180))
#v(0.8em)

*Subject / หัวข้อ:* #data.subject \
#if "vendorName" in data and data.vendorName != none [
  *Invited Vendor / ผู้ขาย:* #data.vendorName \
]
#if "notes" in data and data.notes != none [
  *Instructions / หมายเหตุ:* #data.notes \
]

#v(1em)

#table(
  columns: (auto, 1fr, auto, auto, auto),
  align: (left, left, right, right, right),
  inset: 6pt,
  stroke: 0.5pt + luma(200),
  [*\#*], [*Item Description / รายการ*], [*Qty Requested*], [*Quoted Unit Price (#data.currency)*], [*Lead Time (Days)*],
  ..data.lines.enumerate().map(((i, l)) => (
    str(i + 1),
    l.description,
    l.qtyRequested,
    "",
    "",
  )).flatten()
)

#v(1.2em)
#text(size: 8.5pt, fill: luma(90))[
  Please return your quotation referencing *#data.rfqNumber*, including unit prices, validity date, payment terms, and delivery lead times.
]
