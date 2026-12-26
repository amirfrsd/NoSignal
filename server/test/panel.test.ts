import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { newTotpSecret, totpAt, Vault, verifyTotp } from '../src/crypto.ts';
import { rateLimitKey } from '../src/http.ts';
import { certificate, p12, p8, PASSWORD, startPanel } from './helpers.ts';

const SANDBOX = '1.2.840.113635.100.6.3.1';
const PRODUCTION = '1.2.840.113635.100.6.3.2';

test('refuses to run on a public address without https', () => {
  assert.throws(() => loadConfig({ PUBLIC_URL: 'http://push.example.com', DATA_DIR: '/tmp' }), /https/);
  assert.equal(loadConfig({ PUBLIC_URL: 'https://push.example.com', DATA_DIR: '/tmp' }).host, '127.0.0.1');
});

test('two-factor codes match the RFC 6238 test vector and work once', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totpAt(secret, Math.floor(1111111109 / 30)), '081804');
  assert.equal(totpAt(secret, Math.floor(20000000000 / 30)), '353130');
  const now = 1111111109_000;
  const step = verifyTotp(secret, '081804', 0, now)!;
  assert.ok(step);
  assert.equal(verifyTotp(secret, '081804', step, now), null);
});

test('encrypted values are tied to their record', () => {
  const vault = new Vault(Buffer.alloc(32, 7));
  const sealed = vault.encrypt('hello', 'credential:1');
  assert.equal(vault.decrypt(sealed, 'credential:1'), 'hello');
  assert.throws(() => vault.decrypt(sealed, 'credential:2'));
});

test('IPv6 addresses are rate limited per /64', () => {
  assert.equal(rateLimitKey('2001:db8:1:2:3:4:5:6'), rateLimitKey('2001:db8:1:2::9'));
  assert.notEqual(rateLimitKey('2001:db8:1:2::9'), rateLimitKey('2001:db8:1:3::9'));
  assert.equal(rateLimitKey('10.0.0.1'), '10.0.0.1');
});

