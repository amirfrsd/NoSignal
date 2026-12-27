import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { hmacHex } from '../src/crypto.ts';
import { buildHeaders, buildPayload as build, parseMessage as parse } from '../src/message.ts';
import { appStats } from '../src/stats.ts';
import { BUNDLE, certificate, device, fakeApple, installation, p12, readJwt, startPanel, tokenFor, until } from './helpers.ts';

const RECEIPT = 'https://push.example.com/v1/received';
const parseMessage = (input: unknown) => parse(input, RECEIPT);
const buildPayload = (message: ReturnType<typeof parse>, id: string) => build(message, id, RECEIPT);

describe('messages', () => {
  test('builds the payload Apple expects', () => {
    const message = parseMessage({ title: 'Hi', body: 'There', subtitle: '', image: 'https://x.y/z.png', badge: 0, data: { orderId: 7 }, interruptionLevel: 'time-sensitive' });
    assert.deepEqual(JSON.parse(buildPayload(message, 'id-1')), {
      orderId: 7,
      aps: { alert: { title: 'Hi', body: 'There' }, badge: 0, 'interruption-level': 'time-sensitive', 'mutable-content': 1 },
      nosignal: { id: 'id-1', receipt: RECEIPT, image: 'https://x.y/z.png' },
    });
  });
  test('silent notifications use the background type and priority 5', () => {
    const silent = buildHeaders(parseMessage({ silent: true, data: { sync: true } }), BUNDLE, 'x', 0);
    assert.equal(silent['apns-push-type'], 'background');
    assert.equal(silent['apns-priority'], '5');
    const custom = buildHeaders(parseMessage({ payload: { aps: { 'content-available': 1 } } }), BUNDLE, 'x', 0);
    assert.equal(custom['apns-push-type'], 'background');
  });
  test('a custom payload is sent exactly as written, plus our tracking ID', () => {
    const payload = { aps: { alert: 'x', 'something-new': [1] }, a: { b: null } };
    assert.deepEqual(JSON.parse(buildPayload(parseMessage({ payload }), 'i')), { ...payload, nosignal: { id: 'i', receipt: RECEIPT } });
  });
  test('refuses what Apple would refuse', () => {
    for (const [input, pattern] of [
      [{}, /title or a message/], [{ body: 'x'.repeat(4000), title: 'y'.repeat(500) }, /4096/], [{ silent: true, title: 'x' }, /silent/i],
      [{ silent: true, priority: 10 }, /priority 10/], [{ payload: {} }, /aps/], [{ payload: { aps: {} }, title: 'x' }, /combined/],
      [{ title: 'x', data: { aps: 1 } }, /custom data/], [{ title: 'x', image: 'http://x.y' }, /https/], [{ titel: 'x' }, /Unknown field/],
    ] as const) assert.throws(() => parseMessage(input), pattern);
  });
});

