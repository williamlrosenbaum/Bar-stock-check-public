// Accounts, sessions, login limits and chat caps for the hosted version.
// Everything lives in its own SQLite file (data/auth.db), separate from the inventory databases,
// so the agent's read-only SQL tool can never see password hashes or sessions.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ROLES = ['owner', 'staff', 'demo'];
export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,31}$/;
export const MIN_PASSWORD_LENGTH = 10;
export const SESSION_COOKIE = 'bsc_session';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltText, hashText] = parts;
  const expected = Buffer.from(hashText, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltText, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(actual, expected);
}

// A fixed hash to compare against when the username does not exist, so a wrong username
// takes as long as a wrong password.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 200) return 'Use at most 200 characters.';
  return null;
}

export function normalizeUsername(username) {
  return String(username || '').trim().toLowerCase();
}

export async function openAuthDb(file) {
  const { DatabaseSync } = await import('node:sqlite');
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, role TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL, last_login_at TEXT);
    CREATE TABLE IF NOT EXISTS sessions (id_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, ip TEXT);
    CREATE TABLE IF NOT EXISTS chat_usage (day TEXT NOT NULL, subject TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, subject));
  `);
  return db;
}

export function createUser(db, { username, password, role }) {
  const name = normalizeUsername(username);
  if (!USERNAME_PATTERN.test(name)) throw new Error('Usernames are 2 to 32 characters: lowercase letters, numbers, dot, dash or underscore.');
  if (!ROLES.includes(role)) throw new Error(`Role must be one of ${ROLES.join(', ')}.`);
  const problem = validatePassword(password);
  if (problem) throw new Error(problem);
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(name)) throw new Error(`The username "${name}" is already taken.`);
  const result = db.prepare('INSERT INTO users (username, role, password_hash, created_at) VALUES (?, ?, ?, ?)').run(name, role, hashPassword(password), new Date().toISOString());
  return { id: Number(result.lastInsertRowid), username: name, role };
}

export function setPassword(db, userId, password) {
  const problem = validatePassword(password);
  if (problem) throw new Error(problem);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function listUsers(db) {
  return db.prepare('SELECT id, username, role, created_at AS createdAt, last_login_at AS lastLoginAt FROM users ORDER BY role, username').all();
}

export function findUser(db, username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(normalizeUsername(username)) || null;
}

export function checkLogin(db, username, password) {
  const user = findUser(db, username);
  const ok = verifyPassword(String(password || ''), user ? user.password_hash : DUMMY_HASH);
  return ok && user && user.role !== 'demo' ? user : null; // the demo account signs in with its own button
}

// ----- Sessions: the cookie holds a random token plus an HMAC; the database keeps only a hash of the token.
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');

export function sessionManager(db, secret, { hours = 168, demoHours = 2 } = {}) {
  if (!secret || String(secret).length < 32) throw new Error('SESSION_SECRET must be set to a random value of at least 32 characters (try: openssl rand -hex 32).');
  const sign = token => crypto.createHmac('sha256', secret).update(token).digest('base64url');
  return {
    create(user, ip) {
      const token = crypto.randomBytes(32).toString('base64url');
      const now = Date.now();
      const life = (user.role === 'demo' ? demoHours : hours) * 3600 * 1000;
      db.prepare('INSERT INTO sessions (id_hash, user_id, created_at, expires_at, ip) VALUES (?, ?, ?, ?, ?)').run(sha256(token), user.id, new Date(now).toISOString(), new Date(now + life).toISOString(), ip || null);
      db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(new Date(now).toISOString(), user.id);
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date(now).toISOString());
      return { cookieValue: `${token}.${sign(token)}`, maxAge: Math.floor(life / 1000), sessionId: sha256(token) };
    },
    read(cookieValue) {
      const [token, mac] = String(cookieValue || '').split('.');
      if (!token || !mac) return null;
      const expected = Buffer.from(sign(token));
      const given = Buffer.from(mac);
      if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
      const row = db.prepare(`SELECT s.id_hash, s.expires_at, u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`).get(sha256(token));
      if (!row || row.expires_at < new Date().toISOString()) return null;
      return { sessionId: row.id_hash, user: { id: row.id, username: row.username, role: row.role } };
    },
    destroy(sessionId) {
      db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(sessionId);
    }
  };
}

export function parseCookies(header) {
  const cookies = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

export function sessionCookie(value, { maxAge, secure }) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

// ----- Login attempt limits (in memory; a restart clears them).
export function loginLimiter({ perIp = 5, perUser = 10, windowMs = 15 * 60 * 1000 } = {}) {
  const failures = new Map();
  const recent = key => {
    const cutoff = Date.now() - windowMs;
    const list = (failures.get(key) || []).filter(time => time > cutoff);
    if (list.length) failures.set(key, list); else failures.delete(key);
    return list;
  };
  const retryAfter = list => Math.max(1, Math.ceil((list[0] + windowMs - Date.now()) / 1000));
  return {
    // Returns seconds to wait, or 0 when an attempt is allowed.
    blocked(ip, username) {
      const byIp = recent(`ip:${ip}`);
      if (byIp.length >= perIp) return retryAfter(byIp);
      const byUser = username ? recent(`user:${username}`) : [];
      if (byUser.length >= perUser) return retryAfter(byUser);
      return 0;
    },
    fail(ip, username) {
      for (const key of [`ip:${ip}`, username ? `user:${username}` : null]) {
        if (key) failures.set(key, [...recent(key), Date.now()]);
      }
    }
  };
}

// ----- Daily chat caps. A "day" is the server's local date, so set TZ to the bar's time zone.
export function localDay(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function chatUsage(db) {
  const get = db.prepare('SELECT count FROM chat_usage WHERE day = ? AND subject = ?');
  const bump = db.prepare('INSERT INTO chat_usage (day, subject, count) VALUES (?, ?, 1) ON CONFLICT(day, subject) DO UPDATE SET count = count + 1');
  return {
    count: (subject, day = localDay()) => get.get(day, subject)?.count || 0,
    add(subjects, day = localDay()) {
      db.exec('BEGIN');
      try { for (const subject of subjects) bump.run(day, subject); db.exec('COMMIT'); }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  };
}
