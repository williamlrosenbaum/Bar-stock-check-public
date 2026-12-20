// Creates an account. Run it on the server; there is no sign-up page.
//   node scripts/create-user.mjs --role owner --username will
//   node scripts/create-user.mjs --role staff --username jordan
//   echo 'a-long-password' | node scripts/create-user.mjs --role owner --username will --password-stdin
// In Docker: docker compose exec -it bar-stock node scripts/create-user.mjs --role owner --username will
// To reset a forgotten password, add --reset (the account's sessions are signed out).
import { openAuthDb, createUser, findUser, setPassword, ROLES, MIN_PASSWORD_LENGTH } from '../auth.mjs';
import { args, readPassword, authDbFile } from './common.mjs';

const options = args();
const role = String(options.role || '').toLowerCase();
const username = String(options.username || '').trim().toLowerCase();
if (!username || (!options.reset && !ROLES.includes(role))) {
  process.stderr.write(`Usage: node scripts/create-user.mjs --role ${ROLES.join('|')} --username <name> [--reset] [--password-stdin]\n`);
  process.exit(1);
}
if (role === 'demo') {
  process.stderr.write('The demo account is created by: node scripts/reset-demo.mjs\n');
  process.exit(1);
}

const db = await openAuthDb(authDbFile);
try {
  const password = await readPassword(`Password for ${username} (at least ${MIN_PASSWORD_LENGTH} characters): `, Boolean(options['password-stdin']));
  if (!options['password-stdin'] && process.stdin.isTTY) {
    const again = await readPassword('Type it again: ');
    if (again !== password) throw new Error('The passwords did not match. Nothing was changed.');
  }
  if (options.reset) {
    const user = findUser(db, username);
    if (!user) throw new Error(`No account named "${username}".`);
    setPassword(db, user.id, password);
    process.stdout.write(`Password reset for ${user.username} (${user.role}). Their sessions were signed out.\n`);
  } else {
    const user = createUser(db, { username, password, role });
    process.stdout.write(`Created ${user.role} account "${user.username}". Sign in at the site's /login page.\n`);
  }
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
} finally {
  db.close();
}
