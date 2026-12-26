import { randomInt, randomUUID } from 'node:crypto';
import type { Config } from './config.ts';
import { hashPassword, newTotpSecret, randomToken, safeEqual, sha256, verifyPassword, verifyTotp, type Vault } from './crypto.ts';
import type { Db, Row } from './db.ts';
import { badRequest, HttpError } from './errors.ts';
import { rateLimitKey, type Request } from './http.ts';
import { RateLimiter } from './ratelimit.ts';

const DAY = 86_400_000;
const IDLE_LIMIT = 7 * DAY;
const ABSOLUTE_LIMIT = 30 * DAY;
export const MIN_PASSWORD = 12;

export class Auth {
  #db: Db;
  #vault: Vault;
  #secure: boolean;
  #cookie: string;
  #byIp = new RateLimiter(10, 15 * 60_000);
  // Bounds guessing spread over many addresses, and the CPU spent hashing.
  #overall = new RateLimiter(300, 60 * 60_000);
  /** One-time code that proves whoever creates the admin account can read the server log. */
  setupCode: string | null = null;

  constructor(db: Db, vault: Vault, config: Pick<Config, 'publicUrl'>) {
    this.#db = db;
    this.#vault = vault;
    this.#secure = config.publicUrl.protocol === 'https:';
    this.#cookie = this.#secure ? '__Host-nosignal' : 'nosignal';
    if (this.needsSetup()) {
      const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      const group = () => Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join('');
      this.setupCode = `${group()}-${group()}-${group()}`;
    }
  }

  needsSetup(): boolean {
    return !this.#db.get('SELECT 1 FROM admins LIMIT 1');
  }

