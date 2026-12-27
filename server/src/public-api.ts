import { randomUUID } from 'node:crypto';
import { parseAudience } from './audience.ts';
import { hmacHex, safeEqual, sha256, type Vault } from './crypto.ts';
import type { Db, Row } from './db.ts';
import { badRequest, HttpError, notFound } from './errors.ts';
import { rateLimitKey, type Request, type Router } from './http.ts';
import { parseMessage } from './message.ts';
import { deleteUser, notificationView } from './queries.ts';
import { RateLimiter } from './ratelimit.ts';
import type { Sender } from './sender.ts';
import { validate, type Shape } from './validate.ts';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const YEAR = 365 * 86_400_000;

const DEVICE: Shape = {
  platform: { type: 'string', required: true, oneOf: ['ios'] },
  token: { type: 'string', required: true, max: 400, pattern: /^([0-9a-f]{2}){16,200}$/i, hint: '"token" must be the device token as hexadecimal text.' },
  environment: { type: 'string', required: true, oneOf: ['sandbox', 'production'] },
  bundleId: { type: 'string', required: true, max: 255 },
  permission: { type: 'string', required: true, oneOf: ['granted', 'provisional', 'denied', 'undecided'] },
  subscribed: { type: 'boolean' },
  userId: { type: 'string', min: 1, max: 200 },
  userHash: { type: 'string', max: 64 },
  tags: { type: 'object' },
  model: { type: 'string', max: 100 },
  osVersion: { type: 'string', max: 50 },
  appVersion: { type: 'string', max: 50 },
  sdkVersion: { type: 'string', max: 50 },
  locale: { type: 'string', max: 50 },
  timezone: { type: 'string', max: 100 },
};

const bearer = (req: Request) => /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? '';

export function parseSchedule(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  // Requires a time zone: "09:00" alone would silently mean the server's own time.
  const at = /(Z|[+-]\d\d:?\d\d)$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(at)) throw badRequest('"scheduledAt" must be a date with a time zone, such as 2027-01-31T09:00:00Z.');
  if (at < Date.now() - 60_000) throw badRequest('"scheduledAt" is in the past.');
  if (at > Date.now() + YEAR) throw badRequest('"scheduledAt" can be at most a year ahead.');
  return at;
}

