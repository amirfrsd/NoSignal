import * as sqlite from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';

// Node renamed DatabaseSync to Database; the old name still works but is deprecated.
const Database: typeof sqlite.DatabaseSync = (sqlite as any).Database ?? sqlite.DatabaseSync;

type Param = string | number | null;
export type Row = Record<string, any>;

/** Each entry upgrades the database by one version. Never edit one that has shipped; append. */
const MIGRATIONS = [
  `
  CREATE TABLE admins (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    totp_secret TEXT,
    totp_last_step INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE activity (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL,
    ip TEXT NOT NULL
  ) STRICT;

  CREATE TABLE apps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    public_key TEXT NOT NULL UNIQUE,
    secret_key_hash TEXT UNIQUE,
    secret_key_hint TEXT,
    identity_secret TEXT,
    require_identity INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  ) STRICT;

  -- One row per app and platform. "identifier" is the iOS bundle ID (later: the Android package name).
  CREATE TABLE platforms (
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    identifier TEXT NOT NULL,
    PRIMARY KEY (app_id, platform)
  ) STRICT;

  CREATE TABLE credentials (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production', 'both')),
    kind TEXT NOT NULL,
    meta TEXT NOT NULL,
    secret TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (app_id, platform, environment)
  ) STRICT;

  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    installation_id TEXT NOT NULL,
    platform TEXT NOT NULL,
    token TEXT NOT NULL,
    environment TEXT NOT NULL,
    user_id TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    status_reason TEXT,
    subscribed INTEGER NOT NULL DEFAULT 1,
    permission TEXT NOT NULL,
    model TEXT, os_version TEXT, app_version TEXT, sdk_version TEXT, locale TEXT, timezone TEXT,
    tags TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    UNIQUE (app_id, installation_id),
    UNIQUE (app_id, platform, token)
  ) STRICT;
  CREATE INDEX devices_user ON devices (app_id, user_id);
  CREATE INDEX devices_seen ON devices (app_id, last_seen_at);

  CREATE TABLE notifications (
    id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    idempotency_key TEXT,
    message TEXT NOT NULL,
    audience TEXT NOT NULL,
    status TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    total INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0,
    opened INTEGER NOT NULL DEFAULT 0,
    UNIQUE (app_id, idempotency_key)
  ) STRICT;
  CREATE INDEX notifications_app ON notifications (app_id, created_at);
  CREATE INDEX notifications_due ON notifications (scheduled_at) WHERE status = 'scheduled';
  CREATE INDEX notifications_sending ON notifications (id) WHERE status = 'sending';

  CREATE TABLE deliveries (
    id TEXT PRIMARY KEY,
    notification_id TEXT NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL,
    reason TEXT,
    opened_at INTEGER
  ) STRICT;
  CREATE INDEX deliveries_queue ON deliveries (next_attempt_at) WHERE state = 'pending';
  CREATE INDEX deliveries_notification ON deliveries (notification_id, state);
  CREATE INDEX deliveries_device ON deliveries (device_id);
  `,
  `
  ALTER TABLE deliveries ADD COLUMN delivered_at INTEGER;
  ALTER TABLE notifications ADD COLUMN delivered INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX notifications_when ON notifications (app_id, scheduled_at);
  `,
  // An empty password_hash means the person was invited but has not joined yet.
  `
  ALTER TABLE admins ADD COLUMN role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'member'));
  ALTER TABLE admins ADD COLUMN invite_hash TEXT;
  ALTER TABLE admins ADD COLUMN invite_expires_at INTEGER;
  ALTER TABLE activity ADD COLUMN who TEXT NOT NULL DEFAULT '';
  CREATE UNIQUE INDEX admins_invite ON admins (invite_hash);
  CREATE TABLE member_apps (
    admin_id TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    access TEXT NOT NULL CHECK (access IN ('view', 'send', 'manage')),
    PRIMARY KEY (admin_id, app_id)
  ) STRICT;
  CREATE INDEX member_apps_app ON member_apps (app_id);
  `,
];

export class Db {
  #db: sqlite.DatabaseSync;
  #statements = new Map<string, sqlite.StatementSync>();

  constructor(path: string) {
    this.#db = new Database(path);
    if (path !== ':memory:') chmodSync(path, 0o600);
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.#db.function('new_uuid', () => randomUUID());
    const version = this.get('PRAGMA user_version')!.user_version as number;
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.tx(() => {
        this.#db.exec(MIGRATIONS[v]);
        this.#db.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  #prepare(sql: string) {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, (statement = this.#db.prepare(sql)));
    return statement;
  }

  get(sql: string, ...params: Param[]): Row | undefined {
    return this.#prepare(sql).get(...params) as Row | undefined;
  }

  all(sql: string, ...params: Param[]): Row[] {
    return this.#prepare(sql).all(...params) as Row[];
  }

  /** Runs a write and returns how many rows changed. */
  run(sql: string, ...params: Param[]): number {
    return Number(this.#prepare(sql).run(...params).changes);
  }

  tx<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.#db.close();
  }
}
