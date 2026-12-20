// Sets up the demo account, or ends every demo visit that is in progress.
// Each "Try the demo" click already starts from a fresh copy of the sample bar, so this is only
// needed once, to create the account, or to clear out visits by hand.
//   node scripts/reset-demo.mjs
//   In Docker: docker compose exec bar-stock node scripts/reset-demo.mjs
// The demo account has no usable password: visitors use the "Try the demo" button on the sign-in page.
// Run it while the server is stopped, or restart the server afterwards, to also release open demo files.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openAuthDb, createUser, findUser } from '../auth.mjs';
import { args, authDbFile, demoDir } from './common.mjs';

const options = args();
const username = String(options.username || process.env.BAR_DEMO_USERNAME || 'demo').toLowerCase();

const auth = await openAuthDb(authDbFile);
let user = findUser(auth, username);
if (user && user.role !== 'demo') {
  process.stderr.write(`"${username}" is a ${user.role} account, not the demo account. Nothing was changed.\n`);
  process.exit(1);
}
if (!user) {
  createUser(auth, { username, password: crypto.randomBytes(24).toString('base64url'), role: 'demo' });
  user = findUser(auth, username);
  process.stdout.write(`Created the demo account "${username}".\n`);
}
const signedOut = auth.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id).changes;
auth.close();

let removed = 0;
try {
  for (const name of fs.readdirSync(demoDir)) {
    if (!/^[0-9a-f]{32}\.db(-wal|-shm)?$/.test(name)) continue;
    fs.rmSync(path.join(demoDir, name), { force: true });
    if (name.endsWith('.db')) removed++;
  }
} catch { /* no demo visits yet */ }
process.stdout.write(`Demo ready. ${signedOut} demo visit(s) signed out, ${removed} demo database(s) removed. Each new visit starts from a fresh sample bar.\n`);
