import type { Db, Row } from './db.ts';

const DAY = 86_400_000;
const COUNTS = ['notifications', 'sent', 'failed', 'delivered', 'opened', 'newDevices'] as const;
type Counts = Record<(typeof COUNTS)[number], number>;

const zero = (): Counts => ({ notifications: 0, sent: 0, failed: 0, delivered: 0, opened: 0, newDevices: 0 });

/**
 * Counts per calendar day in the viewer's time zone, ending today, with the totals of the period
 * before it for comparison. Deliveries and opens count on the day their notification was sent, so
 * the rates of a day belong together.
 */
export function appStats(db: Db, appId: string, days: number, offsetMinutes: number, now = Date.now()) {
  const offset = offsetMinutes * 60_000;
  const today = Math.floor((now + offset) / DAY);
  const first = today - days + 1;
  const since = (first - days) * DAY - offset;

  const byDay = new Map<number, Counts>();
  for (let day = first - days; day <= today; day++) byDay.set(day, zero());
  const add = (rows: Row[]) => {
    for (const { day, ...counts } of rows) Object.assign(byDay.get(day) ?? {}, counts);
  };
  add(db.all(
    `SELECT CAST((scheduled_at + ?) / ${DAY} AS INTEGER) AS day, count(*) AS notifications, sum(sent) AS sent, sum(failed) AS failed, sum(delivered) AS delivered, sum(opened) AS opened
     FROM notifications WHERE app_id = ? AND scheduled_at >= ? AND status IN ('sending', 'done') GROUP BY 1`, offset, appId, since));
  add(db.all(`SELECT CAST((created_at + ?) / ${DAY} AS INTEGER) AS day, count(*) AS newDevices FROM devices WHERE app_id = ? AND created_at >= ? GROUP BY 1`, offset, appId, since));

  const list = [...byDay].map(([day, counts]) => ({ date: new Date(day * DAY).toISOString().slice(0, 10), ...counts }));
  const sum = (part: Counts[]) => part.reduce((total, one) => {
    for (const key of COUNTS) total[key] += one[key];
    return total;
  }, zero());

  // Column names come from this fixed list, never from the request.
  const groups = (column: 'os_version' | 'app_version' | 'model' | 'permission') => db.all(
    `SELECT ${column} AS name, count(*) AS devices FROM devices WHERE app_id = ? AND status = 'active' GROUP BY 1 ORDER BY 2 DESC, 1`, appId);

  return {
    days: list.slice(days),
    total: sum(list.slice(days)),
    previous: sum(list.slice(0, days)),
    devices: {
      seenRecently: db.get(`SELECT count(*) AS n FROM devices WHERE app_id = ? AND last_seen_at >= ?`, appId, first * DAY - offset)!.n as number,
      osVersion: groups('os_version'), appVersion: groups('app_version'), model: groups('model'), permission: groups('permission'),
    },
  };
}
