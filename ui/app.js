"use strict";

const root = document.querySelector("#app");
const notice = document.querySelector("#notice");
const statusLabels = { DRAFT: "Draft", SUBMITTED: "Submitted", APPROVED: "Approved", REJECTED: "Rejected" };
const actionLabels = { UPLOAD: "Uploaded PDF", EDIT: "Saved edits", SUBMIT: "Submitted", RESUBMIT: "Resubmitted", APPROVE: "Approved", REJECT: "Rejected" };
const fields = [
  ["sku", "SKU", 80], ["description", "Description", 500], ["quantity", "Quantity", 60],
  ["unit_price", "Unit price", 60], ["line_total", "Line total", 60],
];
const markup = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = value => String(value ?? "").replace(/[&<>"']/g, char => markup[char]);
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const dateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const hasRole = role => state.user?.roles.includes(role);
const apiPath = id => "/api/orders/" + encodeURIComponent(id);
const appDate = date => date ? date.split("-").reverse().join("-") : "—";
const inr = paise => paise == null ? "—" : money.format(paise / 100);
const brand = `<div class="brand"><div class="mark" aria-hidden="true">P</div><div><strong>PEP Brands</strong><span>Purchase Order Desk</span></div></div>`;
const state = { user: null, order: null, scope: "mine", orders: [], filter: "", search: "", sequence: 0 };
let noticeTimer;

function notify(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 4300);
}

class RequestError extends Error {
  constructor(message, status, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function api(path, { method = "GET", data, file } = {}) {
  const headers = {};
  let body;
  if (file) {
    headers["Content-Type"] = "application/pdf";
    headers["X-File-Name"] = encodeURIComponent(file.name);
    body = file;
  } else if (data !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(data);
  }
  let res;
  try {
    res = await fetch(path, { method, headers, body });
  } catch {
    throw new RequestError("The desk could not be reached. Check your connection and try again.", 0, {});
  }
  const result = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== "/api/sign-in" && state.user) {
      state.user = null;
      renderLogin("Your session expired. Sign in again.");
    }
    const reference = result.request_id ? " Reference " + result.request_id + "." : "";
    throw new RequestError((result.message || "The desk could not complete the request.") + reference, res.status, result);
  }
  return result;
}

function go(path) {
  if (location.hash === "#" + path) loadScreen();
  else location.hash = path;
}

function homeScope() {
  return hasRole("creator") ? "mine" : "queue";
}

function activeScope() {
  return location.hash.endsWith("/queue") && hasRole("approver") ? "queue" : homeScope();
}

function badge(value) {
  return `<span class="badge ${esc(value.toLowerCase())}">${esc(statusLabels[value])}</span>`;
}

function renderLogin(message = "") {
  root.innerHTML = `
    <div class="login">
      <section class="login-cover">
        ${brand}
        <div class="login-copy"><h1>Purchase<br>Order Desk</h1><p>Upload purchase orders, verify the numbers, and record finance decisions.</p></div>
      </section>
      <main class="login-main">
        <div class="login-card">
          <h2>Sign in</h2>
          <p class="muted">Use your assigned desk account.</p>
          <form id="sign-in">
            <label class="label">Username<input class="input" name="username" autocomplete="username" required maxlength="80" autocapitalize="none" spellcheck="false"></label>
            <label class="label">Password<input class="input" name="password" type="password" autocomplete="current-password" required maxlength="72"></label>
            <p class="alert error" data-error role="alert">${esc(message)}</p>
            <button class="button primary full" type="submit">Sign in</button>
          </form>
        </div>
      </main>
    </div>`;
}

function shell(content, scope) {
  const { username, roles } = state.user;
  const nav = [
    ["mine", "My purchase orders", "▤", "creator"],
    ["queue", "Finance queue", "▣", "approver"],
  ].filter(entry => hasRole(entry[3])).map(([value, label, icon]) => `
    <a class="nav-link" href="#/${value}" ${scope === value ? 'aria-current="page"' : ""}>
      <span class="nav-symbol" aria-hidden="true">${icon}</span>${label}
    </a>`).join("");
  root.innerHTML = `
    <div class="workspace">
      <aside class="sidebar">
        ${brand}
        <nav class="nav" aria-label="Purchase orders">${nav}</nav>
        <div class="sidebar-foot">
          <div class="identity">
            <span class="avatar" aria-hidden="true">${esc(username.slice(0, 1).toUpperCase())}</span>
            <div><strong>${esc(username)}</strong><span class="small">${roles.map(role => role === "creator" ? "Creator" : "Approver").join(" + ")}</span></div>
          </div>
          <button class="quiet signout small" type="button" data-action="sign-out">Sign out</button>
        </div>
      </aside>
      <main class="main" id="main">${content}</main>
    </div>`;
}

function renderList() {
  const mine = state.scope === "mine";
  const titles = mine
    ? ["My purchase orders", "Open a draft, track a submission, or revise a rejected order."]
    : ["Finance queue", "Review submitted purchase orders and record a decision."];
  const counts = Object.fromEntries(Object.keys(statusLabels).map(status =>
    [status, state.orders.filter(order => order.status === status).length]));
  const cards = mine ? `<div class="cards" aria-label="Filter by status">${Object.entries(statusLabels)
    .map(([status, label]) => `<button type="button" class="stat" data-filter="${status}" aria-pressed="${state.filter === status}">
      <strong>${counts[status]}</strong><span>${label}</span></button>`).join("")}</div>` : "";
  shell(`
    <header class="heading">
      <div><h1>${titles[0]}</h1><p class="muted">${titles[1]}</p></div>
      ${mine ? '<button class="button primary" type="button" data-open="upload-dialog">＋ Upload PDF</button>' : ""}
    </header>
    ${cards}
    <section class="panel" aria-labelledby="orders-heading">
      <div class="panel-head">
        <h2 id="orders-heading">${mine ? "Orders" : "Awaiting review"} <span class="muted small" id="result-count"></span></h2>
        <div class="filters">
          <label class="sr-only" for="po-search">Search by PO number or vendor</label>
          <input type="search" class="input" id="po-search" placeholder="Search PO or vendor" value="${esc(state.search)}">
          ${mine ? `<label class="sr-only" for="status-filter">Status</label><select class="input" id="status-filter">
            <option value="">All statuses</option>${Object.entries(statusLabels).map(([key, label]) =>
              `<option value="${key}" ${state.filter === key ? "selected" : ""}>${label}</option>`).join("")}
          </select>` : ""}
        </div>
      </div>
      <div id="orders-table"></div>
    </section>
    ${mine ? uploadDialog() : ""}
  `, state.scope);
  renderRows();
}

function renderRows() {
  const query = state.search.trim().toLowerCase();
  const orders = state.orders.filter(order => (!state.filter || order.status === state.filter)
    && [order.po_number, order.vendor_name, order.created_by].some(value => (value ?? "").toLowerCase().includes(query)));
  document.querySelector("#result-count").textContent = "(" + orders.length + ")";
  const target = document.querySelector("#orders-table");
  if (!orders.length) {
    const mine = state.scope === "mine";
    const filtered = query || state.filter;
    target.innerHTML = `<div class="empty"><h3>${filtered ? "No matching purchase orders" : mine ? "No purchase orders yet" : "No purchase orders awaiting review"}</h3>
      <p class="muted">${filtered ? "Try a different search or status." : mine ? "Upload a PDF to create your first draft." : "Submitted orders will appear here."}</p></div>`;
    return;
  }
  target.innerHTML = `<div class="scroller"><table><thead><tr>
    <th scope="col">PO number</th><th scope="col">Vendor</th><th scope="col">PO date</th>
    ${state.scope === "queue" ? '<th scope="col">Created by</th>' : ""}
    <th scope="col" class="number">Total</th><th scope="col">Status</th></tr></thead>
    <tbody>${orders.map(order => `<tr>
      <td><a href="#/orders/${esc(order.id)}/${state.scope}">${esc(order.po_number || "Untitled draft")}</a></td>
      <td>${esc(order.vendor_name || "—")}</td><td class="nowrap">${appDate(order.po_date)}</td>
      ${state.scope === "queue" ? `<td>${esc(order.created_by)}</td>` : ""}
      <td class="number nowrap">${inr(order.document_total_paise)}</td><td>${badge(order.status)}</td></tr>`).join("")}</tbody>
  </table></div>`;
}

function uploadDialog() {
  return `<dialog class="dialog" id="upload-dialog" aria-labelledby="upload-title">
    <form id="upload-form">
      <h2 id="upload-title">Upload purchase order</h2><p class="muted">Choose one PDF up to 5 MB. Review the extracted details before submitting.</p>
      <label class="label">PDF file<input class="input upload-input" name="file" type="file" accept=".pdf,application/pdf" required></label>
      <p class="alert error" data-error role="alert"></p>
      <div class="form-actions"><button class="button secondary" type="button" data-close>Cancel</button>
        <button class="button primary" type="submit">Read PDF</button></div>
    </form>
  </dialog>`;
}

function input(key, label, value, { readOnly, placeholder = "", maxlength, multiline = false, mode = "" } = {}) {
  const attributes = `id="field-${key}" data-key="${key}" class="input" aria-describedby="error-${key}" maxlength="${maxlength}"
    placeholder="${esc(placeholder)}" ${mode ? `inputmode="${mode}"` : ""} ${readOnly ? "readonly" : ""}`;
  const element = multiline ? `<textarea ${attributes} rows="2">${esc(value)}</textarea>` : `<input ${attributes} value="${esc(value)}">`;
  return `<div><label class="${key.startsWith("line_items.") ? "sr-only" : "label"}" for="field-${key}">${esc(label)}</label>
    ${element}<span class="field-error" id="error-${key}"></span></div>`;
}

function lineRows(items, editable) {
  if (!items.length) return `<tr><td colspan="${editable ? 6 : 5}" class="muted empty">No line items have been entered.</td></tr>`;
  return items.map((line, i) => `<tr data-row>
    ${fields.map(([key, label, length]) => `<td>${input("line_items." + i + "." + key, label + " for row " + (i + 1), line[key], {
      maxlength: length, readOnly: !editable, mode: length === 60 ? "decimal" : "", multiline: key === "description",
    })}</td>`).join("")}
    ${editable ? `<td><button type="button" class="remove-line" data-remove="${i}" aria-label="Remove row ${i + 1}">×</button></td>` : ""}
  </tr>`).join("");
}

function totals(order, checks) {
  const match = checks.totals_match;
  const lineMessage = !checks.line_items_checked
    ? '<p class="alert info">Line items not checked</p>'
    : match === false ? '<p class="alert error">The PO total differs from the line totals.</p>'
    : match === true ? '<p class="alert success">The PO total matches the line totals.</p>' : "";
  return `<dl class="totals">
    <div><dt>PO total</dt><dd>${inr(order.document_total_paise)}</dd></div>
    <div><dt>Line totals</dt><dd>${inr(checks.calculated_total_paise)}</dd></div>
  </dl>${lineMessage}`;
}

function renderOrder(order) {
  state.order = order;
  const canEdit = order.can_edit;
  const f = order.fields;
  const backName = state.scope === "queue" ? "Finance queue" : "My purchase orders";
  const rejection = order.status === "REJECTED" ? order.history.find(event => event.action === "REJECT") : null;
  const lockedSelf = order.status === "SUBMITTED" && order.created_by === state.user.username && hasRole("approver");
  shell(`
    <header class="heading detail-heading">
      <div><a class="crumb" href="#/${state.scope}">${backName}</a>
        <div class="title-row"><h1>${esc(order.po_number || "Untitled draft")}</h1>${badge(order.status)}</div>
        <p class="muted">${esc(order.vendor_name || "Purchase order review")} · Created by ${esc(order.created_by)}</p>
      </div>
      <a class="button secondary" href="${apiPath(order.id)}/pdf" target="_blank" rel="noopener">Open original PDF</a>
    </header>
    <div class="detail-grid">
      <div class="stack">
        ${rejection ? `<p class="alert error"><strong>Rejection reason.</strong> ${esc(rejection.remark)}</p>` : ""}
        ${order.warnings.map(text => `<p class="alert warning">${esc(text)}</p>`).join("")}
        <form class="stack" id="review-form">
          <section class="panel inset" aria-labelledby="details-title">
            <h2 id="details-title" class="section-title">Purchase order details</h2>
            <div class="form-grid">
              ${input("po_number", "PO number", f.po_number, { maxlength: 80, readOnly: !canEdit })}
              ${input("po_date", "PO date", f.po_date, { maxlength: 24, placeholder: "DD-MM-YYYY", readOnly: !canEdit })}
              ${input("vendor_name", "Vendor", f.vendor_name, { maxlength: 180, readOnly: !canEdit })}
              ${input("document_total", "PO total (₹)", f.document_total, { maxlength: 60, mode: "decimal", readOnly: !canEdit })}
            </div>
          </section>
          <section class="panel" aria-labelledby="lines-title">
            <div class="panel-head"><h2 id="lines-title">Line items</h2>
              ${canEdit ? '<button type="button" class="button secondary" data-action="add-line">＋ Add line</button>' : ""}
            </div>
            <div class="scroller"><table class="review-table">
              <thead><tr><th scope="col">SKU</th><th scope="col">Description</th><th scope="col">Qty</th><th scope="col">Unit price (₹)</th><th scope="col">Line total (₹)</th>
              ${canEdit ? '<th scope="col"><span class="sr-only">Remove</span></th>' : ""}</tr></thead>
              <tbody id="line-rows">${lineRows(f.line_items, canEdit)}</tbody>
            </table></div>
          </section>
          <p class="alert error" data-error role="alert"></p>
          ${canEdit ? `<div class="form-actions"><button type="submit" class="button secondary" value="save">Save changes</button>
            <button type="submit" class="button primary" value="submit">${order.status === "REJECTED" ? "Resubmit for approval" : "Submit for approval"}</button>
          </div>` : ""}
        </form>
      </div>
      <aside class="stack" aria-label="Checks and activity">
        <section class="panel inset">
          <h2 class="section-title">Total check</h2>
          <div id="total-check">${totals(order, order.checks)}</div>
        </section>
        ${order.can_decide ? `<section class="panel inset"><h2 class="section-title">Finance decision</h2>
          <div class="form-actions"><button type="button" class="button secondary" data-open="reject-dialog">Reject</button>
          <button type="button" class="button primary" data-open="approve-dialog">Approve</button></div></section>` : ""}
        ${lockedSelf ? '<p class="alert info">Another approver must decide this purchase order.</p>' : ""}
        <section class="panel inset">
          <h2 class="section-title">Original document</h2>
          <p class="small file-name">${esc(order.file_name)}</p>
          <p class="small muted">${order.extraction_method === "text_layer" ? "Extraction method · PDF text layer" : "Extraction method · Manual entry"}</p>
        </section>
        <section class="panel inset">
          <h2 class="section-title">Action history</h2>
          <ol class="timeline">${order.history.map(entry => `<li>
            <strong>${actionLabels[entry.action]}</strong><p>${esc(entry.actor)}</p>
            <time datetime="${esc(entry.occurred_at)}" class="muted small">${dateTime.format(new Date(entry.occurred_at))} IST</time>
            ${entry.remark ? `<p>${esc(entry.remark)}</p>` : ""}
          </li>`).join("")}</ol>
        </section>
      </aside>
    </div>
    ${order.can_decide ? decisionDialog(false) + decisionDialog(true) : ""}
  `, state.scope);
  showFields(order.checks.errors);
}

function decisionDialog(approve) {
  const action = approve ? "approve" : "reject";
  const label = approve ? "Approve" : "Reject";
  return `<dialog class="dialog" id="${action}-dialog" aria-labelledby="${action}-title">
    <form id="${action}-form">
      <h2 id="${action}-title">${label} purchase order</h2>
      <p class="muted">${approve ? "Approval locks the order and records your decision in its history." : "The creator will see your reason and can revise the same order."}</p>
      ${approve ? "" : '<label class="label">Rejection reason<textarea class="input" name="reason" rows="4" maxlength="1000" required></textarea></label>'}
      <p class="alert error" data-error role="alert"></p>
      <div class="form-actions"><button class="button secondary" data-close type="button">Cancel</button>
      <button class="button ${approve ? "primary" : "danger"}" type="submit">${label}</button></div>
    </form>
  </dialog>`;
}

function showFields(errors = {}) {
  const form = document.querySelector("#review-form");
  for (const field of form?.querySelectorAll("[data-key]") ?? []) {
    const message = errors[field.dataset.key] ?? "";
    field.setAttribute("aria-invalid", String(Boolean(message)));
    document.getElementById("error-" + field.dataset.key).textContent = message;
  }
}

function readFields(form) {
  const header = Object.fromEntries(["po_number", "po_date", "vendor_name", "document_total"]
    .map(key => [key, form.querySelector('[data-key="' + key + '"]').value]));
  const items = Array.from(form.querySelectorAll("[data-row]"), row =>
    Object.fromEntries(Array.from(row.querySelectorAll("[data-key]"), field => [field.dataset.key.split(".")[2], field.value])));
  return { ...header, line_items: items };
}

function showError(form, message) {
  const node = form.querySelector("[data-error]");
  if (node) node.textContent = message;
}

function busy(form, value) {
  for (const button of form.querySelectorAll("button")) button.disabled = value;
  form.setAttribute("aria-busy", String(value));
}

async function runForm(form, action) {
  showError(form, "");
  busy(form, true);
  try { await action(); }
  catch (error) { showError(form, error.message); }
  finally { busy(form, false); }
}

async function loadScreen() {
  if (!state.user) return;
  const sequence = ++state.sequence;
  const path = location.hash.slice(1) || "/" + homeScope();
  const detailRoute = /^\/orders\/([0-9a-f-]{36})\/(mine|queue)$/.exec(path);
  const scope = detailRoute ? activeScope() : path === "/queue" && hasRole("approver") ? "queue" : homeScope();
  if (state.scope !== scope) {
    state.search = "";
    state.filter = "";
  }
  state.scope = scope;
  shell('<p role="status">Loading purchase orders…</p>', scope);
  try {
    if (detailRoute) {
      const { order } = await api(apiPath(detailRoute[1]));
      if (state.user && sequence === state.sequence) renderOrder(order);
    } else {
      const { orders } = await api("/api/orders?scope=" + scope);
      if (!state.user || sequence !== state.sequence) return;
      state.orders = orders;
      renderList();
    }
  } catch (error) {
    if (!state.user || sequence !== state.sequence) return;
    shell(`<div class="stack"><h1>Purchase orders</h1><p class="alert error" role="alert">${esc(error.message)}</p>
      <div><a class="button secondary" href="#/${scope}">Back to orders</a> <button class="button secondary" type="button" data-action="reload">Retry</button></div></div>`, scope);
  }
}

root.addEventListener("submit", async event => {
  const form = event.target;
  event.preventDefault();
  if (form.id === "sign-in") {
    await runForm(form, async () => {
      const data = Object.fromEntries(new FormData(form));
      ({ user: state.user } = await api("/api/sign-in", { method: "POST", data }));
      state.search = state.filter = "";
      const validRoute = /^#\/orders\/[0-9a-f-]{36}\/(mine|queue)$/.test(location.hash);
      if (validRoute) loadScreen();
      else go("/" + homeScope());
    });
  } else if (form.id === "upload-form") {
    await runForm(form, async () => {
      const file = form.elements.file.files[0];
      if (!file || !/\.pdf$/i.test(file.name)) throw new Error("Choose one PDF file.");
      if (file.size > 5 * 1024 * 1024) throw new Error("Choose a PDF of 5 MB or less.");
      const button = form.querySelector('button[type="submit"]');
      button.textContent = "Reading PDF…";
      try {
        const { order } = await api("/api/orders", { method: "POST", file });
        go("/orders/" + order.id + "/mine");
        notify("PDF uploaded. Review the draft.");
      } finally { button.textContent = "Read PDF"; }
    });
  } else if (form.id === "review-form" && state.order?.can_edit) {
    const submit = event.submitter?.value === "submit";
    await runForm(form, async () => {
      const order = state.order;
      const data = { version: order.version, fields: readFields(form) };
      showFields();
      try {
        const result = await api(apiPath(order.id) + (submit ? "/submit" : ""), { method: submit ? "POST" : "PATCH", data });
        renderOrder(result.order);
        notify(submit ? "Sent to the finance queue." : "Changes saved.");
      } catch (error) {
        showFields(error.data?.fields);
        const checks = error.data?.checks;
        if (checks) document.querySelector("#total-check").innerHTML = totals({ document_total_paise: checks.document_total_paise }, checks);
        form.querySelector('[aria-invalid="true"]')?.focus();
        throw error;
      }
    });
  } else if (form.id === "approve-form" || form.id === "reject-form") {
    await runForm(form, async () => {
      const approve = form.id === "approve-form";
      const { version, id } = state.order;
      const data = { version, reason: form.elements.reason?.value };
      await api(apiPath(id) + (approve ? "/approve" : "/reject"), { method: "POST", data });
      go("/queue");
      notify(approve ? "Purchase order approved." : "Purchase order rejected.");
    });
  }
});

root.addEventListener("click", async event => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.open) {
    document.getElementById(button.dataset.open).showModal();
  } else if (button.hasAttribute("data-close")) {
    button.closest("dialog").close();
  } else if (button.dataset.filter) {
    setFilter(state.filter === button.dataset.filter ? "" : button.dataset.filter);
  } else if (button.dataset.action === "reload") {
    loadScreen();
  } else if (button.dataset.action === "sign-out") {
    button.disabled = true;
    try {
      await api("/api/sign-out", { method: "POST" });
      state.user = state.order = null;
      state.orders = [];
      history.replaceState(null, "", "/");
      renderLogin();
    } catch (error) { notify(error.message); }
    finally { button.disabled = false; }
  } else if (button.dataset.action === "add-line" || button.dataset.remove != null) {
    const form = document.querySelector("#review-form");
    const rows = readFields(form).line_items;
    if (button.dataset.remove != null) rows.splice(Number(button.dataset.remove), 1);
    else {
      if (rows.length >= 200) return notify("Use 200 line items or fewer.");
      rows.push({});
    }
    document.querySelector("#line-rows").innerHTML = lineRows(rows, true);
    if (button.dataset.action === "add-line") document.getElementById("field-line_items." + (rows.length - 1) + ".sku").focus();
  }
});

function setFilter(filter) {
  state.filter = filter;
  document.querySelector("#status-filter").value = filter;
  for (const button of root.querySelectorAll("[data-filter]")) button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
  renderRows();
}

root.addEventListener("input", event => {
  if (event.target.id === "po-search") {
    state.search = event.target.value;
    renderRows();
  }
});
root.addEventListener("change", event => {
  if (event.target.id === "status-filter") setFilter(event.target.value);
});
window.addEventListener("hashchange", loadScreen);

(async () => {
  try {
    ({ user: state.user } = await api("/api/me"));
    loadScreen();
  } catch (error) {
    renderLogin(error.status === 401 ? "" : error.message);
  }
})();
