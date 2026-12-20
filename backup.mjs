// Makes consistent copies of the SQLite databases while the server keeps running.
// A plain file copy of a WAL database can miss recent changes; VACUUM INTO cannot.
//   node backup.mjs                      -> data/backups/inventory-YYYY-MM-DD.db and auth-YYYY-MM-DD.db
//   BAR_BACKUP_KEEP=14 node backup.mjs   -> keep the newest 14 copies of each (default 30)
// Demo visits are not backed up: each one is a throwaway copy of the sample bar.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const dbFile = process.env.BAR_INVENTORY_DB || path.join(ROOT, 'data', 'inventory.db');
const authFile = process.env.BAR_AUTH_DB || path.join(path.dirname(dbFile), 'auth.db');
const dir = process.env.BAR_BACKUP_DIR || path.join(path.dirname(dbFile), 'backups');
const keep = Math.max(1, Number(process.env.BAR_BACKUP_KEEP) || 30);

if (!fs.existsSync(dbFile)) {
  process.stderr.write(`No database at ${dbFile}\n`);
  process.exit(1);
}
const { DatabaseSync } = await import('node:sqlite');
fs.mkdirSync(dir, { recursive: true });
const day = new Date().toISOString().slice(0, 10);
for (const [name, file] of [['inventory', dbFile], ['auth', authFile]]) {
  if (!fs.existsSync(file)) continue;
  const target = path.join(dir, `${name}-${day}.db`);
  fs.rmSync(target, { force: true }); // VACUUM INTO refuses to overwrite; a second run the same day replaces it
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(target);
  } finally {
    db.close();
  }
  const pattern = new RegExp(`^${name}-\\d{4}-\\d{2}-\\d{2}\\.db$`);
  const old = fs.readdirSync(dir).filter(file => pattern.test(file)).sort().reverse().slice(keep);
  for (const file of old) fs.rmSync(path.join(dir, file));
  process.stdout.write(`Backup saved: ${target}${old.length ? ` (removed ${old.length} old)` : ''}\n`);
}
