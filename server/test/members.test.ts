import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { device, installation, PASSWORD, startPanel } from './helpers.ts';

describe('people with limited access', () => {
  let panel: Awaited<ReturnType<typeof startPanel>>;
  let shop: string;
  let bank: string;
  let owner: string;
  const as = async <T>(cookie: string, work: () => Promise<T>): Promise<T> => {
    const saved = panel.cookie;
    panel.cookie = cookie;
    try { return await work(); } finally { panel.cookie = saved; }
  };
  const status = (cookie: string, method: string, path: string, body?: unknown) => as(cookie, async () => (await panel.call(method, path, body)).status);
  const token = (link: string) => link.split('/').at(-1)!;
  const join = (link: string, password = PASSWORD) => as('', async () => ({ ...(await panel.call('POST', '/api/join', { token: token(link), password })), cookie: panel.cookie }));

  async function add(email: string, apps: Record<string, string>) {
    const { id, link } = (await panel.call('POST', '/api/members', { email, apps })).body;
    return { id: id as string, link: link as string, cookie: (await join(link)).cookie };
  }

  before(async () => {
    panel = await startPanel();
    await panel.signUp();
    shop = (await panel.makeApp()).id;
    bank = (await panel.makeApp()).id;
    const { publicKey } = (await panel.call('GET', `/api/apps/${shop}`)).body;
    await panel.call('PUT', `/v1/devices/${installation(1)}`, device(1, { userId: 'ann' }), { authorization: `Bearer ${publicKey}` });
    owner = panel.cookie;
  });
  after(() => panel.close());

  const requests = (app: string): Record<string, [string, string, unknown?][]> => ({
    view: [['GET', ''], ['GET', '/users'], ['GET', '/devices'], ['GET', '/tags'], ['GET', '/stats?days=7'], ['GET', '/notifications']].map(([m, p]) => [m, `/api/apps/${app}${p}`]),
    send: [
      ['POST', `/api/apps/${app}/audience`, { all: true }], ['POST', `/api/apps/${app}/preview`, { title: 'x' }],
      ['POST', `/api/apps/${app}/notifications`, { message: { title: 'x' }, audience: { all: true } }],
    ],
    manage: [
      ['PATCH', `/api/apps/${app}`, { name: 'Renamed' }], ['PUT', `/api/apps/${app}/ios`, { bundleId: 'com.example.app' }], ['POST', `/api/apps/${app}/keys/secret`, {}],
      ['POST', `/api/apps/${app}/keys/public`, {}], ['POST', `/api/apps/${app}/keys/identity`, {}], ['DELETE', `/api/apps/${app}/users/nobody`],
    ],
  });
  const ownerOnly = (app: string): [string, string, unknown?][] => [
    ['DELETE', `/api/apps/${app}`], ['POST', '/api/apps', { name: 'Mine' }], ['GET', '/api/members'], ['POST', '/api/members', { email: 'x@example.com', apps: {} }],
  ];

  test('each level can do its own things and nothing above', async () => {
    const levels = ['view', 'send', 'manage'];
    for (const [i, level] of levels.entries()) {
      const { cookie } = await add(`${level}@example.com`, { [shop]: level });
      for (const [j, needed] of levels.entries()) {
        for (const [method, path, body] of requests(shop)[needed]) assert.equal(await status(cookie, method, path, body), i >= j ? 200 : 403, `${level}: ${method} ${path}`);
        for (const [method, path, body] of requests(bank)[needed]) assert.equal(await status(cookie, method, path, body), 404, `${level} in another app: ${method} ${path}`);
      }
      for (const [method, path, body] of ownerOnly(shop)) assert.equal(await status(cookie, method, path, body), 403, `${level}: ${method} ${path}`);
      const apps = await as(cookie, async () => (await panel.call('GET', '/api/apps')).body);
      assert.deepEqual(apps.map((a: any) => [a.id, a.access]), [[shop, level]]);
    }
  });

  test('changes apply at once, and a removed person is signed out', async () => {
    const { id, cookie } = await add('temp@example.com', { [shop]: 'manage' });
    assert.equal(await status(cookie, 'PUT', `/api/members/${id}`, { apps: { [bank]: 'manage' } }), 403, 'nobody can raise their own access');
    assert.equal(await status(owner, 'PUT', `/api/members/${id}`, { apps: { [bank]: 'view' } }), 200);
    assert.equal(await status(cookie, 'GET', `/api/apps/${shop}`), 404);
    assert.equal(await status(cookie, 'GET', `/api/apps/${bank}`), 200);
    assert.equal(await status(owner, 'PUT', `/api/members/${id}`, { apps: { [bank]: 'owner' } }), 400);
    assert.equal(await status(cookie, 'GET', `/api/apps/${bank}`), 200, 'a refused change leaves access as it was');
    assert.equal(await status(owner, 'DELETE', `/api/members/${id}`), 200);
    assert.equal(await status(cookie, 'GET', '/api/apps'), 401);
  });

  test('invitations work once, expire, and can be renewed', async () => {
    const { id, link } = (await panel.call('POST', '/api/members', { email: 'New@Example.com', apps: {} })).body;
    assert.match(link, /^http:\/\/localhost:8080\/#\/join\//);
    const login = (password: string) => as('', () => panel.call('POST', '/api/login', { email: 'new@example.com', password }));
    assert.equal((await login('')).status, 400);
    assert.equal((await login('anything at all')).status, 401, 'no sign-in before joining');
    assert.equal((await join(link, 'short')).status, 400);
    const first = await join(link);
    assert.equal(first.status, 200);
    assert.equal((await join(link)).status, 403);
    assert.equal((await login(PASSWORD)).status, 200);

    const again = (await panel.call('POST', `/api/members/${id}/invite`, {})).body.link;
    assert.equal(await status(first.cookie, 'GET', '/api/apps'), 401, 'a new link signs the person out');
    assert.equal((await login(PASSWORD)).status, 401);
    panel.app.db.run('UPDATE admins SET invite_expires_at = 1 WHERE id = ?', id);
    assert.equal((await join(again)).status, 403);
    assert.equal((await panel.call('POST', '/api/members', { email: 'new@example.com', apps: {} })).status, 409);
  });

  test('the owner cannot be edited as a person, and members only see their own activity', async () => {
    const me = panel.app.db.get(`SELECT id FROM admins WHERE role = 'owner'`)!.id;
    assert.equal(await status(owner, 'DELETE', `/api/members/${me}`), 404);
    assert.equal(await status(owner, 'POST', `/api/members/${me}/invite`, {}), 404);
    const { cookie } = await add('curious@example.com', { [shop]: 'manage' });
    const seen = await as(cookie, async () => (await panel.call('GET', '/api/account/activity')).body);
    assert.deepEqual([...new Set(seen.map((a: any) => a.who))], ['curious@example.com']);
  });
});
