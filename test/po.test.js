import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { bytesFrom } from "../worker/http.js";
import { extractPdf, MAX_PDF_BYTES } from "../worker/pdf.js";
import { normalize, parseDate, parseMoney, validate } from "../worker/po.js";
import { makePdf } from "./pdf-fixture.js";

test("limits both declared and streamed PDF upload sizes", async () => {
  const url = "https://desk.test/api/orders";
  const requests = [
    new Request(url, { method: "POST", headers: { "Content-Length": String(MAX_PDF_BYTES + 1) }, body: "%PDF-" }),
    new Request(url, { method: "POST", body: new Uint8Array(MAX_PDF_BYTES + 1) }),
  ];
  for (const request of requests) {
    await assert.rejects(bytesFrom(request, MAX_PDF_BYTES, "Choose a smaller PDF."), { status: 413 });
  }
});

test("parses rupee formats exactly and rejects invalid quantities, money and dates", () => {
  for (const value of ["₹1,24,500.00", "Rs. 124500", "INR 1,24,500", "124,500"]) {
    assert.equal(parseMoney(value), 12450000);
  }
  assert.equal(parseMoney("12,45,00.00"), null);
  assert.equal(parseMoney("1.005"), null);
  for (const value of ["15-11-2026", "15.11.2026", "15/11/2026", "15 Nov 2026", "15 November 2026"]) {
    assert.equal(parseDate(value), "2026-11-15");
  }
  assert.equal(parseDate("29/02/2026"), null);
  assert.equal(parseDate("15 Novx 2026"), null);
  assert.equal(parseDate("29/02/2028"), "2028-02-29");
  const fields = { po_number: " ac-7 ", po_date: "09-11-2026", vendor_name: "Test", document_total: "19.00" };
  const line = { sku: "T1", description: "Test", quantity: "2.5", unit_price: "8", line_total: "20" };
  const exactBoundary = validate(normalize({ ...fields, line_items: [line] }));
  assert.equal(exactBoundary.totals_match, true);
  assert.deepEqual(exactBoundary.errors, {});
  const overBoundary = validate(normalize({ ...fields, document_total: "18.99", line_items: [{ ...line, line_total: "18.98", quantity: "0" }] }));
  assert.ok(overBoundary.errors["line_items.0.quantity"]);
  const mismatch = validate(normalize({ ...fields, document_total: "18.99", line_items: [line] }));
  assert.equal(mismatch.totals_match, false);
  const lineMismatch = validate(normalize({ ...fields, line_items: [{ ...line, line_total: "18.99" }] }));
  assert.ok(lineMismatch.errors["line_items.0.line_total"]);
  assert.equal(validate(normalize(fields)).line_items_checked, false);
});

test("reads an independently generated PO with alternative labels, currency and a wrapped description", async () => {
  const result = await extractPdf(makePdf());
  assert.equal(result.method, "text_layer");
  const order = normalize(result.fields);
  assert.equal(order.po_date, "2026-08-03");
  assert.equal(order.vendor_name, "Kaveri Packaging LLP");
  assert.equal(order.line_items[0].description, "Amber glass jar with custom label");
  assert.equal(validate(order).calculated_total_paise, 120000);
  assert.equal(validate(order).totals_match, true);
});

test("all four supplied PDF samples", { skip: !process.env.PDF_SAMPLE_DIR }, async () => {
  const dir = process.env.PDF_SAMPLE_DIR;
  const paths = await readdir(dir, { recursive: true });
  const getSample = async number => {
    const path = paths.find(value => value.split("/").at(-1).startsWith("sample_" + number + "_"));
    assert.ok(path, "Missing sample " + number);
    return extractPdf(new Uint8Array(await readFile(dir + "/" + path)));
  };
  const clean = await getSample(1);
  const mismatch = await getSample(2);
  const resent = await getSample(3);
  const garbled = await getSample(4);
  assert.equal(clean.method, "text_layer");
  assert.equal(clean.fields.line_items.length, 5);
  assert.equal(clean.fields.line_items[3].description, "Coffee Body Scrub with Arabica Extract and Walnut Shell 250g");
  assert.equal(validate(normalize(clean.fields)).calculated_total_paise, 25420000);
  assert.equal(validate(normalize(clean.fields)).totals_match, true);
  assert.equal(normalize(mismatch.fields).document_total_paise, 14250000);
  assert.equal(validate(normalize(mismatch.fields)).calculated_total_paise, 12450000);
  assert.equal(validate(normalize(mismatch.fields)).totals_match, false);
  assert.equal(normalize(resent.fields).po_number, normalize(clean.fields).po_number);
  assert.equal(garbled.method, "manual");
  assert.deepEqual(garbled.fields, {});
});
