/** Auth: scrypt password hashing, DB-backed sessions, role guards, audit log. */
import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { get, run } from "./db.js";

export interface SessionUser {
  id: number;
  name: string;
  email: string;
  role: "ADMIN" | "STAFF" | "CUSTOMER";
  store_id: number | null;
}

// ── Passwords ───────────────────────────────────────────────────────
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

// ── Sessions (opaque token in cookie, sha256 of token in DB) ───────
const COOKIE = "bocco_session";
const SESSION_DAYS = 14;

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 'YYYY-MM-DD HH:MM:SS' UTC — matches the format Postgres's to_char(now(),...) produces, so lexical comparison works. */
function sqlTimestamp(d: Date): string {
  return d.toISOString().replace("T", " ").slice(0, 19);
}

export async function createSession(res: ServerResponse, userId: number): Promise<void> {
  const token = randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  await run("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)", tokenHash(token), userId, sqlTimestamp(expires));
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`,
  );
}

export async function destroySession(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const token = readCookie(req);
  if (token) await run("DELETE FROM sessions WHERE token_hash = ?", tokenHash(token));
  res.setHeader("Set-Cookie", `${COOKIE}=; Path=/; HttpOnly; Max-Age=0`);
}

function readCookie(req: IncomingMessage): string | null {
  const header = req.headers.cookie ?? "";
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === COOKIE) return rest.join("=");
  }
  return null;
}

export async function currentUser(req: IncomingMessage): Promise<SessionUser | null> {
  const token = readCookie(req);
  if (!token) return null;
  const row = await get(
    `SELECT u.id, u.name, u.email, u.role, u.store_id FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`,
    tokenHash(token),
    sqlTimestamp(new Date()),
  );
  if (!row) return null;
  return row as unknown as SessionUser;
}

/** Staff and admin can enter the OS; only admin passes adminOnly. */
export async function requireOs(req: IncomingMessage, res: ServerResponse, adminOnly = false): Promise<SessionUser | null> {
  const user = await currentUser(req);
  if (!user || user.role === "CUSTOMER") {
    res.writeHead(303, { Location: "/os/login" });
    res.end();
    return null;
  }
  if (adminOnly && user.role !== "ADMIN") {
    res.writeHead(403, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>403</h1><p>Admin access required. <a href='/os'>Back to dashboard</a></p>");
    return null;
  }
  return user;
}

export async function requireCustomer(req: IncomingMessage, res: ServerResponse): Promise<SessionUser | null> {
  const user = await currentUser(req);
  if (!user) {
    res.writeHead(303, { Location: "/account/login" });
    res.end();
    return null;
  }
  return user;
}

// ── Audit log — every write action is attributed to a user ID ─────
export async function audit(userId: number | null, action: string, entity = "", detail = ""): Promise<void> {
  await run("INSERT INTO audit_log (user_id, action, entity, detail) VALUES (?, ?, ?, ?)", userId, action, entity, detail.slice(0, 2000));
}
