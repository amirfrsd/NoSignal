// For a lost password or lost authenticator: node src/reset-password.ts
import { join } from 'node:path';
import { Auth } from './auth.ts';
import { loadConfig } from './config.ts';
import { randomToken, Vault } from './crypto.ts';
import { Db } from './db.ts';

const config = loadConfig();
const db = new Db(join(config.dataDir, 'nosignal.db'));
const auth = new Auth(db, Vault.open(config.dataDir, config.masterKey), config);
const admin = db.get(`SELECT * FROM admins WHERE role = 'owner' LIMIT 1`);
if (!admin) {
  console.log('There is no admin account yet. Open the panel to create one.');
} else {
  const password = randomToken().slice(0, 20);
  await auth.setPassword(admin.id, password);
  db.run('UPDATE admins SET totp_secret = NULL, totp_last_step = 0 WHERE id = ?', admin.id);
  auth.log({ ip: 'server', headers: {} }, 'Password reset from the server', 'Two-factor turned off, all sessions signed out', admin.email);
  console.log(`Email:        ${admin.email}\nNew password: ${password}\n\nTwo-factor sign-in was turned off. Sign in, then change the password under Account.`);
}
db.close();