export function publicApi(router: Router, { db, vault, sender, receiptUrl }: { db: Db; vault: Vault; sender: Sender; receiptUrl: string }) {
  // Generous, because many phones can share one address on a mobile network.
  const sdkLimit = new RateLimiter(300, 60_000);
  const failedKeys = new RateLimiter(30, 60_000);
  const apiLimit = new RateLimiter(600, 60_000);

  const refuseKey = (req: Request, message: string): never => {
    const wait = failedKeys.take(rateLimitKey(req.ip));
    if (wait) throw new HttpError(429, 'rate_limited', `Too many attempts. Try again in ${wait}s.`);
    throw new HttpError(401, 'invalid_key', message);
  };
  const limited = (limiter: RateLimiter, key: string) => {
    const wait = limiter.take(key);
    if (wait) throw new HttpError(429, 'rate_limited', `Too many requests. Try again in ${wait}s.`);
  };
  const sdkApp = (req: Request): Row => {
    limited(sdkLimit, rateLimitKey(req.ip));
    return db.get('SELECT * FROM apps WHERE public_key = ?', bearer(req)) ?? refuseKey(req, 'Unknown app key. Use the public app key (starts with nsp_).');
  };
  const serverApp = (req: Request): Row => {
    const key = bearer(req);
    const app = key.startsWith('nss_') ? db.get('SELECT * FROM apps WHERE secret_key_hash = ?', sha256(key)) : undefined;
    if (!app) return refuseKey(req, 'Unknown server key. Use the secret server key (starts with nss_).');
    limited(apiLimit, app.id);
    return app;
  };

  // ---- Used by the iOS SDK, with the public app key ----

  router.on('PUT', '/v1/devices/:installationId', async (req) => {
    const app = sdkApp(req);
    if (!UUID.test(req.params.installationId)) throw badRequest('The installation ID must be a UUID.');
    const d = validate<Record<string, any>>(await req.json(), DEVICE);

    const platform = db.get('SELECT identifier FROM platforms WHERE app_id = ? AND platform = ?', app.id, d.platform);
    if (platform && platform.identifier !== d.bundleId) {
      throw new HttpError(409, 'bundle_mismatch', `This app key belongs to ${platform.identifier}, but the app is ${d.bundleId}.`);
    }
    if (d.userId && app.require_identity) {
      const secret = app.identity_secret && vault.decrypt(app.identity_secret, `identity:${app.id}`);
      if (!secret || !d.userHash || !safeEqual(d.userHash.toLowerCase(), hmacHex(secret, d.userId))) {
        throw new HttpError(403, 'identity_required', 'This app requires a valid user hash from your backend.');
      }
    }
    const tags = Object.entries(d.tags ?? {});
    if (tags.length > 50 || !tags.every(([k, v]) => k && k.length <= 64 && typeof v === 'string' && v.length <= 256)) {
      throw badRequest('Tags can have up to 50 entries, with names up to 64 and text values up to 256 characters.');
    }

    const now = Date.now();
    const installationId = req.params.installationId.toLowerCase();
    const token = d.token.toLowerCase();
    db.tx(() => {
      // After a reinstall the same token can return with a new installation ID; keep only the newest.
      db.run('DELETE FROM devices WHERE app_id = ? AND platform = ? AND token = ? AND installation_id != ?', app.id, d.platform, token, installationId);
      db.run(
        `INSERT INTO devices (id, app_id, installation_id, platform, token, environment, user_id, subscribed, permission,
           model, os_version, app_version, sdk_version, locale, timezone, tags, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (app_id, installation_id) DO UPDATE SET
           token = excluded.token, environment = excluded.environment, user_id = excluded.user_id,
           subscribed = excluded.subscribed, permission = excluded.permission, model = excluded.model,
           os_version = excluded.os_version, app_version = excluded.app_version, sdk_version = excluded.sdk_version,
           locale = excluded.locale, timezone = excluded.timezone, tags = excluded.tags,
           last_seen_at = excluded.last_seen_at, status = 'active', status_reason = NULL`,
        randomUUID(), app.id, installationId, d.platform, token, d.environment, d.userId ?? null, d.subscribed === false ? 0 : 1, d.permission,
        d.model ?? null, d.osVersion ?? null, d.appVersion ?? null, d.sdkVersion ?? null, d.locale ?? null, d.timezone ?? null,
        JSON.stringify(Object.fromEntries(tags)), now, now);
    });
    return { ok: true };
  });

  router.on('POST', '/v1/opens', async (req) => {
    const app = sdkApp(req);
    const { deliveryId } = validate<{ deliveryId: string }>(await req.json(), { deliveryId: { type: 'string', required: true, pattern: UUID } });
    db.tx(() => {
      const delivery = db.get(
        `SELECT d.notification_id, d.delivered_at FROM deliveries d JOIN notifications n ON n.id = d.notification_id
         WHERE d.id = ? AND n.app_id = ? AND d.opened_at IS NULL`, deliveryId.toLowerCase(), app.id);
      if (!delivery) return; // Already counted, or cleaned up since.
      const now = Date.now();
      // Opening proves it arrived, even in an app without the extension.
      db.run('UPDATE deliveries SET opened_at = ?, delivered_at = coalesce(delivered_at, ?) WHERE id = ?', now, now, deliveryId.toLowerCase());
      db.run('UPDATE notifications SET opened = opened + 1, delivered = delivered + ? WHERE id = ?', delivery.delivered_at ? 0 : 1, delivery.notification_id);
    });
    return { ok: true };
  });

  // Called by the notification extension, which has no app key. The delivery ID is random and
  // only Apple and that phone ever get it, so knowing it is the proof.
  router.on('POST', '/v1/received', async (req) => {
    limited(sdkLimit, rateLimitKey(req.ip));
    const { deliveryId } = validate<{ deliveryId: string }>(await req.json(), { deliveryId: { type: 'string', required: true, pattern: UUID } });
    db.tx(() => {
      const id = deliveryId.toLowerCase();
      if (db.run('UPDATE deliveries SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL', Date.now(), id)) {
        db.run('UPDATE notifications SET delivered = delivered + 1 WHERE id = (SELECT notification_id FROM deliveries WHERE id = ?)', id);
      }
    });
    return { ok: true };
  });

  // ---- Used by your backend, with the secret server key ----

  router.on('POST', '/v1/notifications', async (req) => {
    const app = serverApp(req);
    const input = validate<Record<string, any>>(await req.json(), {
      message: { type: 'object', required: true },
      audience: { type: 'object', required: true },
      scheduledAt: { type: 'string' },
    });
    const idempotencyKey = req.headers['idempotency-key'];
    if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || !idempotencyKey || idempotencyKey.length > 200)) {
      throw badRequest('The Idempotency-Key header must be 1 to 200 characters.');
    }
    const { id, duplicate } = sender.create({
      appId: app.id, source: 'api', message: parseMessage(input.message, receiptUrl), audience: parseAudience(input.audience),
      scheduledAt: parseSchedule(input.scheduledAt), idempotencyKey,
    });
    return { id, duplicate };
  });

  router.on('GET', '/v1/notifications/:id', (req) => {
    const app = serverApp(req);
    const row = db.get('SELECT * FROM notifications WHERE id = ? AND app_id = ?', req.params.id, app.id);
    if (!row) throw notFound('Notification');
    return notificationView(row);
  });

  router.on('POST', '/v1/notifications/:id/cancel', (req) => {
    sender.cancel(serverApp(req).id, req.params.id);
    return { ok: true };
  });

  router.on('DELETE', '/v1/users/:userId', (req) => {
    const app = serverApp(req);
    return { deletedDevices: deleteUser(db, app.id, req.params.userId) };
  });
}