describe('panel', () => {
  let panel: Awaited<ReturnType<typeof startPanel>>;
  before(async () => { panel = await startPanel(); });
  after(() => panel.close());

  test('setup needs the code from the log, and only works once', async () => {
    const account = { email: 'me@example.com', password: PASSWORD };
    assert.equal((await panel.call('POST', '/api/setup', { ...account, code: 'AAAA-AAAA-AAAA' })).status, 403);
    assert.equal((await panel.call('POST', '/api/setup', { ...account, code: panel.setupCode, password: 'short' })).status, 400);
    const ok = await panel.call('POST', '/api/setup', { ...account, code: panel.setupCode });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('set-cookie')!, /HttpOnly; SameSite=Strict/);
    assert.equal((await panel.call('POST', '/api/setup', { ...account, code: panel.setupCode })).status, 409);
  });

  test('every panel route except sign-in refuses strangers', async () => {
    const saved = panel.cookie;
    panel.cookie = '';
    for (const [method, path] of [['GET', '/api/apps'], ['POST', '/api/apps'], ['GET', '/api/account/activity'], ['DELETE', '/api/apps/x'], ['POST', '/api/account/two-factor/start']]) {
      assert.equal((await panel.call(method, path, method === 'POST' ? {} : undefined)).status, 401, `${method} ${path}`);
    }
    panel.cookie = saved;
  });

  test('refuses requests from other sites and other host names', async () => {
    assert.equal((await panel.call('POST', '/api/apps', { name: 'x' }, { origin: 'https://evil.example' })).status, 403);
    assert.equal((await panel.call('POST', '/api/apps', { name: 'x' }, { origin: 'null' })).status, 403);
    assert.equal((await panel.call('POST', '/api/apps', { name: 'x' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
    assert.equal((await panel.call('POST', '/api/apps', '{"name":"x"}', { 'content-type': 'text/plain' })).status, 415);
    const { request } = await import('node:http');
    const status = await new Promise((resolve) => request(`${panel.base}/api/status`, { headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); }).end());
    assert.equal(status, 403);
  });

  test('serves only known files, with a strict content policy', async () => {
    const page = await fetch(panel.base);
    assert.match(page.headers.get('content-security-policy')!, /script-src 'self'/);
    for (const path of ['/../package.json', '/%2e%2e/package.json', '/src/main.ts', '/nosignal.db']) {
      assert.equal((await fetch(panel.base + path)).status, 404, path);
    }
    assert.equal((await fetch(`${panel.base}/vendor/preact.js`)).status, 200);
    assert.equal((await fetch(`${panel.base}/vendor/qrcode.js`)).status, 200);
  });

  test('two-factor sign-in', async () => {
    const { secret } = (await panel.call('POST', '/api/account/two-factor/start')).body;
    const step = Math.floor(Date.now() / 30_000);
    assert.equal((await panel.call('POST', '/api/account/two-factor/enable', { secret, code: '000', password: PASSWORD })).status, 400);
    assert.equal((await panel.call('POST', '/api/account/two-factor/enable', { secret, code: totpAt(secret, step), password: PASSWORD })).status, 200);
    const login = (code?: string) => panel.call('POST', '/api/login', { email: 'me@example.com', password: PASSWORD, code });
    assert.equal((await login()).body.error.code, 'code_required');
    assert.equal((await login(totpAt(secret, step))).status, 401, 'a used code must not work again');
    assert.equal((await login(totpAt(secret, step + 1))).status, 200);
    assert.equal((await panel.call('POST', '/api/account/two-factor/disable', { password: PASSWORD })).status, 200);
  });

  test('changing the password signs out other sessions', async () => {
    const old = panel.cookie;
    const next = 'a different password';
    assert.equal((await panel.call('POST', '/api/account/password', { current: 'wrong', next })).status, 403);
    assert.equal((await panel.call('POST', '/api/account/password', { current: PASSWORD, next })).status, 200);
    assert.equal((await panel.call('GET', '/api/apps', undefined, { cookie: old })).status, 401);
    assert.equal((await panel.call('GET', '/api/apps')).status, 200);
  });

  test('Apple credentials are checked, and never stored or returned in the clear', async () => {
    const { id } = (await panel.call('POST', '/api/apps', { name: 'Shop' })).body;
    const add = (body: object) => panel.call('POST', `/api/apps/${id}/ios/credentials`, body);
    const key = p8();
    const good = { kind: 'p8', file: key.file.toString('base64'), keyId: 'ABC123DEFG', teamId: 'DEF123GHIJ' };
    assert.match((await add({ ...good, keyId: 'short' })).body.error.message, /Key ID/);
    assert.match((await add({ ...good, file: Buffer.from('nope').toString('base64') })).body.error.message, /not a valid \.p8/);
    assert.equal((await add(good)).status, 200);

    const pair = certificate('Apple Push Services: com.shop', { bundleId: 'com.shop', oids: [SANDBOX, PRODUCTION] });
    const file = p12(pair, 'pw').toString('base64');
    assert.match((await add({ kind: 'p12', file, password: 'bad' })).body.error.message, /Wrong password/);
    assert.equal((await add({ kind: 'p12', file, password: 'pw' })).status, 200);
    const signing = p12(certificate('Apple Distribution'), 'pw').toString('base64');
    assert.match((await add({ kind: 'p12', file: signing, password: 'pw' })).body.error.message, /not for push/);
    const expired = p12(certificate('x', { oids: [SANDBOX], expired: true }), 'pw').toString('base64');
    assert.match((await add({ kind: 'p12', file: expired, password: 'pw' })).body.error.message, /expired/);

    const app = (await panel.call('GET', `/api/apps/${id}`)).body;
    assert.equal(app.ios.bundleId, 'com.shop', 'filled in from the certificate');
    assert.equal(app.ios.credentials.length, 1, 'the certificate replaced the key for the same environments');
    assert.ok(!JSON.stringify(app).includes('PRIVATE'));
    for (const suffix of ['', '-wal']) {
      assert.ok(!readFileSync(join(panel.dataDir, `nosignal.db${suffix}`)).includes('PRIVATE KEY'));
    }
    assert.equal(statSync(join(panel.dataDir, 'master.key')).mode & 0o777, 0o600);
    assert.equal(statSync(join(panel.dataDir, 'nosignal.db')).mode & 0o777, 0o600);
  });

  test('sign-in attempts are limited', async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await panel.call('POST', '/api/login', { email: 'nobody@example.com', password: 'x' })).status;
    assert.equal(last, 429);
  });
});

test('new two-factor secrets are 160 bits', () => assert.match(newTotpSecret(), /^[A-Z2-7]{32}$/));
