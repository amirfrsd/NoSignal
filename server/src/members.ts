import { randomUUID } from 'node:crypto';
import type { Auth } from './auth.ts';
import type { Db, Row } from './db.ts';
import { badRequest, HttpError, notFound } from './errors.ts';
import type { Request } from './http.ts';
import type { Field, Shape } from './validate.ts';

/** Each level includes the ones before it. "owner" is never stored for a member. */
export const LEVELS = ['view', 'send', 'manage', 'owner'] as const;
export type Access = (typeof LEVELS)[number];

export function accessTo(db: Db, admin: Row, appId: string): Access | null {
  if (admin.role === 'owner') return 'owner';
  return db.get('SELECT access FROM member_apps WHERE admin_id = ? AND app_id = ?', admin.id, appId)?.access ?? null;
}

interface Deps {
  db: Db;
  auth: Auth;
  onOwner: (method: string, path: string, handler: (req: Request, admin: Row) => unknown) => void;
  body: <T>(req: Request, shape: Shape) => Promise<T>;
  email: Field;
  publicUrl: URL;
}

/** The people the owner gave access to. Invitations are links, so no mail server is needed. */
export function membersApi({ db, auth, onOwner, body, email: EMAIL, publicUrl }: Deps) {
  const APPS: Field = { type: 'object', required: true };
  // After the #, so the token is never sent to a server or written to its log.
  const inviteLink = (id: string) => `${publicUrl.origin}/#/join/${auth.createInvite(id)}`;

  const member = (req: Request): Row => {
    const row = db.get(`SELECT * FROM admins WHERE id = ? AND role = 'member'`, req.params.memberId);
    if (!row) throw notFound('Person');
    return row;
  };

  /** Replaces everything the person has access to. `apps` maps app IDs to a level. */
  function setAccess(memberId: string, apps: Record<string, unknown>) {
    db.run('DELETE FROM member_apps WHERE admin_id = ?', memberId);
    for (const [appId, access] of Object.entries(apps)) {
      if (access !== 'view' && access !== 'send' && access !== 'manage') throw badRequest('Access must be view, send or manage.');
      if (!db.get('SELECT 1 FROM apps WHERE id = ?', appId)) throw notFound('App');
      db.run('INSERT INTO member_apps (admin_id, app_id, access) VALUES (?, ?, ?)', memberId, appId, access);
    }
  }

  onOwner('GET', '/api/members', () => db.all(
    `SELECT id, email, created_at AS createdAt, password_hash != '' AS joined, totp_secret IS NOT NULL AS twoFactor, invite_expires_at AS inviteExpiresAt,
            (SELECT max(last_seen_at) FROM sessions WHERE admin_id = admins.id) AS lastSeenAt
     FROM admins WHERE role = 'member' ORDER BY email`).map((m) => ({
    ...m, joined: !!m.joined, twoFactor: !!m.twoFactor,
    apps: Object.fromEntries(db.all('SELECT app_id, access FROM member_apps WHERE admin_id = ?', m.id).map((a) => [a.app_id, a.access])),
  })));

  onOwner('POST', '/api/members', async (req) => {
    const input = await body<{ email: string; apps: Record<string, unknown> }>(req, { email: EMAIL, apps: APPS });
    const email = input.email.trim().toLowerCase();
    const id = randomUUID();
    db.tx(() => {
      if (db.get('SELECT 1 FROM admins WHERE email = ?', email)) throw new HttpError(409, 'email_taken', 'That person already has an account here.');
      db.run(`INSERT INTO admins (id, email, password_hash, role, created_at) VALUES (?, ?, '', 'member', ?)`, id, email, Date.now());
      setAccess(id, input.apps);
    });
    auth.log(req, 'Person invited', email);
    return { id, link: inviteLink(id) };
  });

  onOwner('PUT', '/api/members/:memberId', async (req) => {
    const { apps } = await body<{ apps: Record<string, unknown> }>(req, { apps: APPS });
    const { id, email } = member(req);
    db.tx(() => setAccess(id, apps));
    auth.log(req, 'Access changed', email);
    return { ok: true };
  });

  // For a lost invitation, password or authenticator. Signs the person out everywhere.
  onOwner('POST', '/api/members/:memberId/invite', (req) => {
    const { id, email } = member(req);
    const link = inviteLink(id);
    auth.log(req, 'New sign-in link created', email);
    return { link };
  });

  onOwner('DELETE', '/api/members/:memberId', (req) => {
    const { id, email } = member(req);
    db.run('DELETE FROM admins WHERE id = ?', id);
    auth.log(req, 'Person removed', email);
    return { ok: true };
  });
}
