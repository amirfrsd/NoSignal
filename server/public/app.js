import { render } from '/vendor/preact.js';
import { api, Avatar, can, ErrorNote, html, Icon, Loaded, Page, Toasts, useAction, useEffect, useLoad, useState } from '/ui.js';
import { Join, SetUp, SignIn } from '/pages/door.js';
import { Apps } from '/pages/apps.js';
import { Overview } from '/pages/overview.js';
import { Send } from '/pages/send.js';
import { History, Notification } from '/pages/history.js';
import { Device, Devices, User, Users } from '/pages/people.js';
import { Settings } from '/pages/settings.js';
import { Stats } from '/pages/stats.js';
import { Guide } from '/pages/guide.js';
import { Account } from '/pages/account.js';
import { Team } from '/pages/team.js';

const APP_PAGES = {
  '': Overview, send: Send, stats: Stats, history: History, notification: Notification, users: Users, user: User, devices: Devices, device: Device, settings: Settings, guide: Guide,
};
// Address, label, icon, the access it needs, and the page that opens from it.
const MENU = [
  ['', 'Overview', 'layout-dashboard', 'view'], ['send', 'Send', 'send', 'send'], ['history', 'History', 'history', 'view', 'notification'], ['stats', 'Stats', 'chart-no-axes-combined', 'view'],
  ['users', 'Users', 'users', 'view', 'user'], ['devices', 'Devices', 'smartphone', 'view', 'device'], ['settings', 'Settings', 'settings', 'manage'], ['guide', 'Setup guide', 'book-open', 'view'],
];

/** Addresses look like #/apps/<app>/<page>/<item>?<options> */
function readAddress() {
  const [path, query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  let parts;
  try {
    parts = path.split('/').map(decodeURIComponent);
  } catch {
    parts = [''];
  }
  return { parts, query: new URLSearchParams(query), key: location.hash };
}

function Root() {
  const status = useLoad('/api/status');
  const [address, setAddress] = useState(readAddress);
  useEffect(() => {
    const move = () => { setAddress(readAddress()); window.scrollTo(0, 0); };
    window.addEventListener('hashchange', move);
    window.addEventListener('signed-out', status.reload);
    return () => { window.removeEventListener('hashchange', move); window.removeEventListener('signed-out', status.reload); };
  }, []);

  const [first, token] = address.parts;
  return html`<${Loaded} load=${status}>${(s) => {
    if (first === 'join' && token) return html`<${Join} token=${token} onDone=${async () => { await status.reload(); location.hash = '#/'; }} />`;
    if (s.needsSetup) return html`<${SetUp} onDone=${status.reload} />`;
    if (!s.admin) return html`<${SignIn} onDone=${status.reload} />`;
    return html`<${SignedIn} status=${s} reload=${status.reload} address=${address} />`;
  }}<//><${Toasts} />`;
}

function SignedIn({ status, reload, address }) {
  const [section, appId, name = '', item] = address.parts;
  const inApp = section === 'apps' && appId;
  const signOut = useAction(async () => { await api('POST', '/api/logout'); await reload(); location.hash = ''; });
  const here = (yes) => (yes ? 'page' : undefined);
  return html`<div class="frame">
    <div class="side">
      <div><a class="brand" href="#/"><img src="/icon.svg" alt="" />NoSignal</a></div>
      ${inApp && html`<${AppMenu} key=${appId} appId=${appId} page=${name} />`}
      <nav class="foot" aria-label="Panel">
        <a href="#/" aria-current=${here(!section)}><${Icon} name="grid-2x2" />All apps</a>
        ${status.admin.isOwner && html`<a href="#/team" aria-label="Team" aria-current=${here(section === 'team')}><${Icon} name="users" /><span class="word">Team</span></a>`}
        <a href="#/account" aria-label="Account" aria-current=${here(section === 'account')}><${Icon} name="circle-user" /><span class="word">Account</span></a>
        <${Theme} />
        <button aria-label="Sign out" onClick=${signOut.run}><${Icon} name="log-out" /><span class="word">Sign out</span></button>
      </nav>
      <${ErrorNote} error=${signOut.error} />
    </div>
    <main><div class="inner">${
      inApp ? html`<${AppPage} key=${`${appId}/${name}/${item ?? ''}?${address.query}`} appId=${appId} name=${name} item=${item} query=${address.query} status=${status} />`
      : section === 'account' ? html`<${Account} status=${status} reload=${reload} />`
      : section === 'team' && status.admin.isOwner ? html`<${Team} />`
      : !section ? html`<${Apps} status=${status} />`
      : html`<${NotFound} />`
    }</div></main>
  </div>`;
}

const THEMES = { '': ['monitor', 'Match system'], light: ['sun', 'Light'], dark: ['moon', 'Dark'] };
function Theme() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? '');
  const [icon, label] = THEMES[theme];
  function next() {
    const names = Object.keys(THEMES);
    const chosen = names[(names.indexOf(theme) + 1) % names.length];
    if (chosen) document.documentElement.dataset.theme = chosen;
    else delete document.documentElement.dataset.theme;
    localStorage.setItem('theme', chosen);
    setTheme(chosen);
  }
  return html`<button aria-label=${`Theme: ${label}`} onClick=${next}><${Icon} name=${icon} /><span class="word">${label}</span></button>`;
}

function AppMenu({ appId, page }) {
  const apps = useLoad('/api/apps');
  useEffect(() => {
    window.addEventListener('apps-changed', apps.reload);
    return () => window.removeEventListener('apps-changed', apps.reload);
  }, [apps.reload]);
  const app = apps.data?.find((a) => a.id === appId);
  const samePage = page && !['notification', 'user', 'device'].includes(page) ? `/${page}` : '';
  return html`
    <div class="switcher">
      <${Avatar} text=${app?.name ?? ' '} />
      <div><strong>${app?.name ?? '…'}</strong><small>${app?.ios.bundleId ?? 'No bundle ID yet'}</small></div>
      <${Icon} name="chevrons-up-down" />
      <select aria-label="App" value=${appId} onChange=${(e) => { location.hash = `#/apps/${e.target.value}${samePage}`; }}>
        ${(apps.data ?? []).map((a) => html`<option key=${a.id} value=${a.id} selected=${a.id === appId}>${a.name}</option>`)}
      </select>
    </div>
    <nav aria-label="App pages">${app && MENU.filter(([, , , level]) => can(app, level)).map(([key, label, icon, , child]) => html`
      <a key=${key} href=${`#/apps/${appId}${key && `/${key}`}`} aria-current=${page === key || (child && page === child) ? 'page' : undefined}><${Icon} name=${icon} />${label}</a>`)}
    </nav>`;
}

function AppPage({ appId, name, item, query, status }) {
  const app = useLoad(`/api/apps/${encodeURIComponent(appId)}`);
  const needs = MENU.find(([key]) => key === name)?.[3] ?? 'view';
  const page = Object.hasOwn(APP_PAGES, name) ? APP_PAGES[name] : NotFound;
  return html`<${Loaded} load=${app}>${(data) => html`<${can(data, needs) ? page : NotAllowed} app=${data} base=${`/api/apps/${data.id}`} link=${(path) => `#/apps/${data.id}/${path}`} reload=${app.reload} item=${item} query=${query} status=${status} />`}<//>`;
}

const NotFound = () => html`<${Page} title="Page not found"><p><a href="#/">Go to your apps</a></p><//>`;

const NotAllowed = () => html`<${Page} title="No access"><p>Your account can't open this page. Ask the owner of the panel for more access to this app.</p><//>`;

render(html`<${Root} />`, document.getElementById('root'));
