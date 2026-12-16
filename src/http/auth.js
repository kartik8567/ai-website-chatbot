// Admin authentication: users with bcrypt password hashes, opaque session tokens in an httpOnly,
// SameSite=Strict cookie. Only a SHA-256 of the token is stored, so a database leak can't be replayed
// as live sessions. Mutating admin requests must also come from the app's own origin (CSRF defence in depth).

import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";

export const COOKIE = "chatbot_admin";
const BCRYPT_ROUNDS = 12;

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export function hashPassword(password) {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

// A real hash to compare against when the email is unknown, so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10);

export async function verifyLogin(db, email, password) {
  const { rows } = await db.query("SELECT id, email, name, role, password_hash FROM users WHERE lower(email) = lower($1)", [email]);
  const user = rows[0];
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  return ok && user ? { id: user.id, email: user.email, name: user.name, role: user.role } : null;
}

export async function createSession(db, userId, { ttlHours, ip, userAgent }) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
  await db.query(
    "INSERT INTO admin_sessions (token_hash, user_id, expires_at, ip, user_agent) VALUES ($1, $2, $3, $4, $5)",
    [sha256(token), userId, expiresAt, ip || null, (userAgent || "").slice(0, 300)],
  );
  await db.query("UPDATE users SET last_login_at = now() WHERE id = $1", [userId]);
  return { token, expiresAt };
}

export async function destroySession(db, token) {
  if (token) await db.query("DELETE FROM admin_sessions WHERE token_hash = $1", [sha256(token)]);
}

export function readCookie(req, name = COOKIE) {
  const header = req.get("cookie") || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return "";
}

export function cookieOptions(env, expires) {
  return { httpOnly: true, secure: env.COOKIE_SECURE, sameSite: "strict", path: "/", ...(expires ? { expires } : {}) };
}

/** Loads req.user from the session cookie; 401 if missing or expired. */
export function requireAdmin(db) {
  return async (req, res, next) => {
    const token = readCookie(req);
    if (!token) return res.status(401).json({ error: "Not signed in" });
    const { rows } = await db.query(
      `SELECT u.id, u.email, u.name, u.role FROM admin_sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [sha256(token)],
    );
    if (!rows[0]) return res.status(401).json({ error: "Session expired" });
    req.user = rows[0];
    next();
  };
}

/** Rejects cross-site state-changing requests (in addition to the SameSite=Strict cookie). */
export function sameOriginWrites(env) {
  const own = new URL(env.PUBLIC_BASE_URL).origin;
  return (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    const origin = req.get("origin");
    if (origin && origin !== own && !(env.NODE_ENV !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
      return res.status(403).json({ error: "Cross-site request blocked" });
    }
    if (!req.is("application/json")) return res.status(415).json({ error: "Use application/json" });
    next();
  };
}

export async function purgeExpiredSessions(db) {
  const { rowCount } = await db.query("DELETE FROM admin_sessions WHERE expires_at < now()");
  return rowCount;
}
