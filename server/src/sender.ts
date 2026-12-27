import { randomUUID } from 'node:crypto';
import { ApnsClient, type ApnsCredential, type ApnsResponse } from './apns.ts';
import { createDeliveries, type Audience } from './audience.ts';
import type { Environment } from './config.ts';
import type { Vault } from './crypto.ts';
import type { Db, Row } from './db.ts';
import { HttpError } from './errors.ts';
import { buildHeaders, buildPayload, type Message } from './message.ts';

const MAX_IN_FLIGHT = 200;
const DAY = 86_400_000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Waits before each retry. When a list runs out, the delivery has failed. */
const RETRY = {
  connection: [5 * SECOND, 30 * SECOND, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE],
  rateLimit: [MINUTE, 5 * MINUTE, 15 * MINUTE],
  appleError: [15 * MINUTE, 30 * MINUTE, 60 * MINUTE], // Apple asks for 15 minutes after a 5xx.
};

/** The key or certificate itself was refused, so every other device would fail the same way. */
const CREDENTIAL_ERRORS = new Set([
  'InvalidProviderToken', 'MissingProviderToken', 'BadCertificate', 'BadCertificateEnvironment',
  'BadEnvironmentKeyIdInToken', 'UnrelatedKeyIdInToken', 'Forbidden', 'TopicDisallowed', 'BadTopic', 'MissingTopic',
]);

export interface CreateNotification {
  appId: string;
  source: 'panel' | 'api';
  message: Message;
  audience: Audience;
  scheduledAt?: number;
  idempotencyKey?: string;
}

/** Turns notifications into one delivery per device and works through them. Survives restarts. */
export class Sender {
  #db: Db;
  #vault: Vault;
  #apns: ApnsClient;
  #inFlight = 0;
  #timer?: NodeJS.Timeout;
  #retentionDays: number;
  #receiptUrl: string;
  #lastCleanup = 0;
  #stopped = true;

  constructor(db: Db, vault: Vault, apns: ApnsClient, options: { retentionDays: number; receiptUrl: string }) {
    this.#db = db;
    this.#vault = vault;
    this.#apns = apns;
    this.#retentionDays = options.retentionDays;
    this.#receiptUrl = options.receiptUrl;
  }

  start() {
    this.#stopped = false;
    // Anything mid-send when the server stopped is sent again, with the same apns-id.
    this.#db.run(`UPDATE deliveries SET state = 'pending' WHERE state = 'sending'`);
    this.#timer = setInterval(() => this.tick(), SECOND);
    this.tick();
  }

  async stop() {
    this.#stopped = true;
    clearInterval(this.#timer);
    const deadline = Date.now() + 5 * SECOND;
    while (this.#inFlight && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    this.#apns.close();
  }

  create(input: CreateNotification): { id: string; duplicate: boolean } {
    const now = Date.now();
    if (input.idempotencyKey) {
      const existing = this.#db.get('SELECT id FROM notifications WHERE app_id = ? AND idempotency_key = ?', input.appId, input.idempotencyKey);
      if (existing) return { id: existing.id, duplicate: true };
    }
    const id = randomUUID();
    this.#db.run(
      `INSERT INTO notifications (id, app_id, source, idempotency_key, message, audience, status, scheduled_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`,
      id, input.appId, input.source, input.idempotencyKey ?? null, JSON.stringify(input.message), JSON.stringify(input.audience),
      input.scheduledAt ?? now, now,
    );
    setImmediate(() => this.tick());
    return { id, duplicate: false };
  }

  cancel(appId: string, id: string) {
    const changed = this.#db.run(
      `UPDATE notifications SET status = 'cancelled', finished_at = ? WHERE id = ? AND app_id = ? AND status = 'scheduled'`,
      Date.now(), id, appId,
    );
    if (!changed) throw new HttpError(409, 'not_scheduled', 'Only notifications that are still scheduled can be cancelled.');
  }

