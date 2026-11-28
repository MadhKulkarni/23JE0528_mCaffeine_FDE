import html from "../ui/index.html";
import style from "../ui/style.css";
import script from "../ui/app.js";
import submissionPdf from "../23JE0528_PEP_Brands_Submission.pdf";
import { account, authenticate, signin, signout } from "./auth.js";
import { assertSameOrigin, HttpError, json, logError } from "./http.js";
import { decideOrder, editOrder, getOrder, listOrders, originalPdf, uploadOrder } from "./orders.js";

const assets = new Map([
  ["/", [html, "text/html; charset=utf-8"]],
  ["/style.css", [style, "text/css; charset=utf-8"]],
  ["/app.js", [script, "text/javascript; charset=utf-8"]],
]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "connect-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'";
const idPattern = /^\/api\/orders\/([0-9a-f-]{36})(?:\/(submit|approve|reject|pdf))?$/;

async function health(env, requestId) {
  try {
    await env.DB.prepare("SELECT 1 FROM purchase_orders LIMIT 1").first();
    return json({ status: "ok", database: "reachable" });
  } catch (error) {
    logError(requestId, "database_health", error);
    return json({ status: "unavailable", database: "unreachable" }, 503);
  }
}

async function route(request, env, requestId) {
  const { pathname, searchParams } = new URL(request.url);
  const method = request.method;
  if (method === "GET" && pathname === "/health") return health(env, requestId);
  if ((method === "GET" || method === "HEAD") && pathname === "/submission.pdf") {
    return new Response(method === "HEAD" ? null : submissionPdf, { headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": 'attachment; filename="23JE0528_PEP_Brands_Submission.pdf"',
      "Cache-Control": "no-cache",
    } });
  }
  if ((method === "GET" || method === "HEAD") && assets.has(pathname)) {
    const [body, contentType] = assets.get(pathname);
    return new Response(method === "HEAD" ? null : body, { headers: {
      "Content-Type": contentType,
      "Content-Security-Policy": csp,
      "Cache-Control": "no-cache",
    } });
  }
  if (!pathname.startsWith("/api/")) {
    return new Response("Page not found.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }

  if (pathname === "/api/sign-in" && method === "POST") {
    assertSameOrigin(request);
    return signin(request, env);
  }
  const { user, hash } = await authenticate(request, env);
  assertSameOrigin(request);
  if (method === "POST" && pathname === "/api/sign-out") return signout(request, env, hash);
  if (method === "GET" && pathname === "/api/me") return json({ user: account(user) });
  if (method === "GET" && pathname === "/api/orders") {
    return listOrders(env.DB, user, searchParams.get("scope") ?? (user.roles.includes("creator") ? "mine" : "queue"));
  }
  if (method === "POST" && pathname === "/api/orders") return uploadOrder(request, env, user, requestId);

  const match = idPattern.exec(pathname);
  if (match) {
    const [, id, action] = match;
    if (method === "GET" && !action) return getOrder(env.DB, user, id);
    if (method === "GET" && action === "pdf") return originalPdf(env, user, id);
    if (method === "PATCH" && !action) return editOrder(request, env.DB, user, id, false);
    if (method === "POST" && action === "submit") return editOrder(request, env.DB, user, id, true);
    if (method === "POST" && (action === "approve" || action === "reject")) {
      return decideOrder(request, env.DB, user, id, action === "approve");
    }
  }
  throw new HttpError(404, "That action could not be found.");
}

export default {
  async fetch(request, env) {
    const requestId = crypto.randomUUID();
    let response;
    try {
      response = await route(request, env, requestId);
    } catch (error) {
      if (error instanceof HttpError) {
        response = json({ message: error.message, ...error.details }, error.status);
      } else {
        logError(requestId, "request_failed", error, { method: request.method });
        response = json({ message: "Something went wrong. Try again in a moment.", request_id: requestId }, 500);
      }
    }
    response.headers.set("X-Request-Id", requestId);
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "same-origin");
    return response;
  },
};
