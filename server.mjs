// Local server for the Bar Stock Check agent app.
// - Serves the website from this folder (127.0.0.1 by default; set BAR_INVENTORY_HOST to change).
// - Stores inventory in a local SQLite database file (Node's built-in node:sqlite, no install needed).
// - Relays chat to Claude. The API key stays here, in the server's environment; the browser never sees it.
// - Every page and API route needs a signed-in account, except the login page, its files and /api/health.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TOOLS, ADMIN_TOOLS } from './agent/tools.mjs';
import {
  openAuthDb, sessionManager, loginLimiter, chatUsage, checkLogin, createUser, setPassword, listUsers,
  normalizeUsername, parseCookies, sessionCookie, SESSION_COOKIE
} from './auth.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
// Policy files ship inside the app (agent-grounding/). The older lab layout kept them one folder up.
const GROUNDING_DIR = fs.existsSync(path.join(ROOT, 'agent-grounding'))
  ? path.join(ROOT, 'agent-grounding')
  : path.resolve(ROOT, '..', 'agent-grounding');
const STORAGE_KEY_PATTERN = /^bar-stock-check-[a-z0-9-]{1,80}$/;
const HISTORY_PER_KEY = 50;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const POLICY_TOPICS = {
  'inventory-procedures': '01-inventory-procedures.md',
  'locations-and-transfers': '02-locations-and-transfers.md',
  'stock-thresholds-and-status-rules': '03-stock-thresholds-and-status-rules.md',
  'manager-faq': '04-manager-faq.md'
};
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
};
// Folders and files the website never needs; never serve them.
const PRIVATE_PATHS = ['data', 'node_modules', '.codex', '.git', '.github', 'agent', 'agent-grounding', 'scripts', 'package.json', 'package-lock.json', '.env', '.env.example'];

async function loadSqlite() {
  try {
    return (await import('node:sqlite')).DatabaseSync;
  } catch {
    throw new Error(`This app needs Node.js 22.13 or newer for its built-in SQLite database (you have ${process.version}). Install the current LTS from https://nodejs.org and try again.`);
  }
}

// Azure App Service sets WEBSITE_SITE_NAME. There the app must listen on every interface, and the
// database lives on /home, a network share where SQLite's WAL mode is unreliable.
const ON_AZURE = Boolean(process.env.WEBSITE_SITE_NAME);
const ESCALATION_CONTACTS = ['general_manager', 'inventory_manager', 'manager_on_duty'];
const ESCALATION_REASONS = ['missing_information', 'conflicting_information', 'out_of_scope', 'storage_problem', 'limit_reached', 'other'];
const OVERSIGHT_EVENTS = ['approved', 'rejected', 'changes_requested', 'undone', 'blocked'];
const JOURNAL_MODES = ['WAL', 'DELETE', 'TRUNCATE', 'PERSIST'];

