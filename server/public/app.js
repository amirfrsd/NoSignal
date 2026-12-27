import { render } from '/vendor/preact.js';
import { api, ErrorNote, html, Loaded, Page, Toasts, useAction, useEffect, useLoad, useState } from '/ui.js';
import { SignIn, SetUp } from '/pages/door.js';
import { Apps } from '/pages/apps.js';
import { Overview } from '/pages/overview.js';
import { Send } from '/pages/send.js';
import { History, Notification } from '/pages/history.js';
import { Device, Devices, User, Users } from '/pages/people.js';
import { Settings } from '/pages/settings.js';
import { Stats } from '/pages/stats.js';
import { Guide } from '/pages/guide.js';
import { Account } from '/pages/account.js';

const APP_PAGES = {
  '': Overview, send: Send, stats: Stats, history: History, notification: Notification, users: Users, user: User, devices: Devices, device: Device, settings: Settings, guide: Guide,
};
const MENU = [['', 'Overview'], ['send', 'Send'], ['history', 'History', 'notification'], ['stats', 'Stats'], ['users', 'Users', 'user'], ['devices', 'Devices', 'device'], ['settings', 'Settings'], ['guide', 'Setup guide']];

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

  return html`<${Loaded} load=${status}>${(s) => {
    if (s.needsSetup) return html`<${SetUp} onDone=${status.reload} />`;
    if (!s.admin) return html`<${SignIn} onDone=${status.reload} />`;
    return html`<${SignedIn} status=${s} reload=${status.reload} address=${address} />`;
  }}<//><${Toasts} />`;
}

function SignedIn({ status, reload, address }) {
  const [section, appId, name = '', item] = address.parts;
  const inApp = section === 'apps' && appId;
  const signOut = useAction(async () => { await api('POST', '/api/logout'); await reload(); location.hash = ''; });
  return html`<div class="frame">
    <div class="side">
      <a class="brand" href="#/"><img src="/icon.svg" alt="" />NoSignal</a>
      ${inApp && html`<${AppMenu} key=${appId} appId=${appId} page=${name} />`}
      <nav class="foot" aria-label="Panel">
        <a href="#/" aria-current=${!section ? 'page' : undefined}>All apps</a>
        <a href="#/account" aria-current=${section === 'account' ? 'page' : undefined}>Account</a>
        <a href="#/" onClick=${signOut.run}>Sign out</a>
      </nav>
      <${ErrorNote} error=${signOut.error} />
    </div>
    <main>${
      inApp ? html`<${AppPage} key=${`${appId}/${name}/${item ?? ''}?${address.query}`} appId=${appId} name=${name} item=${item} query=${address.query} status=${status} />`
      : section === 'account' ? html`<${Account} status=${status} reload=${reload} />`
      : !section ? html`<${Apps} />`
      : html`<${NotFound} />`
    }</main>
  </div>`;
}

function AppMenu({ appId, page }) {
  const apps = useLoad('/api/apps');
  useEffect(() => {
    window.addEventListener('apps-changed', apps.reload);
    return () => window.removeEventListener('apps-changed', apps.reload);
  }, [apps.reload]);
  return html`
    <select aria-label="App" value=${appId} onChange=${(e) => { location.hash = `#/apps/${e.target.value}${page && !['notification', 'user', 'device'].includes(page) ? `/${page}` : ''}`; }}>
      ${(apps.data ?? []).map((app) => html`<option key=${app.id} value=${app.id} selected=${app.id === appId}>${app.name}</option>`)}
    </select>
    <nav aria-label="App pages">${MENU.map(([key, label, child]) => html`
      <a key=${key} href=${`#/apps/${appId}${key && `/${key}`}`} aria-current=${page === key || (child && page === child) ? 'page' : undefined}>${label}</a>`)}
    </nav>`;
}

function AppPage({ appId, name, item, query, status }) {
  const app = useLoad(`/api/apps/${encodeURIComponent(appId)}`);
  const View = Object.hasOwn(APP_PAGES, name) ? APP_PAGES[name] : NotFound;
  return html`<${Loaded} load=${app}>${(data) => html`<${View} app=${data} base=${`/api/apps/${data.id}`} link=${(path) => `#/apps/${data.id}/${path}`} reload=${app.reload} item=${item} query=${query} status=${status} />`}<//>`;
}

const NotFound = () => html`<${Page} title="Page not found"><p><a href="#/">Go to your apps</a></p><//>`;

render(html`<${Root} />`, document.getElementById('root'));