  #limit(req: Request) {
    const wait = this.#byIp.take(rateLimitKey(req.ip)) || this.#overall.take('all');
    if (wait) throw new HttpError(429, 'rate_limited', `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.`);
  }

  async setup(req: Request, input: { code: string; email: string; password: string }) {
    this.#limit(req);
    if (!this.setupCode || !this.needsSetup()) throw new HttpError(409, 'already_set_up', 'This panel already has an admin account.');
    if (!safeEqual(input.code.trim().toUpperCase(), this.setupCode)) throw new HttpError(403, 'wrong_code', 'Wrong setup code. Copy it from the server log.');
    const passwordHash = await hashPassword(input.password);
    // Checked again: another request may have finished while the password was being hashed.
    if (!this.needsSetup()) throw new HttpError(409, 'already_set_up', 'This panel already has an admin account.');
    const id = randomUUID();
    this.#db.run('INSERT INTO admins (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)', id, input.email.trim().toLowerCase(), passwordHash, Date.now());
    this.setupCode = null;
    this.log(req, 'Admin account created', input.email);
    this.#startSession(req, id);
  }

  async login(req: Request, input: { email: string; password: string; code?: string }) {
    this.#limit(req);
    const admin = this.#db.get('SELECT * FROM admins WHERE email = ?', input.email.trim().toLowerCase());
    // Hash either way, so response time doesn't reveal whether the email exists.
    const ok = admin ? await verifyPassword(input.password, admin.password_hash) : (await hashPassword(input.password), false);
    if (!admin || !ok) {
      this.log(req, 'Failed sign-in', 'Wrong email or password');
      throw new HttpError(401, 'wrong_login', 'Wrong email or password.');
    }
    if (admin.totp_secret) {
      if (!input.code) throw new HttpError(401, 'code_required', 'Enter the 6-digit code from your authenticator app.');
      if (!this.#useTotp(admin, input.code)) {
        this.log(req, 'Failed sign-in', 'Wrong two-factor code');
        throw new HttpError(401, 'wrong_code', 'Wrong code. Wait for a new one and try again.');
      }
    }
    this.#byIp.reset(rateLimitKey(req.ip));
    this.log(req, 'Signed in', admin.email);
    this.#startSession(req, admin.id);
  }

  #useTotp(admin: Row, code: string): boolean {
    const secret = this.#vault.decrypt(admin.totp_secret, `totp:${admin.id}`);
    const step = verifyTotp(secret, code.replace(/\s/g, ''), admin.totp_last_step);
    if (step === null) return false;
    // The condition makes a code single-use even if two requests race.
    return this.#db.run('UPDATE admins SET totp_last_step = ? WHERE id = ? AND totp_last_step < ?', step, admin.id, step) === 1;
  }

  #startSession(req: Request, adminId: string) {
    const token = randomToken();
    const now = Date.now();
    this.#db.run('INSERT INTO sessions (token_hash, admin_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)', sha256(token), adminId, now, now);
    this.#setCookie(req, token, ABSOLUTE_LIMIT / 1000);
  }

  #setCookie(req: Request, value: string, maxAge: number) {
    req.setCookie(`${this.#cookie}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${this.#secure ? '; Secure' : ''}`);
  }

  #sessionHash(req: Request): string | null {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [name, value] = part.trim().split('=');
      if (name === this.#cookie && value) return sha256(value);
    }
    return null;
  }

  /** The signed-in admin, or null. */
  current(req: Request): Row | null {
    const hash = this.#sessionHash(req);
    if (!hash) return null;
    const now = Date.now();
    const row = this.#db.get(
      `SELECT a.*, s.last_seen_at FROM sessions s JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ? AND s.last_seen_at > ? AND s.created_at > ?`, hash, now - IDLE_LIMIT, now - ABSOLUTE_LIMIT);
    if (!row) return null;
    if (now - row.last_seen_at > 60_000) this.#db.run('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?', now, hash);
    return row;
  }

  require(req: Request): Row {
    const admin = this.current(req);
    if (!admin) throw new HttpError(401, 'signed_out', 'Please sign in.');
    return admin;
  }

  logout(req: Request) {
    const hash = this.#sessionHash(req);
    if (hash) this.#db.run('DELETE FROM sessions WHERE token_hash = ?', hash);
    this.#setCookie(req, '', 0);
  }

  async confirmPassword(req: Request, admin: Row, password: string) {
    this.#limit(req);
    if (!(await verifyPassword(password, admin.password_hash))) throw new HttpError(403, 'wrong_password', 'Wrong password.');
    this.#byIp.reset(rateLimitKey(req.ip));
  }

  async changePassword(req: Request, admin: Row, current: string, next: string) {
    await this.confirmPassword(req, admin, current);
    await this.setPassword(admin.id, next);
    this.log(req, 'Password changed', 'Other sessions were signed out');
    this.#startSession(req, admin.id);
  }

  /** Also signs out every session. */
  async setPassword(adminId: string, password: string) {
    const hash = await hashPassword(password);
    this.#db.tx(() => {
      this.#db.run('UPDATE admins SET password_hash = ? WHERE id = ?', hash, adminId);
      this.#db.run('DELETE FROM sessions WHERE admin_id = ?', adminId);
    });
  }

  /** The secret is only stored once the admin proves their authenticator app works. */
  startTotp(admin: Row): { secret: string; uri: string } {
    const secret = newTotpSecret();
    const label = encodeURIComponent(`NoSignal:${admin.email}`);
    return { secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=NoSignal` };
  }

  async enableTotp(req: Request, admin: Row, input: { secret: string; code: string; password: string }) {
    await this.confirmPassword(req, admin, input.password);
    const step = verifyTotp(input.secret, input.code.replace(/\s/g, ''), 0);
    if (step === null) throw badRequest('That code does not match. Check that your phone\'s clock is set automatically.', 'wrong_code');
    this.#db.run('UPDATE admins SET totp_secret = ?, totp_last_step = ? WHERE id = ?', this.#vault.encrypt(input.secret, `totp:${admin.id}`), step, admin.id);
    this.log(req, 'Two-factor sign-in turned on', '');
  }

  async disableTotp(req: Request, admin: Row, password: string) {
    await this.confirmPassword(req, admin, password);
    this.#db.run('UPDATE admins SET totp_secret = NULL, totp_last_step = 0 WHERE id = ?', admin.id);
    this.log(req, 'Two-factor sign-in turned off', '');
  }

  log(req: { ip: string }, action: string, detail: string) {
    this.#db.run('INSERT INTO activity (at, action, detail, ip) VALUES (?, ?, ?, ?)', Date.now(), action, detail.slice(0, 300), req.ip);
  }
}