export async function openDatabase(file, journalMode = process.env.BAR_INVENTORY_JOURNAL || (ON_AZURE ? 'DELETE' : 'WAL')) {
  const DatabaseSync = await loadSqlite();
  const journal = String(journalMode).toUpperCase();
  if (!JOURNAL_MODES.includes(journal)) throw new Error(`BAR_INVENTORY_JOURNAL must be one of ${JOURNAL_MODES.join(', ')}.`);
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = ${journal};
    CREATE TABLE IF NOT EXISTS storage (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS storage_history (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, value TEXT NOT NULL, saved_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS escalations (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, contact TEXT NOT NULL, reason TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', resolved_at TEXT, resolution TEXT);
  `);
  return db;
}

async function defaultClaudeClient() {
  if (!process.env.ANTHROPIC_API_KEY) return { client: null, reason: 'ANTHROPIC_API_KEY is not set' };
  try {
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    return { client: new Anthropic(), Anthropic };
  } catch {
    return { client: null, reason: 'the @anthropic-ai/sdk package is not installed (run npm install)' };
  }
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('too large'), { status: 413 })); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function sendJson(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

// Only plain user/assistant turns from our own page are relayed to Claude.
function validMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 400) return false;
  if (messages[0].role !== 'user') return false;
  return messages.every(message => message && (message.role === 'user' || message.role === 'assistant') &&
    (typeof message.content === 'string' || Array.isArray(message.content)));
}

// "https://homeserver.example.ts.net/, http://x:8080" -> ['https://homeserver.example.ts.net', 'http://x:8080'].
// An origin is scheme + host + port only, so paths and trailing slashes are dropped.
export function parseOrigins(value) {
  if (!value) return [];
  return String(value).split(',').map(item => item.trim()).filter(Boolean).map(item => {
    let url;
    try { url = new URL(item); } catch { throw new Error(`BAR_INVENTORY_ALLOWED_ORIGINS has an invalid address: ${item}`); }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`BAR_INVENTORY_ALLOWED_ORIGINS must use http or https: ${item}`);
    return url.origin;
  });
}

// BAR_INVENTORY_PORT wins; PORT is the variable hosts such as Azure App Service set.
function envPort() {
  for (const value of [process.env.BAR_INVENTORY_PORT, process.env.PORT]) {
    if (value !== undefined && value !== '' && Number.isFinite(Number(value))) return Number(value);
  }
  return 4173;
}

const envNumber = (name, fallback) => {
  const value = Number(process.env[name]);
  return process.env[name] !== undefined && process.env[name] !== '' && Number.isFinite(value) && value >= 0 ? value : fallback;
};
const envOn = (name, fallback) => {
  const value = String(process.env[name] ?? '').trim().toLowerCase();
  return value === '' ? fallback : !['off', 'false', '0', 'no'].includes(value);
};

// Static files the site may serve. Anything else (server code, docs, scripts, data) is never sent.
const PUBLIC_EXTENSIONS = new Set(['.html', '.js', '.css', '.xlsx', '.png', '.svg', '.ico']);
// Served without a login: the login page and its own files.
const LOGIN_ASSETS = new Set(['login.html', 'login.css', 'login.js']);
// A chat request that only carries tool results continues the last message. This many may follow one
// message before the next request is counted as a new message (the page itself stops at 40).
const MAX_STEPS_PER_MESSAGE = 40;

export async function startServer({
  port = envPort(),
  host = process.env.BAR_INVENTORY_HOST || (ON_AZURE ? '0.0.0.0' : '127.0.0.1'),
  dbFile = process.env.BAR_INVENTORY_DB || path.join(ROOT, 'data', 'inventory.db'),
  // Each demo visit gets its own throwaway copy of the sample bar in this folder.
  demoDir = process.env.BAR_DEMO_DIR || path.join(path.dirname(dbFile), 'demo-visits'),
  maxDemoVisits = envNumber('BAR_DEMO_MAX_VISITS', 50),
  authDbFile = process.env.BAR_AUTH_DB || path.join(path.dirname(dbFile), 'auth.db'),
  sessionSecret = process.env.SESSION_SECRET,
  cookieSecure = envOn('BAR_COOKIE_SECURE', true),
  sessionHours = envNumber('BAR_SESSION_HOURS', 168),
  demoSessionHours = envNumber('BAR_DEMO_SESSION_HOURS', 2),
  demoLogin = envOn('BAR_DEMO_LOGIN', true),
  // The header that carries the visitor's real address. Cloudflare Tunnel sends CF-Connecting-IP.
  // Set it to an empty value when the server is reached directly, so the socket address is used.
  clientIpHeader = (process.env.BAR_CLIENT_IP_HEADER ?? 'cf-connecting-ip').trim().toLowerCase(),
  chatLimits = {
    demo: envNumber('BAR_CHAT_DAILY_DEMO', 30),
    user: envNumber('BAR_CHAT_DAILY_USER', 200),
    total: envNumber('BAR_CHAT_DAILY_TOTAL', 1000)
  },
  claude, // optional { client, Anthropic } override, used by tests
  model = process.env.BAR_AGENT_MODEL || 'claude-haiku-5-5',
  effort = process.env.BAR_AGENT_EFFORT || 'low',
  admin = envOn('BAR_AGENT_ADMIN', true),
  // Page addresses allowed to log in and save, such as https://bar.example.com. Comma separated.
  extraOrigins = parseOrigins(process.env.BAR_INVENTORY_ALLOWED_ORIGINS),
  silent = Boolean(process.env.BAR_INVENTORY_SILENT_WEB)
} = {}) {
  const authDb = await openAuthDb(authDbFile);
  const sessions = sessionManager(authDb, sessionSecret, { hours: sessionHours, demoHours: demoSessionHours });
  const limiter = loginLimiter();
  const usage = chatUsage(authDb);
  const stepsBySession = new Map();

  // Two separate inventories: the real one, and a sample one that only the demo account sees.
  async function openWorkspace(file) {
    const db = await openDatabase(file);
    let readOnlyDb = null;
    return {
      file,
      db,
      readOnly: () => (readOnlyDb ||= new (db.constructor)(file, { readOnly: true })),
      close: () => { readOnlyDb?.close(); db.close(); },
      putStorage: db.prepare('INSERT INTO storage (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'),
      addHistory: db.prepare('INSERT INTO storage_history (key, value, saved_at) VALUES (?, ?, ?)'),
      trimHistory: db.prepare('DELETE FROM storage_history WHERE key = ? AND id NOT IN (SELECT id FROM storage_history WHERE key = ? ORDER BY id DESC LIMIT ?)'),
      audit(kind, detail) {
        try { db.prepare('INSERT INTO audit_log (at, kind, detail) VALUES (?, ?, ?)').run(new Date().toISOString(), kind, JSON.stringify(detail).slice(0, 20000)); } catch { /* audit is best effort */ }
      }
    };
  }
  const workspaces = { main: await openWorkspace(dbFile) };

  // ----- Demo visits. Every "Try the demo" click starts a new session with an empty database of its own,
  // which the page fills with the sample bar. Nothing one visitor changes is seen by anyone else, and the
  // file is deleted when the visit is signed out, expires, or the oldest visits are pruned.
  const demoVisits = new Map(); // session id -> workspace
  const demoFile = sessionId => path.join(demoDir, `${sessionId.slice(0, 32)}.db`);
  function dropDemoVisit(sessionId) {
    demoVisits.get(sessionId)?.close();
    demoVisits.delete(sessionId);
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(demoFile(sessionId) + suffix, { force: true });
  }
  function pruneDemoVisits() {
    const live = authDb.prepare("SELECT s.id_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.role = 'demo' AND s.expires_at >= ? ORDER BY s.created_at DESC").all(new Date().toISOString()).map(row => row.id_hash);
    for (const old of live.slice(Math.max(1, maxDemoVisits))) sessions.destroy(old); // keep the newest visits only
    const keep = new Set(live.slice(0, Math.max(1, maxDemoVisits)).map(id => id.slice(0, 32)));
    for (const id of [...demoVisits.keys()]) if (!keep.has(id.slice(0, 32))) dropDemoVisit(id);
    let names = [];
    try { names = fs.readdirSync(demoDir); } catch { /* no visits yet */ }
    for (const name of names) {
      const match = name.match(/^([0-9a-f]{32})\.db(-wal|-shm)?$/);
      if (match && !keep.has(match[1])) fs.rmSync(path.join(demoDir, name), { force: true });
    }
  }
  async function demoWorkspace(sessionId) {
    if (!demoVisits.has(sessionId)) demoVisits.set(sessionId, await openWorkspace(demoFile(sessionId)));
    return demoVisits.get(sessionId);
  }
  pruneDemoVisits();
  const workspaceFor = async session => (session.user.role === 'demo' ? demoWorkspace(session.sessionId) : workspaces.main);

  // Two fixed setups: standard (the original constrained agent) and admin. The page picks one per
  // conversation and starts a new conversation when it switches, so each prompt prefix stays stable.
  const basePrompt = await fsp.readFile(path.join(ROOT, 'agent', 'system-prompt.md'), 'utf8');
  const adminPrompt = await fsp.readFile(path.join(ROOT, 'agent', 'admin-prompt.md'), 'utf8');
  const setups = {
    standard: { system: basePrompt, tools: TOOLS },
    admin: { system: basePrompt + adminPrompt, tools: [...TOOLS, ...ADMIN_TOOLS] }
  };
  const adminAllowed = user => admin && user.role === 'owner';
  const pickMode = (user, requested) => (requested === 'admin' && adminAllowed(user) ? 'admin' : 'standard');
  const { client, Anthropic, reason } = claude || await defaultClaudeClient();

  let actualPort = port;
  const allowedOrigins = () => new Set([`http://127.0.0.1:${actualPort}`, `http://localhost:${actualPort}`, ...extraOrigins]);
  const clientIp = request => {
    const forwarded = clientIpHeader ? String(request.headers[clientIpHeader] || '').split(',')[0].trim() : '';
    return forwarded || request.socket.remoteAddress || 'unknown';
  };
  const currentSession = request => sessions.read(parseCookies(request.headers.cookie)[SESSION_COOKIE]);
  const demoUser = () => authDb.prepare("SELECT id, username, role FROM users WHERE role = 'demo' ORDER BY id LIMIT 1").get() || null;

  function originAllowed(request) {
    // Browsers send Origin on every POST, PUT and DELETE. Only accept changes from this site's own pages.
    const origin = request.headers.origin;
    if (origin !== undefined) return allowedOrigins().has(origin);
    const site = request.headers['sec-fetch-site'];
    return !site || site === 'same-origin';
  }

  function startSession(response, user, request) {
    const { cookieValue, maxAge, sessionId } = sessions.create(user, clientIp(request));
    response.setHeader('Set-Cookie', sessionCookie(cookieValue, { maxAge, secure: cookieSecure }));
    return sessionId;
  }

  async function readJson(request) {
    try { return JSON.parse(await readBody(request) || '{}'); } catch { return undefined; }
  }

  async function handleAuth(request, response, route) {
    if (route === 'POST /api/login') {
      const body = await readJson(request);
      if (!body) return sendJson(response, 400, { ok: false, code: 'invalid_json' });
      const ip = clientIp(request);
      const username = normalizeUsername(body.username);
      const wait = limiter.blocked(ip, username);
      if (wait) return sendJson(response, 429, { ok: false, code: 'too_many_attempts', retryAfter: wait, message: `Too many failed sign-ins. Try again in ${Math.ceil(wait / 60)} minutes.` });
      const user = checkLogin(authDb, username, body.password);
      if (!user) {
        limiter.fail(ip, username);
        workspaces.main.audit('login_failed', { username: username.slice(0, 40), ip });
        return sendJson(response, 401, { ok: false, code: 'bad_login', message: 'That username and password do not match.' });
      }
      startSession(response, user, request);
      workspaces.main.audit('login', { user: user.username, ip });
      return sendJson(response, 200, { ok: true, user: { username: user.username, role: user.role } });
    }
    if (route === 'POST /api/login/demo') {
      const user = demoLogin ? demoUser() : null;
      if (!user) return sendJson(response, 404, { ok: false, code: 'demo_unavailable', message: 'The demo is not available right now.' });
      pruneDemoVisits();
      const sessionId = startSession(response, user, request);
      (await demoWorkspace(sessionId)).audit('login', { user: user.username, ip: clientIp(request) });
      return sendJson(response, 200, { ok: true, user: { username: user.username, role: user.role } });
    }
    if (route === 'GET /api/login/options') {
      return sendJson(response, 200, { ok: true, demo: Boolean(demoLogin && demoUser()) });
    }
    return null;
  }

  async function handleUsers(request, response, url, session) {
    if (session.user.role !== 'owner') return sendJson(response, 403, { ok: false, code: 'owner_only' });
    if (url.pathname === '/api/users' && request.method === 'GET') return sendJson(response, 200, { ok: true, users: listUsers(authDb) });
    if (url.pathname === '/api/users' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return sendJson(response, 400, { ok: false, code: 'invalid_json' });
      // Owners add staff from the page. Other owners and the demo account are created on the server.
      try {
        const user = createUser(authDb, { username: body.username, password: body.password, role: 'staff' });
        workspaces.main.audit('user_added', { by: session.user.username, user: user.username, role: user.role });
        return sendJson(response, 200, { ok: true, user });
      } catch (error) { return sendJson(response, 400, { ok: false, code: 'invalid_user', message: error.message }); }
    }
    const match = url.pathname.match(/^\/api\/users\/(\d+)(\/password)?$/);
    if (!match) return sendJson(response, 404, { ok: false, code: 'not_found' });
    const target = authDb.prepare('SELECT id, username, role FROM users WHERE id = ?').get(Number(match[1]));
    if (!target) return sendJson(response, 404, { ok: false, code: 'user_not_found' });
    const editable = target.role === 'staff' || target.id === session.user.id;
    if (match[2] && request.method === 'POST') {
      if (!editable) return sendJson(response, 403, { ok: false, code: 'not_editable', message: 'Change other owners and the demo account on the server.' });
      const body = await readJson(request);
      try { setPassword(authDb, target.id, body?.password); }
      catch (error) { return sendJson(response, 400, { ok: false, code: 'invalid_password', message: error.message }); }
      workspaces.main.audit('password_changed', { by: session.user.username, user: target.username });
      if (target.id === session.user.id) startSession(response, target, request); // keep the owner signed in
      return sendJson(response, 200, { ok: true });
    }
    if (!match[2] && request.method === 'DELETE') {
      if (target.role !== 'staff') return sendJson(response, 403, { ok: false, code: 'not_editable', message: 'Only staff accounts can be removed here.' });
      authDb.prepare('DELETE FROM users WHERE id = ?').run(target.id);
      workspaces.main.audit('user_removed', { by: session.user.username, user: target.username });
      return sendJson(response, 200, { ok: true });
    }
    return sendJson(response, 404, { ok: false, code: 'not_found' });
  }

  async function handleApi(request, response, url) {
    const route = `${request.method} ${url.pathname}`;
    if (route === 'GET /api/health') return sendJson(response, 200, { ok: true });
    if (request.method !== 'GET' && !originAllowed(request)) return sendJson(response, 403, { ok: false, code: 'forbidden_origin', message: 'This address is not allowed to sign in or save. Add it to BAR_INVENTORY_ALLOWED_ORIGINS.' });

    const authResult = await handleAuth(request, response, route);
    if (authResult !== null) return authResult;

    const session = currentSession(request);
    if (!session) return sendJson(response, 401, { ok: false, code: 'login_required', message: 'Your session ended. Sign in again.' });
    const { user } = session;
    const ws = await workspaceFor(session);

    if (route === 'POST /api/logout') {
      sessions.destroy(session.sessionId);
      stepsBySession.delete(session.sessionId);
      if (user.role === 'demo') dropDemoVisit(session.sessionId);
      response.setHeader('Set-Cookie', sessionCookie('', { maxAge: 0, secure: cookieSecure }));
      return sendJson(response, 200, { ok: true });
    }
    if (route === 'GET /api/session') {
      return sendJson(response, 200, { ok: true, user: { username: user.username, role: user.role }, chat: chatAllowance(user, request) });
    }
    if (url.pathname === '/api/users' || url.pathname.startsWith('/api/users/')) return handleUsers(request, response, url, session);

    if (route === 'GET /api/status') {
      const adminReason = !admin ? 'Admin mode is turned off on this server (BAR_AGENT_ADMIN=off).' : user.role !== 'owner' ? 'Admin mode is only for the owner account.' : null;
      return sendJson(response, 200, { ok: true, storage: 'sqlite', agent: { enabled: Boolean(client), model, adminAvailable: adminAllowed(user), adminReason, defaultMode: adminAllowed(user) ? 'admin' : 'standard', reason: client ? null : reason } });
    }
    if (route === 'GET /api/storage') {
      const items = {};
      for (const row of ws.db.prepare('SELECT key, value FROM storage').all()) items[row.key] = row.value;
      return sendJson(response, 200, { ok: true, items });
    }
    const storageMatch = url.pathname.match(/^\/api\/storage\/([^/]+)$/);
    if (storageMatch && request.method === 'PUT') {
      const key = decodeURIComponent(storageMatch[1]);
      if (!STORAGE_KEY_PATTERN.test(key)) return sendJson(response, 400, { ok: false, code: 'invalid_key' });
      const value = await readBody(request);
      try { JSON.parse(value); } catch { return sendJson(response, 400, { ok: false, code: 'invalid_json' }); }
      const now = new Date().toISOString();
      ws.db.exec('BEGIN');
      try {
        ws.putStorage.run(key, value, now);
        ws.addHistory.run(key, value, now);
        ws.trimHistory.run(key, key, HISTORY_PER_KEY);
        ws.db.exec('COMMIT');
      } catch (error) {
        ws.db.exec('ROLLBACK');
        throw error;
      }
      return sendJson(response, 200, { ok: true, savedAt: now });
    }
    if (route === 'GET /api/notes') {
      return sendJson(response, 200, { ok: true, notes: ws.db.prepare('SELECT id, text, created_at AS createdAt FROM notes ORDER BY id').all() });
    }
    if (route === 'POST /api/notes') {
      const text = (await readJson(request))?.text;
      if (typeof text !== 'string' || !text.trim() || text.length > 500) return sendJson(response, 400, { ok: false, code: 'invalid_note' });
      const result = ws.db.prepare('INSERT INTO notes (text, created_at) VALUES (?, ?)').run(text.trim(), new Date().toISOString());
      ws.audit('note_saved', { id: Number(result.lastInsertRowid), text: text.trim(), user: user.username });
      return sendJson(response, 200, { ok: true, id: Number(result.lastInsertRowid) });
    }
    const noteMatch = url.pathname.match(/^\/api\/notes\/(\d+)$/);
    if (noteMatch && request.method === 'DELETE') {
      const result = ws.db.prepare('DELETE FROM notes WHERE id = ?').run(Number(noteMatch[1]));
      ws.audit('note_deleted', { id: Number(noteMatch[1]), user: user.username });
      return sendJson(response, result.changes ? 200 : 404, result.changes ? { ok: true } : { ok: false, code: 'note_not_found' });
    }
    const policyMatch = url.pathname.match(/^\/api\/policy\/([a-z-]+)$/);
    if (policyMatch && request.method === 'GET') {
      const file = POLICY_TOPICS[policyMatch[1]];
      if (!file) return sendJson(response, 404, { ok: false, code: 'unknown_topic' });
      try { return sendJson(response, 200, { ok: true, topic: policyMatch[1], text: await fsp.readFile(path.join(GROUNDING_DIR, file), 'utf8') }); }
      catch { return sendJson(response, 404, { ok: false, code: 'policy_unavailable' }); }
    }
    if (route === 'POST /api/sql') return handleSql(request, response, ws);
    // Human oversight (Iteration 5): escalations the agent raises, and approval decisions made in the page.
    if (route === 'GET /api/escalations') {
      const open = url.searchParams.get('status') !== 'all';
      const rows = ws.db.prepare(`SELECT id, created_at AS createdAt, contact, reason, summary, status, resolved_at AS resolvedAt, resolution FROM escalations ${open ? "WHERE status = 'open'" : ''} ORDER BY id DESC LIMIT 100`).all();
      return sendJson(response, 200, { ok: true, escalations: rows });
    }
    if (route === 'POST /api/escalations') {
      const body = await readJson(request);
      if (!body) return sendJson(response, 400, { ok: false, code: 'invalid_json' });
      const { contact, reason: why, summary } = body;
      if (!ESCALATION_CONTACTS.includes(contact) || !ESCALATION_REASONS.includes(why) || typeof summary !== 'string' || !summary.trim() || summary.length > 1000) return sendJson(response, 400, { ok: false, code: 'invalid_escalation' });
      const result = ws.db.prepare('INSERT INTO escalations (created_at, contact, reason, summary) VALUES (?, ?, ?, ?)').run(new Date().toISOString(), contact, why, summary.trim());
      ws.audit('escalation', { id: Number(result.lastInsertRowid), contact, reason: why, summary: summary.trim(), user: user.username });
      return sendJson(response, 200, { ok: true, id: Number(result.lastInsertRowid) });
    }
    const resolveMatch = url.pathname.match(/^\/api\/escalations\/(\d+)\/resolve$/);
    if (resolveMatch && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return sendJson(response, 400, { ok: false, code: 'invalid_json' });
      const note = typeof body.resolution === 'string' ? body.resolution.trim().slice(0, 500) : '';
      const result = ws.db.prepare("UPDATE escalations SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ? AND status = 'open'").run(new Date().toISOString(), note || null, Number(resolveMatch[1]));
      if (!result.changes) return sendJson(response, 404, { ok: false, code: 'escalation_not_open' });
      ws.audit('escalation_resolved', { id: Number(resolveMatch[1]), resolution: note || null, user: user.username });
      return sendJson(response, 200, { ok: true });
    }
    if (route === 'POST /api/oversight') {
      // The page records each human decision (approve, reject, request changes, undo) and each blocked request.
      const body = await readJson(request);
      if (!body) return sendJson(response, 400, { ok: false, code: 'invalid_json' });
      if (!OVERSIGHT_EVENTS.includes(body.event)) return sendJson(response, 400, { ok: false, code: 'invalid_event' });
      ws.audit(`oversight_${body.event}`, { user: user.username, detail: body.detail ?? null });
      return sendJson(response, 200, { ok: true });
    }
    if (route === 'POST /api/admin/wipe') {
      // Owner in Admin mode only (the page asks for Approve first). Inventory itself is cleared by the page's own save.
      const body = await readJson(request);
      if (!body) return sendJson(response, 400, { ok: false, code: 'invalid_json' });
      if (pickMode(user, body.mode) !== 'admin') return sendJson(response, 403, { ok: false, code: 'admin_off' });
      ws.db.exec('DELETE FROM notes; DELETE FROM storage_history; DELETE FROM audit_log; DELETE FROM escalations;');
      ws.audit('wipe', { scope: 'everything', user: user.username });
      return sendJson(response, 200, { ok: true, cleared: ['notes', 'storage_history', 'audit_log', 'escalations'] });
    }
    if (route === 'POST /api/chat') return handleChat(request, response, session, ws);
    return sendJson(response, 404, { ok: false, code: 'not_found' });
  }

  // Daily caps: per account (per visitor address for the shared demo account) and for the whole site.
  function chatSubjects(user, request) {
    return {
      own: user.role === 'demo' ? `demo-ip:${clientIp(request)}` : `user:${user.id}`,
      ownLimit: user.role === 'demo' ? chatLimits.demo : chatLimits.user
    };
  }
  function chatAllowance(user, request) {
    const { own, ownLimit } = chatSubjects(user, request);
    return { used: usage.count(own), limit: ownLimit, siteFull: usage.count('total') >= chatLimits.total };
  }

  async function handleChat(request, response, session, ws) {
    const { user } = session;
    if (!client) return sendJson(response, 503, { ok: false, code: 'agent_unavailable', message: `The AI agent is off because ${reason}.` });
    const body = await readJson(request);
    if (!body) return sendJson(response, 400, { ok: false, code: 'invalid_json' });
    const { messages, mode } = body;
    const setup = setups[pickMode(user, mode)];
    if (!validMessages(messages)) return sendJson(response, 400, { ok: false, code: 'invalid_messages' });

    const last = messages.at(-1);
    // A new typed message counts against the caps. Tool results continue that message, up to a limit.
    const steps = stepsBySession.get(session.sessionId);
    const continuing = Array.isArray(last.content) && steps !== undefined && steps < MAX_STEPS_PER_MESSAGE;
    if (continuing) {
      stepsBySession.set(session.sessionId, steps + 1);
    } else {
      const { own, ownLimit } = chatSubjects(user, request);
      if (usage.count('total') >= chatLimits.total) {
        return sendJson(response, 429, { ok: false, code: 'chat_limit', message: 'The assistant has reached its daily limit for the whole site. It will be back tomorrow. Everything else in the app still works' });
      }
      if (usage.count(own) >= ownLimit) {
        return sendJson(response, 429, { ok: false, code: 'chat_limit', message: user.role === 'demo'
          ? `You have used all ${ownLimit} demo questions for today. Thanks for trying it! The pages still work, and the assistant resets tomorrow`
          : `You have used all ${ownLimit} assistant messages for today. The limit resets tomorrow, and the rest of the app still works` });
      }
      usage.add([own, 'total']);
      stepsBySession.set(session.sessionId, 0);
    }

    if (Array.isArray(last.content)) {
      const results = last.content.filter(block => block?.type === 'tool_result');
      if (results.length) ws.audit('tool_results', results.map(block => ({ id: block.tool_use_id, error: Boolean(block.is_error), content: block.content })));
    } else {
      ws.audit('user_message', { user: user.username, text: last.content });
    }

    try {
      const reply = await client.messages.create({
        model,
        max_tokens: 4096,
        output_config: { effort },
        cache_control: { type: 'ephemeral' },
        system: setup.system,
        tools: setup.tools,
        messages
      });
      const toolCalls = reply.content.filter(block => block.type === 'tool_use');
      if (toolCalls.length) ws.audit('tool_calls', toolCalls.map(block => ({ id: block.id, name: block.name, input: block.input })));
      ws.audit('usage', { model: reply.model, stop: reply.stop_reason, usage: reply.usage, user: user.username });
      return sendJson(response, 200, { ok: true, mode: pickMode(user, mode), message: { role: 'assistant', content: reply.content }, stopReason: reply.stop_reason });
    } catch (error) {
      const failure = classifyError(error, Anthropic);
      ws.audit('chat_error', failure);
      return sendJson(response, failure.status, { ok: false, ...failure });
    }
  }

  // One read-only SQL statement against the user's inventory database (both modes). The connection is
  // opened read-only, so even a write statement cannot change anything. Accounts live in another file.
  async function handleSql(request, response, ws) {
    const sql = (await readJson(request))?.sql;
    const statement = String(sql || '').trim().replace(/;\s*$/, '');
    if (!statement || statement.includes(';')) return sendJson(response, 400, { ok: false, code: 'one_statement_only', message: 'Send exactly one SQL statement.' });
    if (!/^(select|with)\b/i.test(statement) || /\b(attach|detach|load_extension|vacuum)\b/i.test(statement)) return sendJson(response, 400, { ok: false, code: 'select_only', message: 'Only SELECT (or WITH ... SELECT) queries are allowed.' });
    try {
      const rows = ws.readOnly().prepare(statement).all();
      const limited = rows.slice(0, 200);
      const full = JSON.stringify(limited), tooBig = full.length > 60000;
      const truncated = tooBig || rows.length > limited.length;
      ws.audit('sql_query', { sql: statement, rows: rows.length });
      return sendJson(response, 200, {
        ok: true, rowCount: rows.length, truncated,
        ...(tooBig ? { partialJson: full.slice(0, 60000) } : { rows: limited }),
        ...(truncated ? { note: 'Result was cut off (200 rows / 60 KB max). Narrow the query with WHERE, LIMIT or fewer columns.' } : {})
      });
    } catch (error) {
      return sendJson(response, 400, { ok: false, code: 'sql_error', message: String(error.message).slice(0, 300) });
    }
  }

  async function serveFile(request, response, relative) {
    const file = path.resolve(ROOT, relative);
    const inside = path.relative(ROOT, file);
    if (!file.startsWith(`${ROOT}${path.sep}`) || !PUBLIC_EXTENSIONS.has(path.extname(file)) ||
        PRIVATE_PATHS.some(name => inside === name || inside.startsWith(`${name}${path.sep}`))) {
      response.writeHead(404).end('Not found');
      return;
    }
    const data = await fsp.readFile(file);
    response.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.end(request.method === 'HEAD' ? undefined : data);
  }

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host || '127.0.0.1'}`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Referrer-Policy', 'same-origin');
    try {
      if (url.pathname.startsWith('/api/')) return await handleApi(request, response, url);
      if (request.method !== 'GET' && request.method !== 'HEAD') { response.writeHead(405, { Allow: 'GET, HEAD' }).end(); return; }

      let relative;
      try { relative = decodeURIComponent(url.pathname === '/' ? 'index.html' : url.pathname.slice(1)); }
      catch { response.writeHead(400).end('Invalid path'); return; }
      if (relative === 'login') relative = 'login.html';
      const session = currentSession(request);
      if (relative === 'login.html' && session) { response.writeHead(302, { Location: '/' }).end(); return; }
      if (!LOGIN_ASSETS.has(relative) && !session) {
        if (relative.endsWith('.html')) response.writeHead(302, { Location: '/login' }).end();
        else response.writeHead(401).end('Sign in first');
        return;
      }
      await serveFile(request, response, relative);
    } catch (error) {
      if (error?.status === 413) return sendJson(response, 413, { ok: false, code: 'too_large' });
      if (url.pathname.startsWith('/api/')) return sendJson(response, 500, { ok: false, code: 'server_error' });
      response.writeHead(404).end('Not found');
    }
  });

  await new Promise(resolve => server.listen(port, host, resolve));
  actualPort = server.address().port;
  if (!silent) {
    const users = authDb.prepare('SELECT COUNT(*) AS n FROM users WHERE role = ?').get('owner').n;
    process.stderr.write(`Inventory app available at http://${host === '0.0.0.0' ? 'localhost' : host}:${actualPort}/\n`);
    process.stderr.write(`Databases: ${dbFile} (inventory), ${authDbFile} (accounts), ${demoDir} (one per demo visit)\n`);
    if (extraOrigins.length) process.stderr.write(`Also accepting sign-ins and saves from: ${extraOrigins.join(', ')}\n`);
    if (!users) process.stderr.write('No owner account yet. Create one with: node scripts/create-user.mjs --role owner --username <name>\n');
    if (!cookieSecure) process.stderr.write('BAR_COOKIE_SECURE=off: session cookies work over plain http. Use this for local testing only.\n');
    process.stderr.write(client ? `AI agent: on (${model}; ${admin ? 'Admin mode available to the owner' : 'Standard mode only'})\n` : `AI agent: off, ${reason}. The chat falls back to the offline rules-based assistant.\n`);
  }
  return {
    port: actualPort,
    db: workspaces.main.db,
    authDb,
    demoDir,
    demoVisitCount: () => demoVisits.size,
    close: () => new Promise(resolve => server.close(() => { workspaces.main.close(); for (const ws of demoVisits.values()) ws.close(); authDb.close(); resolve(); }))
  };
}

function classifyError(error, Anthropic) {
  if (Anthropic) {
    if (error instanceof Anthropic.AuthenticationError) return { status: 502, code: 'agent_auth', message: 'The Claude API rejected the API key. Check ANTHROPIC_API_KEY.' };
    if (error instanceof Anthropic.RateLimitError) return { status: 503, code: 'agent_busy', message: 'The Claude API is rate limiting requests. Wait a moment and try again.' };
    if (error instanceof Anthropic.NotFoundError) return { status: 502, code: 'agent_model_unavailable', message: 'The Claude API could not find the configured model for this account. Check BAR_AGENT_MODEL.' };
    if (error instanceof Anthropic.BadRequestError) return { status: 502, code: 'agent_bad_request', message: String(error.message || 'The Claude API rejected the request.').slice(0, 500) };
    // APIConnectionError is a subclass of APIError in the TypeScript SDK, so check it first.
    if (error instanceof Anthropic.APIConnectionError) return { status: 503, code: 'agent_offline', message: 'Could not reach the Claude API. Check the internet connection.' };
    if (error instanceof Anthropic.APIError && error.status === 402) return { status: 502, code: 'agent_billing', message: 'The Claude API account has no available credit. Add credit in the Claude Console.' };
    if (error instanceof Anthropic.APIError) return { status: 502, code: 'agent_error', message: `The Claude API returned an error (${error.status ?? 'unknown'}).` };
  }
  return { status: 500, code: 'agent_error', message: 'The AI agent failed unexpectedly.' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.umask(0o077); // database files hold accounts and inventory: readable by the app's user only
  startServer().then(server => {
    // docker stop and Ctrl+C: close the database so SQLite checkpoints the WAL, then exit.
    let stopping = false;
    const stop = signal => {
      if (stopping) return;
      stopping = true;
      process.stderr.write(`${signal} received, closing the database.\n`);
      server.close().finally(() => process.exit(0));
      setTimeout(() => process.exit(0), 5000).unref();
    };
    process.on('SIGTERM', () => stop('SIGTERM'));
    process.on('SIGINT', () => stop('SIGINT'));
  }).catch(error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
