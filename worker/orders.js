import { bytesFrom, HttpError, json, logError, readJson } from "./http.js";
import { extractPdf, InvalidPdf, MAX_PDF_BYTES } from "./pdf.js";
import { clean, MAX_LINES, normalize, toForm, validate } from "./po.js";

const editable = new Set(["DRAFT", "REJECTED"]);
const ifCurrent = "WHERE id = ? AND status = ? AND version = ?";
const timestamp = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function requireRole(user, role) {
  if (!user.roles.includes(role)) throw new HttpError(403, "Your role cannot perform this action.");
}

function canRead(user, po) {
  return (user.roles.includes("creator") && po.created_by === user.username)
    || (user.roles.includes("approver") && po.status === "SUBMITTED");
}

async function lookup(db, id) {
  const po = await db.prepare("SELECT * FROM purchase_orders WHERE id = ?").bind(id).first();
  if (!po) throw new HttpError(404, "Purchase order not found.");
  return po;
}

function requireVisible(user, po) {
  if (!canRead(user, po)) throw new HttpError(404, "Purchase order not found.");
}

function editableBy(user, po) {
  requireRole(user, "creator");
  if (po.created_by !== user.username) throw new HttpError(404, "Purchase order not found.");
  if (!editable.has(po.status)) throw new HttpError(409, "This purchase order is locked.");
}

function verifyVersion(body, po) {
  if (!Number.isInteger(body.version)) throw new HttpError(400, "Refresh the purchase order and try again.");
  if (body.version !== po.version) throw new HttpError(409, "This purchase order changed. Refresh it and try again.");
}

function unpack(po) {
  return { ...po, line_items: JSON.parse(po.line_items_json), raw: JSON.parse(po.raw_json) };
}

function contentBindings(po) {
  return [po.po_number, po.po_date, po.vendor_name, po.document_total_paise,
    JSON.stringify(po.line_items), JSON.stringify(po.raw)];
}

function summary(po) {
  return {
    id: po.id, po_number: po.po_number, po_date: po.po_date, vendor_name: po.vendor_name,
    document_total_paise: po.document_total_paise, status: po.status, created_by: po.created_by,
    updated_at: po.updated_at, extraction_method: po.extraction_method,
  };
}

async function detail(db, po, user) {
  const { results: history } = await db.prepare(
    "SELECT actor, action, remark, occurred_at FROM action_history WHERE po_id = ? ORDER BY id DESC",
  ).bind(po.id).all();
  const data = unpack(po);
  const owns = po.created_by === user.username;
  return {
    ...summary(po), version: po.version, file_name: po.file_name,
    warnings: JSON.parse(po.warnings_json), fields: toForm(data), checks: validate(data), history,
    can_edit: owns && user.roles.includes("creator") && editable.has(po.status),
    can_decide: !owns && user.roles.includes("approver") && po.status === "SUBMITTED",
  };
}

export async function listOrders(db, user, scope) {
  if (scope === "queue") requireRole(user, "approver");
  else if (scope === "mine") requireRole(user, "creator");
  else throw new HttpError(400, "Choose a valid purchase order view.");
  const query = scope === "queue"
    ? db.prepare("SELECT * FROM purchase_orders WHERE status = 'SUBMITTED' ORDER BY updated_at DESC, id")
    : db.prepare("SELECT * FROM purchase_orders WHERE created_by = ? ORDER BY updated_at DESC, id").bind(user.username);
  const { results } = await query.all();
  return json({ orders: results.map(summary) });
}

export async function getOrder(db, user, id) {
  const po = await lookup(db, id);
  requireVisible(user, po);
  return json({ order: await detail(db, po, user) });
}

function filename(request) {
  try {
    return clean(decodeURIComponent(request.headers.get("X-File-Name") ?? ""), 180)
      .replace(/[\u0000-\u001f\u007f/\\]/g, "_") || "purchase-order.pdf";
  } catch {
    return "purchase-order.pdf";
  }
}

function duplicate(error) {
  return /UNIQUE constraint failed: purchase_orders\.po_number/i.test(error?.message ?? "");
}

function duplicateError() {
  return new HttpError(409, "This PO number already exists.", { fields: { po_number: "This PO number already exists." } });
}

