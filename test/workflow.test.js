import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { hashSync } from "bcryptjs";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { makePdf } from "./pdf-fixture.js";

const usernameList = ["creator1", "creator2", "approver1", "lead1"];

test("the Worker guards workflow endpoints, keeps originals private and records decisions once", async t => {
  const password = crypto.randomUUID();
  const hash = hashSync(password, 4);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, scriptPath: "dist/server/index.js", compatibilityDate: "2026-04-01",
    bindings: {
      ...Object.fromEntries(usernameList.map(username => [username.toUpperCase() + "_PASSWORD_HASH", hash])),
      SESSION_GENERATION: crypto.randomUUID(),
    },
    d1Databases: ["DB"], r2Buckets: ["BUCKET"],
  }));
  t.after(() => mf.dispose());
  const database = await mf.getD1Database("DB");
  const migration = await readFile("drizzle/0001_purchase_orders.sql", "utf8");
  await database.batch(migration.trim().split("--> statement-breakpoint").map(part => database.prepare(part.trim())));

  async function request(path, options = {}) {
    const headers = new Headers(options.headers);
    const init = { method: options.method || "GET", headers };
    if (options.cookie) headers.set("Cookie", options.cookie);
    if (options.data !== undefined) {
      headers.set("Content-Type", "application/json");
      init.body = JSON.stringify(options.data);
    }
    if (options.pdf) {
      headers.set("Content-Type", "application/pdf");
      headers.set("X-File-Name", "order.pdf");
      init.body = options.pdf;
    }
    return mf.dispatchFetch("http://localhost" + path, init);
  }

  async function expect(path, code, options) {
    const res = await request(path, options);
    const data = await res.json();
    assert.equal(res.status, code, JSON.stringify(data));
    return data;
  }

  async function signIn(username) {
    const res = await request("/api/sign-in", { method: "POST", data: { username, password } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("Set-Cookie"), /HttpOnly; SameSite=Lax/);
    return res.headers.get("Set-Cookie").split(";")[0];
  }

  const save = (cookie, order, fields) => ({
    method: "PATCH", cookie, data: { version: order.version, fields },
  });
  const transition = (cookie, order, extra = {}) => ({
    method: "POST", cookie, data: { version: order.version, ...extra },
  });
  const upload = (cookie, pdf) => ({ method: "POST", cookie, pdf });
  const id = order => "/api/orders/" + order.id;

  await expect("/health", 200);
  await expect("/api/orders", 401);
  const previousToken = crypto.randomUUID() + "-" + crypto.randomUUID();
  const previousHash = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(previousToken))).toString("hex");
  await database.prepare("INSERT INTO sessions(token_hash, username, expires_at) VALUES (?, ?, ?)")
    .bind(previousHash, "creator1", Math.floor(Date.now() / 1000) + 3600).run();
  await expect("/api/me", 401, { cookie: "pep_po_session=" + previousToken });
  await expect("/api/sign-in", 401, { method: "POST", data: { username: "creator1", password: "incorrect" } });
  const [one, two, finance, lead] = await Promise.all(usernameList.map(signIn));

  await expect("/api/orders", 403, upload(finance, makePdf()));
  const poBytes = makePdf("FLOW-101", { total: "1,400.00" });
  const { order: draft } = await expect("/api/orders", 201, upload(one, poBytes));
  assert.equal(draft.status, "DRAFT");
  assert.equal(draft.checks.totals_match, false);
  assert.deepEqual((await expect("/api/orders?scope=mine", 200, { cookie: two })).orders, []);
  await expect(id(draft), 404, { cookie: two });
  await expect(id(draft) + "/pdf", 404, { cookie: two });
  await expect(id(draft), 404, { cookie: finance });
  await expect("/api/orders?scope=queue", 403, { cookie: one });
  await expect("/api/orders", 409, upload(two, makePdf("flow-101")));
  await expect(id(draft), 404, save(two, draft, draft.fields));
  await expect(id(draft), 403, save(finance, draft, draft.fields));
  await expect(id(draft) + "/submit", 422, transition(one, draft));
  const pdf = await request(id(draft) + "/pdf", { cookie: one });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get("Content-Type"), "application/pdf");
  assert.deepEqual(new Uint8Array(await pdf.arrayBuffer()), poBytes);

  const fields = { ...draft.fields, document_total: "1200" };
  const { order: submitted } = await expect(id(draft) + "/submit", 200, transition(one, draft, { fields }));
  await expect(id(draft), 409, save(one, submitted, fields));
  await expect(id(draft) + "/approve", 403, transition(one, submitted));
  assert.equal((await expect("/api/orders?scope=queue", 200, { cookie: finance })).orders[0].id, draft.id);
  await expect(id(draft) + "/reject", 422, transition(finance, submitted, { reason: "  " }));
  await expect(id(draft) + "/reject", 200, transition(finance, submitted, { reason: "Verify the packaging SKU." }));
  const { order: rejected } = await expect(id(draft), 200, { cookie: one });
  assert.equal(rejected.history[0].remark, "Verify the packaging SKU.");
  const { order: revised } = await expect(id(draft), 200, save(one, rejected, fields));
  await expect(id(draft) + "/submit", 409, transition(one, rejected));
  const { order: resubmitted } = await expect(id(draft) + "/submit", 200, transition(one, revised));
  const outcomes = await Promise.all([finance, lead].map(cookie =>
    request(id(draft) + "/approve", transition(cookie, resubmitted))));
  assert.deepEqual(outcomes.map(res => res.status).sort(), [200, 409]);

  const { order: finished } = await expect(id(draft), 200, { cookie: one });
  assert.equal(finished.status, "APPROVED");
  assert.deepEqual(finished.history.map(entry => entry.action), ["APPROVE", "RESUBMIT", "EDIT", "REJECT", "SUBMIT", "UPLOAD"]);
  assert.ok(finished.history.every(entry => entry.actor && !Number.isNaN(Date.parse(entry.occurred_at))));
  await expect(id(draft) + "/approve", 409, transition(finance, finished));
  await expect(id(draft), 409, save(one, finished, fields));
  await expect("/api/orders", 409, upload(two, makePdf("FLOW-101")));

  const { order: ownLead } = await expect("/api/orders", 201, upload(lead, makePdf("LEAD-33")));
  const { order: leadSubmitted } = await expect(id(ownLead) + "/submit", 200, transition(lead, ownLead));
  await expect(id(ownLead) + "/approve", 403, transition(lead, leadSubmitted));
  await expect(id(ownLead) + "/reject", 403, transition(lead, leadSubmitted, { reason: "Self decision" }));
  await expect(id(ownLead) + "/approve", 200, transition(finance, leadSubmitted));

  const { order: manual } = await expect("/api/orders", 201, upload(two, makePdf("", { readable: false })));
  assert.equal(manual.extraction_method, "manual");
  assert.equal(manual.checks.line_items_checked, false);
  assert.equal(manual.fields.po_number, "");
  const override = { po_number: "FLOW-101", po_date: "01/07/2026", vendor_name: "Example", document_total: "1000" };
  await expect(id(manual), 409, save(two, manual, override));
  await expect(id(manual) + "/submit", 200, transition(two, manual, { fields: { ...override, po_number: "MANUAL-1" } }));
  await expect("/api/orders", 422, upload(two, new Uint8Array([1, 2, 3])));
  await expect("/api/sign-out", 200, { method: "POST", cookie: one });
  await expect("/api/me", 401, { cookie: one });
});
