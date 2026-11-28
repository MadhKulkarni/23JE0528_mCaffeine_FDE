import { getDocumentProxy } from "unpdf";
import { MAX_LINES, parseDate, parseMoney } from "./po.js";

export const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_PAGES = 20;
const PO_NUMBER_LABEL = /\b(?:P\s*\.?\s*O\s*\.?\s*(?:number\b|no\b\.?|#)|(?:purchase\s+)?order\s+(?:number\b|no\b\.?|#))/i;
const PO_DATE_LABEL = /\b(?:P\s*\.?\s*O\s*\.?|(?:purchase\s+)?order)\s+date\b/i;
const STANDALONE_DATE_LABEL = /^date\b/i;
const NEXT_HEADER_FIELD = /(?:^|\s)(?:(?:P\s*\.?\s*O\s*\.?|(?:purchase\s+)?order)\s+date\b|(?:date|vendor(?:\s+name)?|supplier(?:\s+name)?|delivery(?:\s+date)?|payment)\s*[:#])/i;
const PO_NUMBER_VALUE = /^[\p{L}\p{N}][\p{L}\p{N}./_-]{0,79}(?=$|[\s,;])/u;
const DATE_VALUE = /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|\d{1,2}\s+[a-z]{3,9}\s+\d{4})\b/i;
const VENDOR = /^(?:vendor(?:\s+name)?|supplier(?:\s+name)?)\s*:?\s*(.+)$/i;
const TOTAL_LABEL = /\b(?:P\s*\.?\s*O\s*\.?\s*total|grand\s+total|order\s+total)\s*:?\s*([\s\S]*)$/i;
const MONEY = "(?:(?:₹|INR|Rs\\.?)\\s*)?\\d[\\d,]*(?:\\.\\d{1,2})?";
const ROW = new RegExp(
  "^(?:\\d+\\s+(?=[\\p{L}]))?([\\p{L}\\p{N}][\\p{L}\\p{N}./_-]*)\\s+(.+?)\\s+" +
  "(\\d[\\d,]*(?:\\.\\d{1,3})?)\\s+(" + MONEY + ")\\s+(" + MONEY + ")$", "iu",
);
const MANUAL_MESSAGE = "This PDF can’t be read automatically. Enter the purchase order details by hand.";

export class InvalidPdf extends Error {}

function groupLines(items) {
  const tokens = items
    .filter(item => typeof item.str === "string" && item.str.trim())
    .map(item => ({
      text: item.str.trim().replace(/\s+/g, " "),
      x: item.transform[4],
      y: item.transform[5],
      width: item.width,
    }))
    .sort((left, right) => right.y - left.y || left.x - right.x);
  const rows = [];
  for (const token of tokens) {
    const last = rows.at(-1);
    if (last && Math.abs(last.y - token.y) <= 2) last.tokens.push(token);
    else rows.push({ y: token.y, tokens: [token] });
  }
  return rows.map(({ tokens: row }) => {
    row.sort((left, right) => left.x - right.x);
    const text = row.map((token, index) => {
      const prev = row[index - 1];
      return (prev ? (token.x - prev.x - prev.width > 12 ? "  " : " ") : "") + token.text;
    }).join("");
    return { text, x: row[0].x, tokens: row };
  });
}

function firstMatch(lines, expression) {
  return lines.map(line => expression.exec(line.text)).find(Boolean)?.[1] ?? "";
}

function labeledValue(lines, label, readValue) {
  for (const { text } of lines) {
    const match = label.exec(text);
    if (!match) continue;
    const tail = text.slice(match.index + match[0].length).replace(/^\s*[:#]?\s*/, "");
    const value = readValue(tail);
    if (value) return value;
  }
  return "";
}

function readTable(pages) {
  const items = [];
  let header = null;
  let skipped = false;
  for (const lines of pages) {
    let recent = null;
    for (const line of lines) {
      const { text } = line;
      if (/\bSKU\b/i.test(text) && /\bdescription\b/i.test(text) && /\b(?:qty|quantity)\b/i.test(text)) {
        header = {
          description: line.tokens.find(token => /\bdescription\b/i.test(token.text))?.x,
          quantity: line.tokens.find(token => /^(?:qty|quantity)\b/i.test(token.text))?.x,
        };
        if (header.description === line.x) header.description = null;
        recent = null;
        continue;
      }
      if (!header) continue;
      if (/^page\s+\d+\b/i.test(text)) continue;
      if (TOTAL_LABEL.test(text) || /^(?:sub.?total|terms\b|authori[sz]ed\b)/i.test(text)) {
        header = recent = null;
        continue;
      }

      const matched = ROW.exec(text);
      if (matched) {
        if (items.length >= MAX_LINES) return { items, skipped: true };
        const [, sku, description, quantity, unit_price, line_total] = matched;
        recent = { sku, description, quantity, unit_price, line_total };
        items.push(recent);
      } else if (recent && header.description != null && line.x >= header.description - 3
        && line.x < (header.quantity ?? header.description + 100) - 5
        && line.tokens.every(token => token.x < (header.quantity ?? header.description + 100) - 5)) {
        recent.description += " " + text;
      } else {
        skipped = true;
        recent = null;
      }
    }
  }
  return { items, skipped };
}

export async function extractPdf(bytes) {
  // Some digital PDFs have a binary preamble before the header.
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-")) {
    throw new InvalidPdf("Select a valid PDF file.");
  }

  let document;
  try {
    document = await getDocumentProxy(bytes, {
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    });
  } catch (error) {
    if (error?.name === "PasswordException") throw new InvalidPdf("Remove the PDF password before uploading.");
    if (error?.name === "InvalidPDFException") throw new InvalidPdf("The PDF is damaged or incomplete.");
    throw error;
  }
  try {
    const pages = [];
    const pageCount = Math.min(document.numPages, MAX_PAGES);
    for (let i = 1; i <= pageCount; i += 1) {
      const page = await document.getPage(i);
      const content = await page.getTextContent();
      pages.push(groupLines(content.items));
      page.cleanup();
    }
    const lines = pages.flat();
    const text = lines.map(line => line.text).join("\n");
    const nonspace = text.replace(/\s/g, "");
    const readableCharacters = nonspace.match(/[\p{L}\p{N}.,:/#₹&()_-]/gu)?.length ?? 0;
    const po_number = labeledValue(lines, PO_NUMBER_LABEL, tail =>
      PO_NUMBER_VALUE.exec(tail.split(NEXT_HEADER_FIELD, 1)[0])?.[0]);
    const dateLabel = lines.some(line => PO_DATE_LABEL.test(line.text)) ? PO_DATE_LABEL : STANDALONE_DATE_LABEL;
    const po_date = labeledValue(lines, dateLabel, tail => DATE_VALUE.exec(tail)?.[0]);
    const vendorMatch = firstMatch(lines, VENDOR);
    const vendor = vendorMatch.split(/\s{2,}|\s+(?=(?:delivery|payment|(?:po\s+)?date)\s*:)/i)[0]?.trim();
    const totalTail = firstMatch(lines, TOTAL_LABEL);
    const totalToken = totalTail.match(new RegExp("^\\s*(" + MONEY + ")\\s*$", "i"))?.[1] ?? "";
    const document_total = parseMoney(totalToken) == null ? "" : totalToken;
    const anchors = [po_number, parseDate(po_date), vendor && /\p{L}{2}/u.test(vendor), document_total]
      .filter(Boolean).length;
    if (nonspace.length < 24 || readableCharacters / nonspace.length < 0.72 || anchors < 2) {
      return { method: "manual", fields: {}, warnings: [MANUAL_MESSAGE] };
    }

    const { items, skipped } = readTable(pages);
    const warnings = [];
    if (anchors < 4) warnings.push("Some purchase order fields could not be read. Review the PDF and complete the missing fields.");
    if (skipped) warnings.push("Some table text could not be read. Compare the line items with the original PDF.");
    if (!items.length) warnings.push("No line items were extracted. You can add them by hand.");
    if (document.numPages > MAX_PAGES) warnings.push("Only the first 20 pages were read. Check the original PDF for any remaining items.");
    return {
      method: "text_layer",
      fields: { po_number, po_date, vendor_name: vendor, document_total, line_items: items },
      warnings,
    };
  } finally {
    await document.loadingTask.destroy();
  }
}