export async function uploadOrder(request, env, user, requestId) {
  requireRole(user, "creator");
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/pdf") {
    throw new HttpError(415, "Select a PDF file.");
  }
  const bytes = await bytesFrom(request, MAX_PDF_BYTES, "Choose a PDF of 5 MB or less.");
  let extraction;
  try {
    // The parser may transfer its input to a PDF.js worker. Keep the original bytes for storage.
    extraction = await extractPdf(bytes.slice());
  } catch (error) {
    if (error instanceof InvalidPdf) throw new HttpError(422, error.message);
    logError(requestId, "pdf_extract", error);
    throw new HttpError(422, "The PDF could not be processed. Try saving a fresh copy and uploading it again.");
  }
  const data = normalize(extraction.fields);
  const id = crypto.randomUUID();
  const objectKey = "purchase-orders/" + id + ".pdf";
  const name = filename(request);

  try {
    await env.BUCKET.put(objectKey, bytes, { httpMetadata: { contentType: "application/pdf" } });
  } catch (error) {
    logError(requestId, "pdf_store", error);
    throw new HttpError(503, "PDF storage is temporarily unavailable. Try the upload again.");
  }

  let saved;
  try {
    saved = await env.DB.prepare(
      "INSERT INTO purchase_orders(id, po_number, po_date, vendor_name, document_total_paise,"
      + " line_items_json, raw_json, created_by, object_key, file_name, extraction_method, warnings_json)"
      + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *",
    ).bind(id, ...contentBindings(data), user.username, objectKey, name,
      extraction.method, JSON.stringify(extraction.warnings)).first();
  } catch (error) {
    if (duplicate(error)) {
      try {
        await env.BUCKET.delete(objectKey);
      } catch (cleanupError) {
        logError(requestId, "pdf_cleanup", cleanupError, { id });
      }
      throw duplicateError();
    }
    // A network error can leave the insert outcome unknown. Keep the object for reconciliation.
    logError(requestId, "po_create", error, { id });
    throw new HttpError(503, "The draft could not be confirmed. Check your purchase orders before retrying.");
  }
  return json({ order: await detail(env.DB, saved, user) }, 201);
}

export async function editOrder(request, db, user, id, submit) {
  requireRole(user, "creator");
  const previous = await lookup(db, id);
  editableBy(user, previous);
  const body = await readJson(request);
  verifyVersion(body, previous);
  if (Array.isArray(body.fields?.line_items) && body.fields.line_items.length > MAX_LINES) {
    throw new HttpError(422, "Use " + MAX_LINES + " line items or fewer.");
  }
  const data = body.fields && typeof body.fields === "object" ? normalize(body.fields) : unpack(previous);
  if (!submit && !body.fields) throw new HttpError(400, "Send the purchase order fields.");
  if (submit) {
    const checks = validate(data);
    if (Object.keys(checks.errors).length) {
      throw new HttpError(422, "Correct the highlighted fields before submitting.", { fields: checks.errors, checks });
    }
  }
  const state = submit ? ", status = 'SUBMITTED', transition_actor = ?, transition_remark = NULL " : " ";
  const update = db.prepare("UPDATE purchase_orders SET po_number = ?, po_date = ?, vendor_name = ?,"
    + " document_total_paise = ?, line_items_json = ?, raw_json = ?, version = version + 1, updated_at = "
    + timestamp + state + ifCurrent + " RETURNING *")
    .bind(...contentBindings(data), ...(submit ? [user.username] : []), id, previous.status, previous.version);
  let updated;
  try {
    updated = await update.first();
  } catch (error) {
    if (duplicate(error)) throw duplicateError();
    throw error;
  }
  if (!updated) throw new HttpError(409, "This purchase order changed. Refresh it and try again.");
  return json({ order: await detail(db, updated, user) });
}

export async function decideOrder(request, db, user, id, approve) {
  requireRole(user, "approver");
  const po = await lookup(db, id);
  if (po.created_by === user.username) throw new HttpError(403, "You cannot decide a purchase order you created.");
  if (po.status === "APPROVED" || po.status === "REJECTED") {
    throw new HttpError(409, "A decision has already been recorded for this purchase order.");
  }
  if (po.status !== "SUBMITTED") throw new HttpError(409, "Only submitted purchase orders can be decided.");
  const body = await readJson(request, 16 * 1024);
  verifyVersion(body, po);
  const remark = approve ? null : clean(body.reason, 1001);
  if (!approve && (!remark || remark.length > 1000)) {
    throw new HttpError(422, "Enter a rejection reason of 1 to 1,000 characters.", { fields: { reason: "Enter a rejection reason of 1 to 1,000 characters." } });
  }
  const result = await db.prepare(
    "UPDATE purchase_orders SET status = ?, transition_actor = ?, transition_remark = ?,"
    + " version = version + 1, updated_at = " + timestamp + " " + ifCurrent + " RETURNING *",
  ).bind(approve ? "APPROVED" : "REJECTED", user.username, remark, id, po.status, po.version).first();
  if (!result) throw new HttpError(409, "This purchase order changed. Refresh it and try again.");
  return json({ order: await detail(db, result, user) });
}

export async function originalPdf(env, user, id) {
  const po = await lookup(env.DB, id);
  requireVisible(user, po);
  const object = await env.BUCKET.get(po.object_key);
  if (!object) throw new HttpError(404, "The original PDF could not be found.");
  const encoded = encodeURIComponent(po.file_name).replace(/['()*]/g, char => "%" + char.charCodeAt(0).toString(16));
  return new Response(object.body, { headers: {
    "Cache-Control": "private, no-store",
    "Content-Type": "application/pdf",
    "Content-Disposition": "inline; filename=\"purchase-order.pdf\"; filename*=UTF-8''" + encoded,
    "Content-Security-Policy": "sandbox",
    "X-Content-Type-Options": "nosniff",
  } });
}
