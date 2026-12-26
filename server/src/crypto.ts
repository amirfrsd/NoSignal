import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual,
} from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const randomToken = (prefix = '') => prefix + randomBytes(32).toString('base64url');
export const hmacHex = (secret: string, value: string) => createHmac('sha256', secret).update(value).digest('hex');

/** Constant-time comparison. Hashing first means different lengths don't leak either. */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

/** Encrypts secrets before they reach the database (AES-256-GCM). */
export class Vault {
  #key: Buffer;

  constructor(key: Buffer) {
    this.#key = key;
  }

  static open(dataDir: string, masterKey?: string): Vault {
    if (masterKey) return new Vault(Buffer.from(masterKey, 'hex'));
    const path = join(dataDir, 'master.key');
    if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    const key = Buffer.from(readFileSync(path, 'utf8').trim(), 'hex');
    if (key.length !== 32) throw new Error(`${path} is damaged: expected 64 hexadecimal characters.`);
    return new Vault(key);
  }

  /** `context` ties the ciphertext to one record, so values can't be swapped between rows. */
  encrypt(plaintext: string, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv).setAAD(Buffer.from(context));
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  decrypt(value: string, context: string): string {
    const raw = Buffer.from(value, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, 12), { authTagLength: 16 })
      .setAAD(Buffer.from(context))
      .setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  }
}

// OWASP's recommended scrypt settings: about 128 MB of memory per guess.
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };

// One at a time, so a burst of login attempts can't exhaust the server's memory.
let queue: Promise<unknown> = Promise.resolve();
function derive(password: string, salt: Buffer): Promise<Buffer> {
  const next = queue.then(
    () => new Promise<Buffer>((resolve, reject) =>
      scrypt(password.normalize('NFKC'), salt, 32, SCRYPT, (error, key) => (error ? reject(error) : resolve(key)))),
  );
  queue = next.catch(() => {});
  return next;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64')}$${(await derive(password, salt)).toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, salt, hash] = stored.split('$');
  return timingSafeEqual(await derive(password, Buffer.from(salt, 'base64')), Buffer.from(hash, 'base64'));
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newTotpSecret(): string {
  return Array.from(randomBytes(32), (b) => BASE32[b & 31]).join('');
}

export function totpAt(secret: string, step: number): string {
  let bits = '';
  for (const c of secret) bits += BASE32.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = mac[19] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Returns the matched time step, or null. Callers store it so a code can't be used twice. */
export function verifyTotp(secret: string, code: string, lastStep: number, now = Date.now()): number | null {
  const current = Math.floor(now / 30_000);
  for (const step of [current, current - 1, current + 1]) {
    if (step > lastStep && safeEqual(totpAt(secret, step), code)) return step;
  }
  return null;
}
