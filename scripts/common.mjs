// Shared helpers for the account scripts. They open the same files the server uses.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.umask(0o077); // new database files are readable by the app's user only

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const dbFile = process.env.BAR_INVENTORY_DB || path.join(ROOT, 'data', 'inventory.db');
export const demoDir = process.env.BAR_DEMO_DIR || path.join(path.dirname(dbFile), 'demo-visits');
export const authDbFile = process.env.BAR_AUTH_DB || path.join(path.dirname(dbFile), 'auth.db');

export function args(argv = process.argv.slice(2)) {
  const out = {};
  for (let index = 0; index < argv.length; index++) {
    const item = argv[index];
    if (!item.startsWith('--')) continue;
    const [key, inline] = item.slice(2).split('=');
    if (inline !== undefined) out[key] = inline;
    else if (argv[index + 1] && !argv[index + 1].startsWith('--')) out[key] = argv[++index];
    else out[key] = true;
  }
  return out;
}

// Reads a password without echoing it. With --password-stdin, reads the first line of piped input instead.
export async function readPassword(question, fromStdin) {
  if (fromStdin || !process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0];
  }
  return new Promise((resolve, reject) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = char => {
      if (char === '\u0003') { stdin.setRawMode(false); process.stdout.write('\n'); reject(new Error('Cancelled.')); return; }
      if (char === '\r' || char === '\n' || char === '\u0004') {
        stdin.setRawMode(false); stdin.pause(); stdin.off('data', onData); process.stdout.write('\n'); resolve(value); return;
      }
      if (char === '\u007f' || char === '\b') { value = value.slice(0, -1); return; }
      value += char;
    };
    stdin.on('data', onData);
  });
}