describe('sending', () => {
  let apple: Awaited<ReturnType<typeof fakeApple>>;
  let panel: Awaited<ReturnType<typeof startPanel>>;
  let app: Awaited<ReturnType<typeof panel.makeApp>>;
  const sdk = (method: string, path: string, body: unknown) => panel.call(method, path, body, { authorization: `Bearer ${app.publicKey}` });
  const api = (method: string, path: string, body?: unknown, headers = {}) => panel.call(method, path, body, { authorization: `Bearer ${app.secretKey}`, ...headers });
  const register = (n: number, extra = {}) => sdk('PUT', `/v1/devices/${installation(n)}`, device(n, extra));
  const send = async (audience: object, message: object = { title: 'Hello' }, extra = {}) => (await api('POST', '/v1/notifications', { audience, message, ...extra })).body.id as string;
  const finished = (id: string) => until(async () => {
    const n = (await panel.call('GET', `/api/apps/${app.id}/notifications/${id}`)).body;
    return n.status === 'done' ? n : null;
  }, 'the notification to finish');

  before(async () => {
    apple = await fakeApple();
    panel = await startPanel({ apns: { sandbox: apple.url, production: apple.url } }, apple.ca);
    await panel.signUp();
    app = await panel.makeApp();
    await register(1, { userId: 'ann', tags: { plan: 'pro', lang: 'en' } });
    await register(2, { userId: 'ann', environment: 'production', tags: { plan: 'free' } });
    await register(3, { userId: 'bob', tags: { plan: 'pro' } });
    await register(4, { subscribed: false });
  });
  after(async () => { await panel.close(); apple.close(); });
  afterEach(() => { apple.pushes.length = 0; apple.state.answer = () => ({ status: 200 }); });

  test('reaches every subscribed device with a valid signed request', async () => {
    const result = await finished(await send({ all: true }, { title: 'Hello', collapseId: 'c1', expiresIn: 60 }));
    assert.deepEqual([result.total, result.sent, result.failed], [3, 3, 0]);
    assert.deepEqual(apple.pushes.map((p) => p.token).sort(), [1, 2, 3].map(tokenFor));
    const { headers } = apple.pushes[0];
    assert.equal(headers['apns-topic'], BUNDLE);
    assert.equal(headers['apns-push-type'], 'alert');
    assert.equal(headers['apns-collapse-id'], 'c1');
    assert.ok(Number(headers['apns-expiration']) > Date.now() / 1000);
    const jwt = readJwt(String(headers.authorization).replace('bearer ', ''), app.signingKey);
    assert.ok(jwt.valid);
    assert.deepEqual(jwt.header, { alg: 'ES256', kid: 'ABC123DEFG' });
    assert.equal(jwt.claims.iss, 'DEF123GHIJ');
  });

  test('audiences: users, tags, one device, environment', async () => {
    const cases: [object, number[]][] = [
      [{ userIds: ['ann'] }, [1, 2]], [{ userIds: ['ann'], environment: 'production' }, [2]],
      [{ tags: { plan: 'pro' } }, [1, 3]], [{ tags: { plan: 'pro', lang: 'en' } }, [1]],
    ];
    const { items } = (await panel.call('GET', `/api/apps/${app.id}/devices?q=bob`)).body;
    cases.push([{ deviceIds: [items[0].id] }, [3]]);
    for (const [audience, expected] of cases) {
      apple.pushes.length = 0;
      await finished(await send(audience));
      assert.deepEqual(apple.pushes.map((p) => p.token).sort(), expected.map(tokenFor), JSON.stringify(audience));
      assert.equal((await panel.call('POST', `/api/apps/${app.id}/audience`, audience)).body.devices, expected.length);
    }
    assert.equal((await finished(await send({ userIds: ['nobody'] }))).total, 0);
    assert.equal((await api('POST', '/v1/notifications', { message: { title: 'x' }, audience: {} })).status, 400);
  });

  test('counts each open once', async () => {
    const id = await send({ userIds: ['bob'] });
    await finished(id);
    const deliveryId = apple.pushes[0].payload.nosignal.id;
    await sdk('POST', '/v1/opens', { deliveryId });
    await sdk('POST', '/v1/opens', { deliveryId });
    assert.equal((await api('GET', `/v1/notifications/${id}`)).body.opened, 1);
  });

  test('counts each delivery once, and an open counts as delivered', async () => {
    const id = await send({ userIds: ['ann'] });
    await finished(id);
    const [first, second] = apple.pushes.map((p) => p.payload.nosignal);
    assert.equal(first.receipt, 'http://localhost:8080/v1/received');
    const received = (deliveryId: string) => panel.call('POST', '/v1/received', { deliveryId });
    const counts = async () => { const n = (await api('GET', `/v1/notifications/${id}`)).body; return [n.delivered, n.opened]; };
    assert.equal((await received(first.id)).status, 200);
    await received(first.id);
    assert.deepEqual(await counts(), [1, 0]);
    await sdk('POST', '/v1/opens', { deliveryId: first.id });
    assert.deepEqual(await counts(), [1, 1]);
    await sdk('POST', '/v1/opens', { deliveryId: second.id });
    await received(second.id);
    assert.deepEqual(await counts(), [2, 2]);
    assert.equal((await received(installation(99))).status, 200, 'unknown IDs reveal nothing');
    assert.equal((await received('x')).status, 400);
  });

  test('statistics: days follow the time zone, and periods are compared', async () => {
    const other = await panel.makeApp();
    const now = Date.parse('2026-06-10T01:00:00Z');
    const insert = (id: string, at: string, sent: number, status = 'done') => panel.app.db.run(
      `INSERT INTO notifications (id, app_id, source, message, audience, status, scheduled_at, created_at, sent, delivered, opened) VALUES (?, ?, 'api', '{}', '{}', ?, ?, 0, ?, 2, 1)`,
      id, other.id, status, Date.parse(at), sent);
    insert('s1', '2026-06-09T23:30:00Z', 5);
    insert('s2', '2026-06-01T12:00:00Z', 7);
    insert('s3', '2026-06-10T00:30:00Z', 100, 'cancelled');
    const utc = appStats(panel.app.db, other.id, 7, 0, now);
    assert.deepEqual([utc.days.length, utc.days[0].date, utc.days[6].date], [7, '2026-06-04', '2026-06-10']);
    assert.deepEqual([utc.days[5].sent, utc.days[6].sent, utc.total.sent, utc.previous.sent], [5, 0, 5, 7]);
    assert.equal(appStats(panel.app.db, other.id, 7, 120, now).days[6].sent, 5, 'already the 10th two hours east');
    assert.equal((await panel.call('GET', `/api/apps/${app.id}/stats?days=30&offset=210`)).body.devices.permission[0].name, 'granted');
    assert.equal((await panel.call('GET', `/api/apps/${app.id}/stats?days=9`)).status, 400);
  });

  test('dead tokens are switched off until the app checks in again', async () => {
    await register(5, { userId: 'carl' });
    apple.state.answer = () => ({ status: 410, reason: 'Unregistered', timestamp: Date.now() + 1000 });
    const failed = await finished(await send({ userIds: ['carl'] }));
    assert.deepEqual(failed.failures, [{ reason: 'Unregistered', devices: 1 }]);
    assert.equal((await finished(await send({ userIds: ['carl'] }))).total, 0);
    await register(5, { userId: 'carl' });
    // Apple's news is older than the latest check-in, so the device stays active.
    apple.state.answer = () => ({ status: 410, reason: 'Unregistered', timestamp: Date.now() - 60_000 });
    await finished(await send({ userIds: ['carl'] }));
    assert.equal((await panel.call('GET', `/api/apps/${app.id}/devices?userId=carl`)).body.items[0].status, 'active');
  });

  test('a refused key fails the notification but keeps the devices', async () => {
    apple.state.answer = () => ({ status: 403, reason: 'InvalidProviderToken' });
    const result = await finished(await send({ all: true, environment: 'sandbox' }));
    assert.equal(result.sent, 0);
    assert.equal(result.failures[0].reason, 'InvalidProviderToken');
    apple.state.answer = () => ({ status: 200 });
    assert.equal((await finished(await send({ userIds: ['ann'] }))).sent, 2);
  });

  test('retries temporary errors later, with the same apns-id', async () => {
    apple.state.answer = () => ({ status: 503, reason: 'ServiceUnavailable' });
    const id = await send({ userIds: ['bob'] });
    const waiting = await until(async () => {
      const n = (await panel.call('GET', `/api/apps/${app.id}/notifications/${id}`)).body;
      return n.retrying.length ? n : null;
    });
    assert.ok(waiting.retrying[0].nextAt > Date.now() + 14 * 60_000, 'Apple asks for 15 minutes');
    apple.state.answer = () => ({ status: 200 });
    panel.app.db.run(`UPDATE deliveries SET next_attempt_at = 0 WHERE notification_id = ?`, id);
    assert.equal((await finished(id)).sent, 1);
    assert.equal(apple.pushes[0].headers['apns-id'], apple.pushes[1].headers['apns-id']);
  });

  test('recovers when Apple drops the connection', async () => {
    apple.dropConnections();
    const id = await send({ userIds: ['bob'] });
    await until(() => apple.pushes.length || panel.app.db.run(`UPDATE deliveries SET next_attempt_at = 0 WHERE state = 'pending'`) < 0, 'a push after reconnecting');
    assert.equal((await finished(id)).sent, 1);
  });

  test('deleting a device mid-send does not leave the notification hanging', async () => {
    await register(6, { userId: 'dora' });
    apple.state.answer = () => ({ status: 503 });
    const id = await send({ userIds: ['dora'] });
    await until(() => apple.pushes.length);
    assert.equal((await api('DELETE', '/v1/users/dora')).body.deletedDevices, 1);
    await finished(id);
  });

  test('scheduling and cancelling', async () => {
    const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
    const id = await send({ userIds: ['bob'] }, { title: 'Later' }, { scheduledAt });
    assert.equal((await api('GET', `/v1/notifications/${id}`)).body.status, 'scheduled');
    panel.app.db.run('UPDATE notifications SET scheduled_at = ? WHERE id = ?', Date.now(), id);
    assert.equal((await finished(id)).sent, 1);
    assert.equal((await api('POST', `/v1/notifications/${id}/cancel`)).status, 409);
    const other = await send({ all: true }, { title: 'Never' }, { scheduledAt });
    assert.equal((await api('POST', `/v1/notifications/${other}/cancel`)).status, 200);
    assert.equal((await api('POST', '/v1/notifications', { audience: { all: true }, message: { title: 'x' }, scheduledAt: '2030-01-01T09:00' })).status, 400);
  });

  test('the same Idempotency-Key sends once', async () => {
    const body = { audience: { userIds: ['bob'] }, message: { title: 'Once' } };
    const first = await api('POST', '/v1/notifications', body, { 'idempotency-key': 'order-1' });
    const second = await api('POST', '/v1/notifications', body, { 'idempotency-key': 'order-1' });
    assert.equal(first.body.id, second.body.id);
    assert.equal(second.body.duplicate, true);
    await finished(first.body.id);
    assert.equal(apple.pushes.length, 1);
  });

  test('the public app key cannot send, and keys stop working once replaced', async () => {
    assert.equal((await sdk('POST', '/v1/notifications', { audience: { all: true }, message: { title: 'x' } })).status, 401);
    assert.equal((await panel.call('PUT', `/v1/devices/${installation(9)}`, device(9), { authorization: `Bearer ${app.secretKey}` })).status, 401);
    const old = app.secretKey;
    app.secretKey = (await panel.call('POST', `/api/apps/${app.id}/keys/secret`)).body.key;
    assert.equal((await panel.call('GET', '/v1/notifications/x', undefined, { authorization: `Bearer ${old}` })).status, 401);
    assert.equal((await api('GET', '/v1/notifications/x')).status, 404);
  });

  test('one app cannot see or touch another', async () => {
    const id = await send({ userIds: ['bob'] });
    await finished(id);
    const other = await panel.makeApp();
    const auth = { authorization: `Bearer ${other.secretKey}` };
    assert.equal((await panel.call('GET', `/v1/notifications/${id}`, undefined, auth)).status, 404);
    assert.equal((await panel.call('DELETE', '/v1/users/bob', undefined, auth)).body.deletedDevices, 0);
    const deviceId = (await panel.call('GET', `/api/apps/${app.id}/devices?userId=bob`)).body.items[0].id;
    assert.equal((await panel.call('GET', `/api/apps/${other.id}/devices/${deviceId}`)).status, 404);
  });

  test('registration: reinstalls replace, wrong bundle is explained, identity can be enforced', async () => {
    await register(7, { userId: 'eve' });
    await sdk('PUT', `/v1/devices/${installation(8)}`, device(7, { userId: 'eve' }));
    assert.equal((await panel.call('GET', `/api/apps/${app.id}/devices?userId=eve`)).body.total, 1);
    assert.match((await register(7, { bundleId: 'com.other' })).body.error.message, /com\.other/);
    assert.equal((await register(7, { token: 'zz' })).status, 400);

    const { key } = (await panel.call('POST', `/api/apps/${app.id}/keys/identity`)).body;
    await panel.call('PATCH', `/api/apps/${app.id}`, { requireIdentity: true });
    assert.equal((await register(7, { userId: 'ann' })).status, 403);
    assert.equal((await register(7, { userId: 'ann', userHash: hmacHex(key, 'bob') })).status, 403);
    assert.equal((await register(7, { userId: 'ann', userHash: hmacHex(key, 'ann') })).status, 200);
    await panel.call('PATCH', `/api/apps/${app.id}`, { requireIdentity: false });
  });

  test('sends with a .p12 certificate, and the credential check works', async () => {
    const { id } = (await panel.call('POST', '/api/apps', { name: 'Cert app' })).body;
    const pair = certificate('Apple Push Services: com.cert', { bundleId: 'com.cert', oids: ['1.2.840.113635.100.6.3.1', '1.2.840.113635.100.6.3.2'] });
    const credential = (await panel.call('POST', `/api/apps/${id}/ios/credentials`, { kind: 'p12', file: p12(pair, 'pw').toString('base64'), password: 'pw' })).body;
    const { publicKey } = (await panel.call('GET', `/api/apps/${id}`)).body;
    await panel.call('PUT', `/v1/devices/${installation(20)}`, device(20, { bundleId: 'com.cert' }), { authorization: `Bearer ${publicKey}` });
    await panel.call('POST', `/api/apps/${id}/notifications`, { audience: { all: true }, message: { title: 'x' } });
    await until(() => apple.pushes.length);
    assert.equal(apple.pushes[0].clientCertificate, 'Apple Push Services: com.cert');
    assert.equal(apple.pushes[0].headers.authorization, undefined);

    apple.state.answer = () => ({ status: 400, reason: 'BadDeviceToken' });
    const check = () => panel.call('POST', `/api/apps/${id}/ios/credentials/${credential.id}/check`);
    assert.deepEqual((await check()).body.map((r: any) => r.ok), [true, true]);
    apple.state.answer = () => ({ status: 403, reason: 'BadCertificate' });
    assert.equal((await check()).body[0].reason, 'BadCertificate');
  });
});

test('unsent notifications survive a restart', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nosignal-restart-'));
  const apple = await fakeApple();
  const options = { dataDir, apns: { sandbox: apple.url, production: apple.url } };
  const first = await startPanel(options, apple.ca);
  await first.signUp();
  const app = await first.makeApp();
  await first.call('PUT', `/v1/devices/${installation(1)}`, device(1), { authorization: `Bearer ${app.publicKey}` });
  apple.state.answer = () => ({ status: 503 });
  await first.call('POST', '/v1/notifications', { audience: { all: true }, message: { title: 'x' } }, { authorization: `Bearer ${app.secretKey}` });
  await until(() => first.app.db.get(`SELECT 1 FROM deliveries WHERE attempts = 1`));
  // As if the server was killed in the middle of the next attempt.
  first.app.db.run(`UPDATE deliveries SET state = 'sending', next_attempt_at = 0`);
  await first.close();

  apple.state.answer = () => ({ status: 200 });
  const second = await startPanel(options, apple.ca);
  assert.equal(second.setupCode, null);
  await until(() => second.app.db.get(`SELECT 1 FROM notifications WHERE status = 'done' AND sent = 1`), 'the resend');
  await second.close();
  apple.close();
  rmSync(dataDir, { recursive: true });
});
