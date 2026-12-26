import type { Db } from './db.ts';
import { badRequest } from './errors.ts';
import { validate } from './validate.ts';

/** Exactly one of all, userIds, deviceIds or tags, optionally narrowed to one environment. */
export interface Audience {
  all?: true;
  userIds?: string[];
  deviceIds?: string[];
  tags?: Record<string, string>;
  environment?: 'sandbox' | 'production';
}

export function parseAudience(input: unknown): Audience {
  const audience = validate<Audience>(input, {
    all: { type: 'boolean', oneOf: [true] },
    userIds: { type: 'array', max: 10_000 },
    deviceIds: { type: 'array', max: 10_000 },
    tags: { type: 'object' },
    environment: { type: 'string', oneOf: ['sandbox', 'production'] },
  }, 'audience');
  const chosen = (['all', 'userIds', 'deviceIds', 'tags'] as const).filter((k) => audience[k] !== undefined);
  if (chosen.length !== 1) throw badRequest('Choose exactly one audience: all, userIds, deviceIds or tags.');
  for (const list of [audience.userIds, audience.deviceIds]) {
    if (list && (!list.length || !list.every((v) => typeof v === 'string' && v))) throw badRequest('The audience list needs at least one ID, and every ID must be text.');
  }
  if (audience.tags) {
    const values = Object.values(audience.tags);
    if (!values.length || values.length > 20 || !values.every((v) => typeof v === 'string')) throw badRequest('Audience tags need 1 to 20 text values.');
  }
  return audience;
}

/** Builds the WHERE clause for the devices an audience covers. Only fixed SQL; values are parameters. */
function where(appId: string, audience: Audience): { sql: string; params: string[] } {
  let sql = `app_id = ? AND status = 'active' AND subscribed = 1`;
  const params = [appId];
  if (audience.environment) {
    sql += ' AND environment = ?';
    params.push(audience.environment);
  }
  if (audience.userIds) {
    sql += ' AND user_id IN (SELECT value FROM json_each(?))';
    params.push(JSON.stringify(audience.userIds));
  }
  if (audience.deviceIds) {
    sql += ' AND id IN (SELECT value FROM json_each(?))';
    params.push(JSON.stringify(audience.deviceIds));
  }
  if (audience.tags) {
    sql += ` AND NOT EXISTS (
      SELECT 1 FROM json_each(?) want WHERE NOT EXISTS (
        SELECT 1 FROM json_each(devices.tags) has WHERE has.key = want.key AND has.value = want.value))`;
    params.push(JSON.stringify(audience.tags));
  }
  return { sql, params };
}

export function countAudience(db: Db, appId: string, audience: Audience): number {
  const { sql, params } = where(appId, audience);
  return db.get(`SELECT count(*) AS n FROM devices WHERE ${sql}`, ...params)!.n;
}

export function createDeliveries(db: Db, notificationId: string, appId: string, audience: Audience, now: number): number {
  const { sql, params } = where(appId, audience);
  return db.run(
    `INSERT INTO deliveries (id, notification_id, device_id, next_attempt_at) SELECT new_uuid(), ?, id, ? FROM devices WHERE ${sql}`,
    notificationId, now, ...params,
  );
}
