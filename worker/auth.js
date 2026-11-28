import { compare } from "bcryptjs";
import { clean } from "./po.js";
import { HttpError, json, readJson } from "./http.js";

const USERS = new Map([
  ["creator1", { username: "creator1", roles: ["creator"], secret: "CREATOR1_PASSWORD_HASH" }],
  ["creator2", { username: "creator2", roles: ["creator"], secret: "CREATOR2_PASSWORD_HASH" }],
  ["approver1", { username: "approver1", roles: ["approver"], secret: "APPROVER1_PASSWORD_HASH" }],
  ["lead1", { username: "lead1", roles: ["creator", "approver"], secret: "LEAD1_PASSWORD_HASH" }],
]);
const DURATION = 8 * 60 * 60;
const COOKIE_NAME = "pep_po_session";
const secondsNow = () => Math.floor(Date.now() / 1000);

export function account(user) {
  return { username: user.username, roles: user.roles };
}

async function digest(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

function sessionHash(env, token) {
  return digest(env.SESSION_GENERATION ? env.SESSION_GENERATION + ":" + token : token);
}

function cookie(request, value, maxAge) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return COOKIE_NAME + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" + maxAge + secure;
}

function sessionToken(request) {
  return request.headers.get("Cookie")?.match(/(?:^|;\s*)pep_po_session=([a-f0-9-]{73})(?:;|$)/)?.[1];
}

async function limitAttempts(request, db, now) {
  const window = 300;
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const bucket = await digest(ip + ":" + Math.floor(now / window));
  const [result] = await db.batch([
    db.prepare("INSERT INTO login_attempts(bucket, attempts, expires_at) VALUES (?, 1, ?) "
      + "ON CONFLICT(bucket) DO UPDATE SET attempts = attempts + 1 RETURNING attempts")
      .bind(bucket, now + window),
    db.prepare("DELETE FROM login_attempts WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
  ]);
  if (result.results[0].attempts > 35) throw new HttpError(429, "Too many sign-in attempts. Try again in a few minutes.");
}

export async function signin(request, env) {
  const input = await readJson(request, 4096);
  const user = USERS.get(clean(input.username, 80).toLowerCase());
  const password = typeof input.password === "string" ? input.password : "";
  const now = secondsNow();
  const hash = env[(user ?? USERS.get("creator1")).secret];
  if (!hash) throw new HttpError(503, "Sign-in is temporarily unavailable.");
  await limitAttempts(request, env.DB, now);
  if (!password || new TextEncoder().encode(password).length > 72
    || !(await compare(password, hash)) || !user) {
    throw new HttpError(401, "The username or password is incorrect.");
  }
  const value = crypto.randomUUID() + "-" + crypto.randomUUID();
  const previous = sessionToken(request);
  const insert = env.DB.prepare("INSERT INTO sessions(token_hash, username, expires_at) VALUES (?, ?, ?)")
    .bind(await sessionHash(env, value), user.username, now + DURATION);
  if (previous) {
    await env.DB.batch([env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sessionHash(env, previous)), insert]);
  } else {
    await insert.run();
  }
  return json({ user: account(user) }, 200, { "Set-Cookie": cookie(request, value, DURATION) });
}

export async function authenticate(request, env) {
  const token = sessionToken(request);
  if (!token) throw new HttpError(401, "Sign in to continue.");
  const hash = await sessionHash(env, token);
  const session = await env.DB.prepare("SELECT username FROM sessions WHERE token_hash = ? AND expires_at > ?")
    .bind(hash, secondsNow()).first();
  const user = session && USERS.get(session.username);
  if (!user) throw new HttpError(401, "Your session expired. Sign in again.");
  return { user, hash };
}

export async function signout(request, env, hash) {
  await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(hash).run();
  return json({ signed_out: true }, 200, { "Set-Cookie": cookie(request, "", 0) });
}
