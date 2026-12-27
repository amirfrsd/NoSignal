import { randomUUID } from 'node:crypto';
import type { ApnsClient } from './apns.ts';
import { countAudience, parseAudience } from './audience.ts';
import { MIN_PASSWORD, type Auth } from './auth.ts';
import type { Config, Environment } from './config.ts';
import { parseP12, parseP8, type CredentialScope } from './credentials.ts';
import { randomToken, sha256, type Vault } from './crypto.ts';
import type { Db, Row } from './db.ts';
import { badRequest, HttpError, notFound } from './errors.ts';
import type { Request, Router } from './http.ts';
import { type Access, accessTo, LEVELS, membersApi } from './members.ts';
import { buildPayload, MAX_PAYLOAD_BYTES, parseMessage } from './message.ts';
import { parseSchedule } from './public-api.ts';
import { deleteUser, deviceView, listDevices, listUsers, notificationView, PAGE_SIZE } from './queries.ts';
import type { Sender } from './sender.ts';
import { appStats } from './stats.ts';
import { validate, type Field, type Shape } from './validate.ts';

const EMAIL: Field = { type: 'string', required: true, max: 254, pattern: /^\s*[^\s@]+@[^\s@]+\s*$/, hint: 'Enter a valid email address.' };
const PASSWORD: Field = { type: 'string', required: true, max: 200 };
const NEW_PASSWORD: Field = { ...PASSWORD, min: MIN_PASSWORD };
const NAME: Field = { type: 'string', required: true, max: 80 };

