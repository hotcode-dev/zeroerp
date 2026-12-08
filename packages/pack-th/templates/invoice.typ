#let data = json(sys.inputs.data_file)
#set page(paper: "a4", margin: 18mm)
#set text(font: "Sarabun", size: 10pt)

#grid(
  columns: (1fr, auto),
  [
    #text(size: 16pt, weight: "bold")[#data.issuerName] \
    #if "issuerNameLocal" in data and data.issuerNameLocal != none [ #data.issuerNameLocal \ ]
    Tax ID: #data.at("issuerTaxId", default: "-") (Branch: #data.at("issuerBranch", default: "00000"))
  ],
  align(right)[
    #text(size: 16pt, weight: "bold")[INVOICE / ใบแจ้งหนี้] \
    No.: #data.docNumber \
    Date: #data.issueDate (#data.at("issueDateBe", default: ""))
  ]
)

#v(1em)
*Customer:* #data.counterpartyName \
*Tax ID:* #data.at("counterpartyTaxId", default: "-")

#v(1em)
#table(
  columns: (auto, 1fr, auto, auto),
  [*\#*], [*Description*], [*Currency*], [*Amount*],
  ..data.lines.enumerate().map(((i, l)) => (
    str(i + 1),
    l.description,
    data.currency,
    l.lineAmountTx,
  )).flatten()
)

#v(1em)
#align(right)[
  Subtotal: #data.currency #data.subtotalTx \
  Tax: #data.currency #data.taxTotalTx \
  *Grand Total: #data.currency #data.grandTotalTx* \
  (#data.at("amountInWords", default: ""))
]
