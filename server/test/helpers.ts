import { generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import forge from 'node-forge';
import type { TLSSocket } from 'node:tls';
import type { Config } from '../src/config.ts';
import { createApp } from '../src/server.ts';

export interface Push {
  token: string;
  headers: http2.IncomingHttpHeaders;
  payload: any;
  clientCertificate: string | undefined;
}

type Answer = { status: number; reason?: string; timestamp?: number };

/** A stand-in for Apple's server: real HTTP/2 over TLS, answers whatever `answer` says. */
export async function fakeApple() {
  const { cert, key } = certificate('localhost', { altName: true });
  const pushes: Push[] = [];
  const state = { answer: (_push: Push): Answer => ({ status: 200 }) };
  const server = http2.createSecureServer({ cert, key, requestCert: true, rejectUnauthorized: false });
  const sessions = new Set<http2.ServerHttp2Session>();
  server.on('session', (s) => { sessions.add(s); s.on('close', () => sessions.delete(s)); });
  server.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
    let body = '';
    stream.on('data', (c) => (body += c));
    stream.on('end', () => {
      const push: Push = {
        token: String(headers[':path']).split('/').pop()!, headers, payload: JSON.parse(body),
        clientCertificate: (stream.session!.socket as unknown as TLSSocket).getPeerCertificate?.().subject?.CN as string | undefined,
      };
      pushes.push(push);
      const { status, ...details } = state.answer(push);
      stream.respond({ ':status': status, 'apns-id': headers['apns-id'] as string });
      stream.end(status === 200 ? undefined : JSON.stringify(details));
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  return {
    pushes, state, ca: cert,
    url: `https://localhost:${(server.address() as AddressInfo).port}`,
    dropConnections: () => sessions.forEach((s) => s.destroy()),
    close: () => { sessions.forEach((s) => s.destroy()); server.close(); },
  };
}

export function certificate(name: string, options: { altName?: boolean; bundleId?: string; oids?: string[]; expired?: boolean } = {}) {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 2 * 86_400_000);
  cert.validity.notAfter = new Date(Date.now() + (options.expired ? -1 : 100) * 86_400_000);
  const subject: any[] = [{ name: 'commonName', value: name }];
  if (options.bundleId) subject.push({ type: '0.9.2342.19200300.100.1.1', value: options.bundleId });
  cert.setSubject(subject);
  cert.setIssuer(subject);
  const extensions: any[] = (options.oids ?? []).map((id) => ({ id, value: forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.NULL, false, '') }));
  if (options.altName) extensions.push({ name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }] }, { name: 'basicConstraints', cA: true });
  cert.setExtensions(extensions);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { cert: forge.pki.certificateToPem(cert), key: forge.pki.privateKeyToPem(keys.privateKey), forgeCert: cert, forgeKey: keys.privateKey };
}

export function p12(pair: ReturnType<typeof certificate>, password: string): Buffer {
  const asn1 = forge.pkcs12.toPkcs12Asn1(pair.forgeKey, [pair.forgeCert], password, { algorithm: '3des' });
  return Buffer.from(forge.asn1.toDer(asn1).getBytes(), 'binary');
}

export function p8(): { file: Buffer; publicKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { file: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }) as string), publicKey };
}

export function readJwt(token: string, publicKey: KeyObject) {
  const [header, claims, signature] = token.split('.');
  const decode = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString());
  return {
    valid: verify('sha256', Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')),
    header: decode(header), claims: decode(claims),
  };
}

export async function until<T>(check: () => T | Promise<T>, what = 'condition', timeout = 8000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export const PASSWORD = 'correct horse battery';
export const BUNDLE = 'com.example.app';

export async function startPanel(overrides: Partial<Config> = {}, apnsCa?: string) {
  const dataDir = overrides.dataDir ?? mkdtempSync(join(tmpdir(), 'nosignal-test-'));
  const config: Config = {
    host: '127.0.0.1', port: 0, publicUrl: new URL('http://localhost:8080'), trustProxy: false, retentionDays: 90,
    apns: { sandbox: 'https://localhost:1', production: 'https://localhost:1' }, ...overrides, dataDir,
  };
  const app = createApp(config, { apnsCa });
  const setupCode = app.auth.setupCode;
  const base = `http://127.0.0.1:${await app.listen()}`;
  let cookie = '';

  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie && path.startsWith('/api') ? { cookie } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set && path.startsWith('/api')) cookie = set.split(';')[0];
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  }

  return {
    app, base, call, dataDir, setupCode,
    get cookie() { return cookie; },
    set cookie(value: string) { cookie = value; },
    async signUp() {
      await call('POST', '/api/setup', { code: setupCode, email: 'me@example.com', password: PASSWORD });
    },
    /** An app with a .p8 key, its public key and its server key. */
    async makeApp() {
      const { id } = (await call('POST', '/api/apps', { name: 'Test' })).body;
      await call('PUT', `/api/apps/${id}/ios`, { bundleId: BUNDLE });
      const key = p8();
      await call('POST', `/api/apps/${id}/ios/credentials`, { kind: 'p8', file: key.file.toString('base64'), keyId: 'ABC123DEFG', teamId: 'DEF123GHIJ', environment: 'both' });
      const { publicKey } = (await call('GET', `/api/apps/${id}`)).body;
      const secretKey = (await call('POST', `/api/apps/${id}/keys/secret`)).body.key as string;
      return { id: id as string, publicKey: publicKey as string, secretKey, signingKey: key.publicKey };
    },
    async close() {
      await app.close();
      if (!overrides.dataDir) rmSync(dataDir, { recursive: true });
    },
  };
}

export const tokenFor = (n: number) => n.toString(16).padStart(64, '0');

export function device(n: number, extra: Record<string, unknown> = {}) {
  return { platform: 'ios', token: tokenFor(n), environment: 'sandbox', bundleId: BUNDLE, permission: 'granted', model: 'iPhone17,1', ...extra };
}
export const installation = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
