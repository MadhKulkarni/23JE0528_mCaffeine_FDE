export const MAX_LINES = 200;
const TOLERANCE_PAISE = 100;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

export const clean = (value, limit) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";

export function parseDate(value) {
  const text = clean(value, 40);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const numeric = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/.exec(text);
  const named = /^(\d{1,2})\s+([a-z]{3,9})\s+(\d{4})$/i.exec(text);
  let year, month, day;
  if (iso) [, year, month, day] = iso.map(Number);
  else if (numeric) [day, month, year] = [numeric[1], numeric[3], numeric[4]].map(Number);
  else if (named) {
    day = Number(named[1]);
    const label = named[2].toLowerCase();
    month = MONTHS.findIndex(value => value === label || value.slice(0, 3) === label) + 1;
    year = Number(named[3]);
  } else return null;
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCDate() === day && date.getUTCMonth() === month - 1
    ? date.toISOString().slice(0, 10)
    : null;
}

function scaled(value, places, maximum, money = false) {
  let text = clean(value, 60);
  if (money) text = text.replace(/^(?:₹|INR\b|Rs\.?(?=\s|\d))\s*/i, "");
  const match = /^(\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.(\d+))?$/.exec(text);
  if (!match || (match[2]?.length ?? 0) > places) return null;
  const digits = match[1].replaceAll(",", "") + (match[2] ?? "").padEnd(places, "0");
  const amount = Number(digits);
  return Number.isSafeInteger(amount) && amount <= maximum ? amount : null;
}

export const parseMoney = value => scaled(value, 2, 1_000_000_000_000, true);
const parseQuantity = value => scaled(value, 3, 1_000_000_000);

export function decimal(value, places = 2) {
  if (value == null) return "";
  const digits = String(value).padStart(places + 1, "0");
  return digits.slice(0, -places) + "." + digits.slice(-places);
}

function fieldValue(canonical, raw, places) {
  return canonical == null ? raw ?? "" : decimal(canonical, places);
}

export function toForm(po) {
  return {
    po_number: po.po_number ?? po.raw?.po_number ?? "",
    po_date: po.po_date ? po.po_date.split("-").reverse().join("-") : po.raw?.po_date ?? "",
    vendor_name: po.vendor_name,
    document_total: fieldValue(po.document_total_paise, po.raw?.document_total, 2),
    line_items: po.line_items.map(line => ({
      sku: line.sku,
      description: line.description,
      quantity: fieldValue(line.quantity_milli, line.raw?.quantity, 3).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""),
      unit_price: fieldValue(line.unit_price_paise, line.raw?.unit_price, 2),
      line_total: fieldValue(line.line_total_paise, line.raw?.line_total, 2),
    })),
  };
}

export function normalize(input = {}) {
  const number = clean(input.po_number, 81).normalize("NFKC").toUpperCase();
  const date = clean(input.po_date, 40);
  const total = clean(input.document_total, 60);
  const po = {
    po_number: /^[\p{L}\p{N}][\p{L}\p{N} ./_-]{0,79}$/u.test(number) ? number.replace(/\s+/g, " ") : null,
    po_date: parseDate(date),
    vendor_name: clean(input.vendor_name, 180),
    document_total_paise: parseMoney(total),
    line_items: [],
    raw: {},
  };
  if (!po.po_number && number) po.raw.po_number = number;
  if (!po.po_date && date) po.raw.po_date = date;
  if (po.document_total_paise == null && total) po.raw.document_total = total;

  const lines = Array.isArray(input.line_items) ? input.line_items.slice(0, MAX_LINES) : [];
  po.line_items = lines.map(value => {
    const src = value && typeof value === "object" ? value : {};
    const line = { sku: clean(src.sku, 80), description: clean(src.description, 500), raw: {} };
    for (const [field, stored, parse] of [
      ["quantity", "quantity_milli", parseQuantity],
      ["unit_price", "unit_price_paise", parseMoney],
      ["line_total", "line_total_paise", parseMoney],
    ]) {
      const raw = clean(src[field], 60);
      line[stored] = parse(raw);
      if (line[stored] == null && raw) line.raw[field] = raw;
    }
    return line;
  });
  return po;
}

export function validate(po) {
  const errors = {};
  if (!po.po_number) errors.po_number = "Enter a valid PO number.";
  if (!po.po_date) errors.po_date = "Enter a valid date in DD-MM-YYYY format.";
  if (!po.vendor_name) errors.vendor_name = "Enter the vendor name.";
  if (!(po.document_total_paise > 0)) errors.document_total = "Enter a positive total in rupees.";

  let lineSum = 0;
  let allLineTotalsValid = true;
  po.line_items.forEach((line, index) => {
    const path = "line_items." + index + ".";
    if (!line.sku) errors[path + "sku"] = "Enter the SKU.";
    if (!line.description) errors[path + "description"] = "Enter the description.";
    if (!(line.quantity_milli > 0)) errors[path + "quantity"] = "Enter a positive quantity with up to 3 decimals.";
    if (!(line.unit_price_paise > 0)) errors[path + "unit_price"] = "Enter a positive unit price with up to 2 decimals.";
    if (line.line_total_paise == null) {
      errors[path + "line_total"] = "Enter the line total with up to 2 decimals.";
      allLineTotalsValid = false;
      return;
    }
    lineSum += line.line_total_paise;
    if (!(line.quantity_milli > 0) || !(line.unit_price_paise > 0)) return;
    const expected = (BigInt(line.quantity_milli) * BigInt(line.unit_price_paise) + 500n) / 1000n;
    const difference = expected - BigInt(line.line_total_paise);
    if (difference > BigInt(TOLERANCE_PAISE) || difference < -BigInt(TOLERANCE_PAISE)) {
      errors[path + "line_total"] = "Quantity × unit price gives ₹" + rupees(expected) + ".";
    }
  });

  const calculated = po.line_items.length && allLineTotalsValid ? lineSum : null;
  const totalsMatch = calculated == null || !(po.document_total_paise > 0)
    ? null
    : Math.abs(calculated - po.document_total_paise) <= TOLERANCE_PAISE;
  if (totalsMatch === false) errors.document_total = "Line totals add up to ₹" + rupees(calculated) + ".";
  return {
    errors,
    document_total_paise: po.document_total_paise,
    calculated_total_paise: calculated,
    totals_match: totalsMatch,
    line_items_checked: po.line_items.length > 0,
  };
}

function rupees(paise) {
  const amount = decimal(paise);
  const [whole, fraction] = amount.split(".");
  return BigInt(whole).toLocaleString("en-IN") + "." + fraction;
}
