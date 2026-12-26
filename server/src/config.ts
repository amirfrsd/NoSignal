import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

export type Environment = 'sandbox' | 'production';

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  publicUrl: URL;
  /** Set when a reverse proxy in front of us sets X-Forwarded-For. */
  trustProxy: boolean;
  /** Optional 32-byte hex master key. Otherwise one is generated in dataDir. */
  masterKey?: string;
  retentionDays: number;
  apns: Record<Environment, string>;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLocalUrl(url: URL): boolean {
  return LOCAL_HOSTS.has(url.hostname);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = integer(env.PORT, 8080, 'PORT');
  let publicUrl: URL;
  try {
    publicUrl = new URL(env.PUBLIC_URL || `http://localhost:${port}`);
  } catch {
    throw new Error(`PUBLIC_URL is not a valid address: ${env.PUBLIC_URL}`);
  }
  if (publicUrl.protocol !== 'https:' && !(publicUrl.protocol === 'http:' && isLocalUrl(publicUrl))) {
    throw new Error(
      `PUBLIC_URL must start with https:// (got ${publicUrl.origin}). ` +
        'Plain http is only allowed for localhost, because passwords and keys would be readable on the network.',
    );
  }
  if (env.NOSIGNAL_MASTER_KEY && !/^[0-9a-f]{64}$/i.test(env.NOSIGNAL_MASTER_KEY)) {
    throw new Error('NOSIGNAL_MASTER_KEY must be 64 hexadecimal characters (try: openssl rand -hex 32).');
  }
  const dataDir = resolve(env.DATA_DIR || 'data');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  return {
    host: env.HOST || '127.0.0.1',
    port,
    dataDir,
    publicUrl,
    trustProxy: env.TRUST_PROXY === '1',
    masterKey: env.NOSIGNAL_MASTER_KEY || undefined,
    retentionDays: integer(env.RETENTION_DAYS, 90, 'RETENTION_DAYS'),
    apns: {
      // Overridable so the test suite can point at a fake Apple server.
      sandbox: env.APNS_SANDBOX_URL || 'https://api.sandbox.push.apple.com',
      production: env.APNS_PRODUCTION_URL || 'https://api.push.apple.com',
    },
  };
}

function integer(value: string | undefined, fallback: number, name: string): number {
  if (!value) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number.`);
  return n;
}
