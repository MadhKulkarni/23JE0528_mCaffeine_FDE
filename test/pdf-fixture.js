// Minimal ASCII digital PDF with selectable text, generated independently of the parser.
export function makePdf(number = "ALT-4382", { total = "1,200.00", readable = true, header, continuation } = {}) {
  if (!readable) return encodePdf([[[100, 600, "Sample file without recognized purchase order fields"]]]);
  const headerLines = header ?? [
    [60, 740, "Order No. : " + number],
    [60, 715, "Order Date : 03/08/2026"],
    [60, 690, "Supplier : Kaveri Packaging LLP"],
  ];
  const text = [
    ...headerLines,
    [60, 620, "SKU"], [142, 620, "Description"], [340, 620, "Quantity"], [400, 620, "Unit price"], [500, 620, "Amount"],
    [60, 595, "PK-022"], [142, 595, "Amber glass jar"], [340, 595, "12"], [400, 595, "Rs. 100"], [500, 595, "Rs. 1,200.00"],
    [142, 579, "with custom label"],
  ];
  const footer = [360, 520, "Grand Total : Rs. " + total];
  if (continuation) {
    return encodePdf([[...text, [60, 50, "Page 1 of 2"]], [...continuation, footer]]);
  }
  return encodePdf([[...text, footer]]);
}

function encodePdf(pages) {
  const pageIds = pages.map((_, index) => 4 + 2 * index);
  const pageRefs = pageIds.map(id => id + " 0 R").join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [" + pageRefs + "] /Count " + pages.length + " >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [index, page] of pages.entries()) {
    const stream = page.map(([x, y, value]) => "BT /F1 12 Tf " + x + " " + y + " Td (" + value + ") Tj ET").join("\n");
    objects.push(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents " + (pageIds[index] + 1) + " 0 R >>",
      "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
    );
  }
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += (i + 1) + " 0 obj\n" + object + "\nendobj\n";
  }
  const tableOffset = pdf.length;
  const objectCount = objects.length + 1;
  pdf += "xref\n0 " + objectCount + "\n0000000000 65535 f \n"
    + offsets.map(offset => String(offset).padStart(10, "0") + " 00000 n \n").join("")
    + "trailer\n<< /Size " + objectCount + " /Root 1 0 R >>\nstartxref\n" + tableOffset + "\n%%EOF\n";
  return new TextEncoder().encode(pdf);
}
