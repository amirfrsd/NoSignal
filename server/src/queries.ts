import type { Db, Row } from './db.ts';

export const PAGE_SIZE = 50;

/** Text for a LIKE search, with the user's own % and _ treated as plain characters. */
const contains = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

export function deviceView(d: Row) {
  return {
    id: d.id, userId: d.user_id, platform: d.platform, environment: d.environment, token: d.token,
    status: d.status, statusReason: d.status_reason, subscribed: !!d.subscribed, permission: d.permission,
    model: d.model, osVersion: d.os_version, appVersion: d.app_version, sdkVersion: d.sdk_version,
    locale: d.locale, timezone: d.timezone, tags: JSON.parse(d.tags), createdAt: d.created_at, lastSeenAt: d.last_seen_at,
  };
}

export function notificationView(n: Row) {
  return {
    id: n.id, source: n.source, status: n.status, message: JSON.parse(n.message), audience: JSON.parse(n.audience),
    scheduledAt: n.scheduled_at, createdAt: n.created_at, finishedAt: n.finished_at,
    total: n.total, sent: n.sent, failed: n.failed, delivered: n.delivered, opened: n.opened,
  };
}

export function listDevices(db: Db, appId: string, q: string, page: number, userId?: string) {
  let where = 'app_id = ?';
  const params: string[] = [appId];
  if (userId !== undefined) {
    where += ' AND user_id = ?';
    params.push(userId);
  }
  if (q) {
    where += ` AND (user_id LIKE ? ESCAPE '\\' OR model LIKE ? ESCAPE '\\' OR token LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')`;
    params.push(contains(q), contains(q), contains(q), contains(q));
  }
  return {
    total: db.get(`SELECT count(*) AS n FROM devices WHERE ${where}`, ...params)!.n as number,
    items: db.all(`SELECT * FROM devices WHERE ${where} ORDER BY last_seen_at DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, page * PAGE_SIZE).map(deviceView),
  };
}

export function listUsers(db: Db, appId: string, q: string, page: number) {
  const where = `app_id = ? AND user_id IS NOT NULL ${q ? `AND user_id LIKE ? ESCAPE '\\'` : ''}`;
  const params = q ? [appId, contains(q)] : [appId];
  return {
    total: db.get(`SELECT count(DISTINCT user_id) AS n FROM devices WHERE ${where}`, ...params)!.n as number,
    items: db.all(
      `SELECT user_id AS userId, count(*) AS devices, sum(status = 'active' AND subscribed = 1) AS reachable,
              max(last_seen_at) AS lastSeenAt, min(created_at) AS createdAt
       FROM devices WHERE ${where} GROUP BY user_id ORDER BY lastSeenAt DESC LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, page * PAGE_SIZE),
  };
}

export function deleteUser(db: Db, appId: string, userId: string): number {
  return db.run('DELETE FROM devices WHERE app_id = ? AND user_id = ?', appId, userId);
}