export function adminApi(router: Router, deps: { db: Db; vault: Vault; auth: Auth; sender: Sender; apns: ApnsClient; config: Config; receiptUrl: string }) {
  const { db, vault, auth, sender, apns, config, receiptUrl } = deps;
  const body = async <T>(req: Request, shape: Shape) => validate<T>(await req.json(), shape);

  // ---- Signing in ----

  router.on('GET', '/api/status', (req) => {
    const admin = auth.current(req);
    return {
      needsSetup: auth.needsSetup(),
      admin: admin && { email: admin.email, twoFactor: !!admin.totp_secret, isOwner: admin.role === 'owner' },
      publicUrl: config.publicUrl.origin,
    };
  });
  router.on('POST', '/api/setup', async (req) => {
    await auth.setup(req, await body(req, { code: { type: 'string', required: true, max: 40 }, email: EMAIL, password: NEW_PASSWORD }));
    return { ok: true };
  });
  router.on('POST', '/api/login', async (req) => {
    await auth.login(req, await body(req, { email: EMAIL, password: PASSWORD, code: { type: 'string', max: 10 } }));
    return { ok: true };
  });
  router.on('POST', '/api/join', async (req) => {
    await auth.join(req, await body(req, { token: { type: 'string', required: true, max: 100 }, password: NEW_PASSWORD }));
    return { ok: true };
  });
  router.on('POST', '/api/logout', (req) => {
    auth.logout(req);
    return { ok: true };
  });

  /** Every route below this line needs a signed-in person. */
  const on = (method: string, path: string, handler: (req: Request, admin: Row) => unknown) =>
    router.on(method, path, (req) => handler(req, auth.require(req)));
  const onOwner = (method: string, path: string, handler: (req: Request, admin: Row) => unknown) =>
    router.on(method, path, (req) => handler(req, auth.requireOwner(req)));
  /** Loads the app from the address, and checks that the person may do this with it. */
  const onApp = (access: Access, method: string, path: string, handler: (req: Request, app: Row) => unknown) =>
    on(method, `/api/apps/:appId${path}`, (req, admin) => {
      const app = db.get('SELECT * FROM apps WHERE id = ?', req.params.appId);
      const has = app && accessTo(db, admin, app.id);
      // The same answer for a missing app and a hidden one, so nobody can probe for apps.
      if (!app || !has) throw notFound('App');
      if (LEVELS.indexOf(has) < LEVELS.indexOf(access)) throw new HttpError(403, 'not_allowed', 'Your account is not allowed to do that in this app.');
      return handler(req, { ...app, access: has });
    });
  membersApi({ db, auth, onOwner, body, email: EMAIL, publicUrl: config.publicUrl });

  // ---- Account ----

  on('POST', '/api/account/password', async (req, admin) => {
    const input = await body<{ current: string; next: string }>(req, { current: PASSWORD, next: NEW_PASSWORD });
    await auth.changePassword(req, admin, input.current, input.next);
    return { ok: true };
  });
  on('POST', '/api/account/two-factor/start', (_req, admin) => auth.startTotp(admin));
  on('POST', '/api/account/two-factor/enable', async (req, admin) => {
    await auth.enableTotp(req, admin, await body(req, {
      secret: { type: 'string', required: true, pattern: /^[A-Z2-7]{32}$/ }, code: { type: 'string', required: true, max: 10 }, password: PASSWORD,
    }));
    return { ok: true };
  });
  on('POST', '/api/account/two-factor/disable', async (req, admin) => {
    await auth.disableTotp(req, admin, (await body<{ password: string }>(req, { password: PASSWORD })).password);
    return { ok: true };
  });
  on('GET', '/api/account/activity', (_req, admin) => (admin.role === 'owner'
    ? db.all('SELECT id, at, action, detail, ip, who FROM activity ORDER BY id DESC LIMIT 100')
    : db.all('SELECT id, at, action, detail, ip, who FROM activity WHERE who = ? ORDER BY id DESC LIMIT 100', admin.email)));

  // ---- Apps ----

  const appView = (app: Row) => {
    const platform = db.get(`SELECT identifier FROM platforms WHERE app_id = ? AND platform = 'ios'`, app.id);
    return {
      id: app.id, name: app.name, access: app.access, publicKey: app.public_key, secretKeyHint: app.secret_key_hint,
      hasIdentitySecret: !!app.identity_secret, requireIdentity: !!app.require_identity, createdAt: app.created_at,
      ios: {
        bundleId: platform?.identifier ?? null,
        credentials: db.all(`SELECT id, environment, kind, meta, created_at FROM credentials WHERE app_id = ? AND platform = 'ios' ORDER BY environment`, app.id)
          .map((c) => ({ id: c.id, environment: c.environment, kind: c.kind, createdAt: c.created_at, ...JSON.parse(c.meta) })),
      },
      devices: db.get(`SELECT count(*) AS total, coalesce(sum(status = 'active' AND subscribed = 1), 0) AS reachable, count(DISTINCT user_id) AS users FROM devices WHERE app_id = ?`, app.id),
    };
  };

  on('GET', '/api/apps', (_req, admin) => db.all('SELECT * FROM apps ORDER BY name COLLATE NOCASE')
    .map((app) => ({ ...app, access: accessTo(db, admin, app.id) })).filter((app) => app.access).map(appView));
  onOwner('POST', '/api/apps', async (req) => {
    const { name } = await body<{ name: string }>(req, { name: NAME });
    const id = randomUUID();
    db.run('INSERT INTO apps (id, name, public_key, created_at) VALUES (?, ?, ?, ?)', id, name.trim(), randomToken('nsp_'), Date.now());
    auth.log(req, 'App created', name);
    return { id };
  });
  onApp('view', 'GET', '', (_req, app) => appView(app));
  onApp('manage', 'PATCH', '', async (req, app) => {
    const input = await body<{ name?: string; requireIdentity?: boolean }>(req, { name: { ...NAME, required: false, min: 1 }, requireIdentity: { type: 'boolean' } });
    if (input.name?.trim()) db.run('UPDATE apps SET name = ? WHERE id = ?', input.name.trim(), app.id);
    if (input.requireIdentity !== undefined) {
      if (input.requireIdentity && !app.identity_secret) throw badRequest('Create an identity secret first.');
      db.run('UPDATE apps SET require_identity = ? WHERE id = ?', input.requireIdentity ? 1 : 0, app.id);
      auth.log(req, `Identity verification turned ${input.requireIdentity ? 'on' : 'off'}`, app.name);
    }
    return { ok: true };
  });
  onApp('owner', 'DELETE', '', (req, app) => {
    for (const c of db.all('SELECT id FROM credentials WHERE app_id = ?', app.id)) apns.forget(c.id);
    db.run('DELETE FROM apps WHERE id = ?', app.id);
    auth.log(req, 'App deleted', app.name);
    return { ok: true };
  });

  // New keys are returned once. Only the public key can be read again later.
  onApp('manage', 'POST', '/keys/:kind', (req, app) => {
    let key: string;
    if (req.params.kind === 'public') {
      key = randomToken('nsp_');
      db.run('UPDATE apps SET public_key = ? WHERE id = ?', key, app.id);
    } else if (req.params.kind === 'secret') {
      key = randomToken('nss_');
      db.run('UPDATE apps SET secret_key_hash = ?, secret_key_hint = ? WHERE id = ?', sha256(key), key.slice(-4), app.id);
    } else if (req.params.kind === 'identity') {
      key = randomToken('nsi_');
      db.run('UPDATE apps SET identity_secret = ? WHERE id = ?', vault.encrypt(key, `identity:${app.id}`), app.id);
    } else {
      throw notFound('Key');
    }
    auth.log(req, `New ${req.params.kind} key`, app.name);
    return { key };
  });

  // ---- iOS settings ----

  onApp('manage', 'PUT', '/ios', async (req, app) => {
    const { bundleId } = await body<{ bundleId: string }>(req, {
      bundleId: { type: 'string', required: true, max: 155, pattern: /^\s*[A-Za-z0-9.-]+\s*$/, hint: 'A bundle ID looks like com.company.app.' },
    });
    db.run(`INSERT INTO platforms (app_id, platform, identifier) VALUES (?, 'ios', ?) ON CONFLICT DO UPDATE SET identifier = excluded.identifier`, app.id, bundleId.trim());
    // Apple ties a connection to the bundle IDs it knew at first use, so start new ones.
    for (const c of db.all('SELECT id FROM credentials WHERE app_id = ?', app.id)) apns.forget(c.id);
    return { ok: true };
  });

  onApp('manage', 'POST', '/ios/credentials', async (req, app) => {
    const input = await body<Record<string, any>>(req, {
      kind: { type: 'string', required: true, oneOf: ['p8', 'p12'] },
      file: { type: 'string', required: true, max: 200_000 },
      environment: { type: 'string', oneOf: ['sandbox', 'production', 'both'] },
      keyId: { type: 'string', max: 40 }, teamId: { type: 'string', max: 40 }, password: { type: 'string', max: 500 },
    });
    const file = Buffer.from(input.file, 'base64');
    const parsed = input.kind === 'p8'
      ? parseP8({ file, keyId: input.keyId ?? '', teamId: input.teamId ?? '', environment: (input.environment ?? 'both') as CredentialScope })
      : parseP12({ file, password: input.password ?? '' });

    const bundleId = db.get(`SELECT identifier FROM platforms WHERE app_id = ? AND platform = 'ios'`, app.id)?.identifier;
    if (parsed.meta.bundleId && bundleId && parsed.meta.bundleId !== bundleId) {
      throw badRequest(`This certificate is for ${parsed.meta.bundleId}, but this app's bundle ID is ${bundleId}.`);
    }
    const id = randomUUID();
    const replaced = db.tx(() => {
      const old = db.all(`SELECT id FROM credentials WHERE app_id = ? AND platform = 'ios' AND environment = ?`, app.id, parsed.environment);
      for (const c of old) db.run('DELETE FROM credentials WHERE id = ?', c.id);
      db.run(
        `INSERT INTO credentials (id, app_id, platform, environment, kind, meta, secret, created_at) VALUES (?, ?, 'ios', ?, ?, ?, ?, ?)`,
        id, app.id, parsed.environment, parsed.kind, JSON.stringify(parsed.meta), vault.encrypt(JSON.stringify(parsed.secret), `credential:${id}`), Date.now());
      if (!bundleId && parsed.meta.bundleId) db.run(`INSERT INTO platforms (app_id, platform, identifier) VALUES (?, 'ios', ?)`, app.id, parsed.meta.bundleId);
      return old;
    });
    for (const c of replaced) apns.forget(c.id);
    auth.log(req, `Apple ${parsed.kind} added`, `${app.name} (${parsed.environment})`);
    return { id };
  });

  onApp('manage', 'DELETE', '/ios/credentials/:credentialId', (req, app) => {
    if (!db.run('DELETE FROM credentials WHERE id = ? AND app_id = ?', req.params.credentialId, app.id)) throw notFound('Credential');
    apns.forget(req.params.credentialId);
    auth.log(req, 'Apple credential removed', app.name);
    return { ok: true };
  });

  /** Asks Apple about a made-up device: "bad device token" means the key itself was accepted. */
  onApp('manage', 'POST', '/ios/credentials/:credentialId/check', async (req, app) => {
    const row = db.get('SELECT * FROM credentials WHERE id = ? AND app_id = ?', req.params.credentialId, app.id);
    if (!row) throw notFound('Credential');
    const bundleId = db.get(`SELECT identifier FROM platforms WHERE app_id = ? AND platform = 'ios'`, app.id)?.identifier;
    if (!bundleId) throw badRequest('Save the bundle ID first.');
    const environments: Environment[] = row.environment === 'both' ? ['sandbox', 'production'] : [row.environment];
    return Promise.all(environments.map(async (environment) => {
      const response = await apns.send(sender.openCredential(row), environment, {
        token: '0'.repeat(64),
        headers: { 'apns-topic': bundleId, 'apns-push-type': 'background', 'apns-priority': '5' },
        body: '{"aps":{"content-available":1}}',
      });
      const ok = response.status === 200 || response.status === 410 || response.reason === 'BadDeviceToken';
      return { environment, ok, reason: ok ? null : response.reason };
    }));
  });

  // ---- Users and devices ----

  const page = (req: Request) => Math.min(Math.max(Number.parseInt(req.query.get('page') ?? '0', 10) || 0, 0), 100_000);
  const search = (req: Request) => (req.query.get('q') ?? '').trim().slice(0, 200);

  onApp('view', 'GET', '/users', (req, app) => ({ pageSize: PAGE_SIZE, ...listUsers(db, app.id, search(req), page(req)) }));
  onApp('manage', 'DELETE', '/users/:userId', (req, app) => {
    const deletedDevices = deleteUser(db, app.id, req.params.userId);
    auth.log(req, 'User deleted', `${app.name}: ${req.params.userId}`);
    return { deletedDevices };
  });
  onApp('view', 'GET', '/devices', (req, app) => ({ pageSize: PAGE_SIZE, ...listDevices(db, app.id, search(req), page(req), req.query.get('userId') ?? undefined) }));
  onApp('view', 'GET', '/devices/:deviceId', (req, app) => {
    const device = db.get('SELECT * FROM devices WHERE id = ? AND app_id = ?', req.params.deviceId, app.id);
    if (!device) throw notFound('Device');
    const recent = db.all(
      `SELECT d.id, d.state, d.reason, d.delivered_at AS deliveredAt, d.opened_at AS openedAt, n.id AS notificationId, n.scheduled_at AS at, n.message
       FROM deliveries d JOIN notifications n ON n.id = d.notification_id WHERE d.device_id = ? ORDER BY n.scheduled_at DESC LIMIT 20`, device.id);
    return { ...deviceView(device), recent: recent.map((r) => ({ ...r, message: JSON.parse(r.message) })) };
  });
  onApp('manage', 'DELETE', '/devices/:deviceId', (req, app) => {
    if (!db.run('DELETE FROM devices WHERE id = ? AND app_id = ?', req.params.deviceId, app.id)) throw notFound('Device');
    auth.log(req, 'Device deleted', app.name);
    return { ok: true };
  });
  onApp('view', 'GET', '/tags', (_req, app) => db.all(
    `SELECT t.key, t.value, count(*) AS devices FROM devices, json_each(devices.tags) t WHERE app_id = ? GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 200`, app.id));

  // ---- Statistics ----

  onApp('view', 'GET', '/stats', (req, app) => {
    const number = (name: string) => Number(req.query.get(name) ?? 0);
    const days = number('days');
    const offset = number('offset');
    if (![7, 30, 90].includes(days)) throw badRequest('"days" must be 7, 30 or 90.');
    if (!Number.isInteger(offset) || Math.abs(offset) > 14 * 60) throw badRequest('"offset" must be the time zone offset in minutes.');
    return appStats(db, app.id, days, offset);
  });

  // ---- Notifications ----

  onApp('send', 'POST', '/audience', async (req, app) => ({ devices: countAudience(db, app.id, parseAudience(await req.json())) }));
  onApp('send', 'POST', '/preview', async (req) => {
    const payload = buildPayload(parseMessage(await req.json(), receiptUrl), '00000000-0000-0000-0000-000000000000', receiptUrl);
    return { payload: JSON.parse(payload), bytes: Buffer.byteLength(payload), limit: MAX_PAYLOAD_BYTES };
  });
  onApp('view', 'GET', '/notifications', (req, app) => ({
    pageSize: PAGE_SIZE,
    total: db.get('SELECT count(*) AS n FROM notifications WHERE app_id = ?', app.id)!.n,
    items: db.all('SELECT * FROM notifications WHERE app_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?', app.id, PAGE_SIZE, page(req) * PAGE_SIZE).map(notificationView),
  }));
  onApp('send', 'POST', '/notifications', async (req, app) => {
    const input = await body<Record<string, any>>(req, {
      message: { type: 'object', required: true }, audience: { type: 'object', required: true }, scheduledAt: { type: 'string' },
    });
    const { id } = sender.create({
      appId: app.id, source: 'panel', message: parseMessage(input.message, receiptUrl), audience: parseAudience(input.audience), scheduledAt: parseSchedule(input.scheduledAt),
    });
    auth.log(req, 'Notification created', app.name);
    return { id };
  });
  onApp('view', 'GET', '/notifications/:id', (req, app) => {
    const row = db.get('SELECT * FROM notifications WHERE id = ? AND app_id = ?', req.params.id, app.id);
    if (!row) throw notFound('Notification');
    return {
      ...notificationView(row),
      failures: db.all(`SELECT reason, count(*) AS devices FROM deliveries WHERE notification_id = ? AND state = 'failed' GROUP BY reason ORDER BY 2 DESC`, row.id),
      retrying: db.all(`SELECT reason, count(*) AS devices, min(next_attempt_at) AS nextAt FROM deliveries WHERE notification_id = ? AND state = 'pending' AND reason IS NOT NULL GROUP BY reason`, row.id),
    };
  });
  onApp('send', 'POST', '/notifications/:id/cancel', (req, app) => {
    sender.cancel(app.id, req.params.id);
    auth.log(req, 'Notification cancelled', app.name);
    return { ok: true };
  });
}