  tick() {
    if (this.#stopped) return;
    try {
      const now = Date.now();
      this.#startDue(now);
      this.#fill(now);
      this.#settle(now);
      if (now - this.#lastCleanup > DAY) this.#cleanup(now);
    } catch (error) {
      console.error('Sending paused by an error, will retry:', error);
    }
  }

  #startDue(now: number) {
    for (const n of this.#db.all(`SELECT id, app_id, audience FROM notifications WHERE status = 'scheduled' AND scheduled_at <= ?`, now)) {
      this.#db.tx(() => {
        const total = createDeliveries(this.#db, n.id, n.app_id, JSON.parse(n.audience), now);
        this.#db.run(
          `UPDATE notifications SET status = ?, total = ?, finished_at = ? WHERE id = ?`,
          total ? 'sending' : 'done', total, total ? null : now, n.id,
        );
      });
    }
  }

  #fill(now: number) {
    const room = MAX_IN_FLIGHT - this.#inFlight;
    if (room <= 0) return;
    const due = this.#db.all(
      `SELECT d.id, d.attempts, d.notification_id, d.device_id, d.next_attempt_at,
              n.message, n.scheduled_at, n.app_id, v.token, v.environment, v.platform
       FROM deliveries d JOIN notifications n ON n.id = d.notification_id JOIN devices v ON v.id = d.device_id
       WHERE d.state = 'pending' AND d.next_attempt_at <= ? ORDER BY d.next_attempt_at LIMIT ?`, now, room);
    if (!due.length) return;
    this.#db.tx(() => {
      for (const d of due) this.#db.run(`UPDATE deliveries SET state = 'sending' WHERE id = ?`, d.id);
    });
    const targets = new Map<string, ReturnType<Sender['target']>>();
    for (const d of due) {
      const key = `${d.app_id}:${d.environment}`;
      if (!targets.has(key)) targets.set(key, this.target(d.app_id, d.environment));
      this.#inFlight++;
      void this.#deliver(d, targets.get(key)!)
        .catch((error) => {
          console.error('Delivery error:', error);
          this.#retry(d, 'ServerError', RETRY.connection);
        })
        .finally(() => {
          this.#inFlight--;
          if (this.#inFlight <= MAX_IN_FLIGHT / 2) setImmediate(() => this.tick());
        });
    }
  }

  /** The bundle ID and credential for an app's environment, or the reason there is none. */
  target(appId: string, environment: Environment): { bundleId: string; credential: ApnsCredential } | { missing: string } {
    const platform = this.#db.get(`SELECT identifier FROM platforms WHERE app_id = ? AND platform = 'ios'`, appId);
    if (!platform) return { missing: 'NoBundleId' };
    const row = this.#db.get(
      `SELECT * FROM credentials WHERE app_id = ? AND platform = 'ios' AND environment IN (?, 'both')
       ORDER BY environment = 'both' LIMIT 1`, appId, environment);
    if (!row) return { missing: 'NoCredential' };
    return { bundleId: platform.identifier, credential: this.openCredential(row) };
  }

  openCredential(row: Row): ApnsCredential {
    const meta = JSON.parse(row.meta);
    return { id: row.id, kind: row.kind, keyId: meta.keyId, teamId: meta.teamId, ...JSON.parse(this.#vault.decrypt(row.secret, `credential:${row.id}`)) };
  }

  async #deliver(d: Row, target: ReturnType<Sender['target']>) {
    if ('missing' in target) return this.#fail(d, target.missing);
    const message: Message = JSON.parse(d.message);
    if (d.attempts > 0 && message.expiresIn !== undefined && Date.now() > d.scheduled_at + message.expiresIn * SECOND) {
      return this.#fail(d, 'Expired');
    }
    const startedAt = Date.now();
    const response = await this.#apns.send(target.credential, d.environment, {
      token: d.token,
      headers: buildHeaders(message, target.bundleId, d.id, d.scheduled_at),
      body: buildPayload(message, d.id, this.#receiptUrl),
    });
    this.#record(d, response, startedAt);
  }

  #record(d: Row, response: ApnsResponse, startedAt: number) {
    const { status } = response;
    const reason = response.reason ?? '';
    if (status === 200) return this.#succeed(d);
    if (status === 0 || reason === 'Shutdown' || reason === 'IdleTimeout' || reason === 'ExpiredProviderToken') return this.#retry(d, reason, RETRY.connection);
    if (status === 429) return this.#retry(d, reason, RETRY.rateLimit);
    if (status >= 500) return this.#retry(d, reason, RETRY.appleError);

    this.#fail(d, reason);
    if (status === 410 || reason === 'BadDeviceToken') {
      // Skip if the app checked in again after Apple noticed: the token is alive again.
      const deadSince = response.timestamp ?? startedAt;
      this.#db.run(`UPDATE devices SET status = 'invalid', status_reason = ? WHERE id = ? AND token = ? AND last_seen_at <= ?`, reason, d.device_id, d.token, deadSince);
    } else if (CREDENTIAL_ERRORS.has(reason)) {
      this.#failRest(d, reason);
    }
  }

  #succeed(d: Row) {
    this.#db.tx(() => {
      if (this.#db.run(`UPDATE deliveries SET state = 'sent', attempts = attempts + 1, reason = NULL WHERE id = ?`, d.id)) this.#count(d.notification_id, 'sent', 1);
    });
  }

  #fail(d: Row, reason: string) {
    this.#db.tx(() => {
      if (this.#db.run(`UPDATE deliveries SET state = 'failed', attempts = attempts + 1, reason = ? WHERE id = ?`, reason, d.id)) this.#count(d.notification_id, 'failed', 1);
    });
  }

  #failRest(d: Row, reason: string) {
    this.#db.tx(() => {
      const n = this.#db.run(
        `UPDATE deliveries SET state = 'failed', reason = ? WHERE notification_id = ? AND state = 'pending'
         AND device_id IN (SELECT id FROM devices WHERE app_id = ? AND environment = ?)`,
        reason, d.notification_id, d.app_id, d.environment);
      if (n) this.#count(d.notification_id, 'failed', n);
    });
  }

  #retry(d: Row, reason: string, waits: number[]) {
    if (d.attempts >= waits.length) return this.#fail(d, reason);
    // Spread retries out so they don't all land at once.
    const wait = waits[d.attempts] * (1 + Math.random() * 0.2);
    this.#db.run(`UPDATE deliveries SET state = 'pending', attempts = attempts + 1, reason = ?, next_attempt_at = ? WHERE id = ?`, reason, Math.round(Date.now() + wait), d.id);
  }

  #count(notificationId: string, column: 'sent' | 'failed', n: number) {
    this.#db.run(`UPDATE notifications SET ${column} = ${column} + ? WHERE id = ?`, n, notificationId);
  }

  /**
   * Marks a notification finished once nothing is left to send. Looks at the remaining rows rather
   * than the counters, because deleting a device also removes its unsent deliveries.
   */
  #settle(now: number) {
    this.#db.run(
      `UPDATE notifications SET status = 'done', finished_at = ? WHERE status = 'sending' AND NOT EXISTS (
         SELECT 1 FROM deliveries WHERE notification_id = notifications.id AND state IN ('pending', 'sending'))`, now);
  }

  #cleanup(now: number) {
    this.#lastCleanup = now;
    this.#db.run(`DELETE FROM notifications WHERE status IN ('done', 'cancelled') AND created_at < ?`, now - this.#retentionDays * DAY);
    this.#db.run('DELETE FROM activity WHERE at < ?', now - this.#retentionDays * DAY);
    this.#db.run('DELETE FROM sessions WHERE created_at < ?', now - 30 * DAY);
  }
}
