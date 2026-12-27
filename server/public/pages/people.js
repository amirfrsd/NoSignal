import {
  Ago, api, Avatar, can, Confirm, Copy, count, dateTime, deviceName, Empty, ENVIRONMENTS, html, Icon, Loaded, messageTitle, Note, number, Page, Pager, Panel, reasonText, Status, toast, useLoad, useSettled, useState,
} from '/ui.js';

export const PERMISSIONS = { granted: 'Allowed', provisional: 'Allowed quietly', denied: 'Turned off by the user', undecided: 'Not asked yet' };

function deviceState(d) {
  if (d.status === 'invalid') return ['bad', 'Token expired'];
  if (!d.subscribed) return ['', 'Opted out'];
  if (d.permission === 'denied') return ['warn', 'Permission denied'];
  if (d.permission === 'undecided') return ['warn', 'Not asked yet'];
  return ['good', 'Active'];
}
const DeviceState = ({ device }) => { const [tone, text] = deviceState(device); return html`<${Status} tone=${tone}>${text}<//>`; };
const userLink = (link, id) => link(`user/${encodeURIComponent(id)}`);

function Search({ label, value, onInput }) {
  return html`<div class="search"><${Icon} name="search" /><input type="search" aria-label=${label} placeholder=${label} value=${value} onInput=${(e) => onInput(e.target.value)} /></div>`;
}

/** A searchable, paged list. `render` draws the items; `empty` is shown when there is nothing at all. */
function List({ path, label, render, empty }) {
  const [text, setText] = useState('');
  const [page, setPage] = useState(0);
  const q = useSettled(text.trim());
  const load = useLoad(`${path}?page=${page}&q=${encodeURIComponent(q)}`);
  return html`<div class="stack">
    <${Search} label=${label} value=${text} onInput=${(value) => { setText(value); setPage(0); }} />
    <${Loaded} load=${load}>${(r) => (r.items.length ? html`<div class="stack">${render(r.items)}<${Pager} page=${page} pageSize=${r.pageSize} total=${r.total} onPage=${setPage} /></div>`
      : q ? html`<p class="muted">Nothing matches “${q}”.</p>` : empty)}<//>
  </div>`;
}

export function Users({ base, link }) {
  return html`<${Page} title="Users"><${List} path=${`${base}/users`} label="Search by user ID"
    empty=${html`<${Empty} icon="users" title="No users yet" actions=${html`<a class="button" href=${link('guide')}>Open the setup guide</a>`}>
      A user appears when your app calls <code>NoSignal.identify(userID:)</code>. Devices without a user are under <a href=${link('devices')}>Devices</a>.<//>`}
    render=${(items) => html`<div class="table"><table>
      <thead><tr><th>User ID</th><th class="num">Devices</th><th class="num">Subscribed</th><th>Last seen</th><th>First seen</th></tr></thead>
      <tbody>${items.map((u) => html`<tr key=${u.userId}>
        <td class="title"><div class="who"><${Avatar} text=${u.userId} kind="round" /><a href=${userLink(link, u.userId)}>${u.userId}</a></div></td><td class="num">${number(u.devices)}</td><td class="num">${number(u.reachable)}</td>
        <td class="nowrap"><${Ago} at=${u.lastSeenAt} /></td><td class="nowrap"><${Ago} at=${u.createdAt} /></td>
      </tr>`)}</tbody></table></div>`} /><//>`;
}

const DeviceTable = ({ items, link, showUser = true }) => html`<div class="table"><table>
  <thead><tr><th>Device</th>${showUser && html`<th>User</th>`}<th>Status</th><th>iOS</th><th>App</th><th>Tags</th><th>Last seen</th></tr></thead>
  <tbody>${items.map((d) => html`<tr key=${d.id}>
    <td class="nowrap"><a href=${link(`device/${d.id}`)}>${deviceName(d.model)}</a>${d.environment === 'sandbox' && html`<div class="small muted">Sandbox</div>`}</td>
    ${showUser && html`<td>${d.userId === null ? html`<span class="muted">None</span>` : html`<a href=${userLink(link, d.userId)}>${d.userId}</a>`}</td>`}
    <td><${DeviceState} device=${d} /></td><td>${d.osVersion}</td><td>${d.appVersion}</td>
    <td><${Tags} tags=${d.tags} /></td><td class="nowrap"><${Ago} at=${d.lastSeenAt} /></td>
  </tr>`)}</tbody></table></div>`;

const Tags = ({ tags }) => html`<div class="chips">${Object.entries(tags).map(([k, v]) => html`<span class="chip" key=${k}>${k} = ${v}</span>`)}</div>`;

export function Devices({ base, link }) {
  return html`<${Page} title="Devices"><${List} path=${`${base}/devices`} label="Search user, tag or token"
    empty=${html`<${Empty} icon="smartphone" title="No devices yet" actions=${html`<a class="button" href=${link('guide')}>Open the setup guide</a>`}>A device appears the first time your app runs with the SDK.<//>`}
    render=${(items) => html`<${DeviceTable} items=${items} link=${link} />`} /><//>`;
}

export function User({ app, base, link, item: userId }) {
  const [page, setPage] = useState(0);
  const load = useLoad(`${base}/devices?userId=${encodeURIComponent(userId)}&page=${page}`);
  const [deleting, setDeleting] = useState(false);
  return html`<${Page} title=${userId} back=${{ href: link('users'), label: 'Users' }} lead=${html`<${Avatar} text=${userId} kind="big" />`} actions=${load.data?.total > 0 && html`
      ${can(app, 'manage') && html`<button class="danger" onClick=${() => setDeleting(true)}>Delete user</button>`}
      ${can(app, 'send') && html`<a class="button primary" href=${link(`send?user=${encodeURIComponent(userId)}`)}><${Icon} name="send" />Send to this user</a>`}`}>
    <${Loaded} load=${load}>${(r) => (r.total ? html`<div class="stack"><${DeviceTable} items=${r.items} link=${link} showUser=${false} />
      <${Pager} page=${page} pageSize=${r.pageSize} total=${r.total} onPage=${setPage} /></div>`
      : html`<${Empty} icon="smartphone" title="No devices">This user signed out on every device, or was deleted.<//>`)}<//>
    ${deleting && html`<${Confirm} title="Delete this user?" action="Delete user" danger onClose=${() => setDeleting(false)}
      onConfirm=${async () => { await api('DELETE', `${base}/users/${encodeURIComponent(userId)}`); toast('User deleted'); location.hash = link('users'); }}>
      This removes ${count(load.data.total, 'device')} and their delivery history. If the user opens your app again, they will come back.<//>`}
  <//>`;
}

export function Device({ app, base, link, item }) {
  const load = useLoad(`${base}/devices/${encodeURIComponent(item)}`);
  const [deleting, setDeleting] = useState(false);
  return html`<${Loaded} load=${load}>${(d) => html`<${Page} title=${deviceName(d.model)} back=${{ href: link('devices'), label: 'Devices' }} actions=${html`
      ${can(app, 'manage') && html`<button class="danger" onClick=${() => setDeleting(true)}>Delete device</button>`}
      ${can(app, 'send') && html`<a class="button primary" href=${link(`send?device=${d.id}`)}><${Icon} name="send" />Send to this device</a>`}`}>
    <div class="stack">
      ${d.status === 'invalid' && html`<${Note} tone="bad">${reasonText(d.statusReason)}<//>`}
      <${Panel} title="Details"><dl>
        <dt>Status</dt><dd><${DeviceState} device=${d} /></dd>
        <dt>User</dt><dd>${d.userId === null ? 'None' : html`<a href=${userLink(link, d.userId)}>${d.userId}</a>`}</dd>
        <dt>Permission</dt><dd>${PERMISSIONS[d.permission]}</dd>
        <dt>Model</dt><dd>${d.model ?? 'Unknown'}</dd>
        <dt>Environment</dt><dd>${ENVIRONMENTS[d.environment]}</dd>
        <dt>iOS version</dt><dd>${d.osVersion ?? 'Unknown'}</dd>
        <dt>App version</dt><dd>${d.appVersion ?? 'Unknown'}</dd>
        <dt>Language</dt><dd>${d.locale ?? 'Unknown'}</dd>
        <dt>Time zone</dt><dd>${d.timezone ?? 'Unknown'}</dd>
        <dt>Tags</dt><dd>${Object.keys(d.tags).length ? html`<${Tags} tags=${d.tags} />` : 'None'}</dd>
        <dt>Last seen</dt><dd>${dateTime(d.lastSeenAt)}</dd>
        <dt>First seen</dt><dd>${dateTime(d.createdAt)}</dd>
        <dt>Device ID</dt><dd class="row"><code>${d.id}</code><${Copy} text=${d.id} /></dd>
        <dt>Push token</dt><dd class="row"><code>${d.token}</code><${Copy} text=${d.token} /></dd>
      </dl><//>
      ${d.recent.length > 0 && html`<section class="stack"><h2>Latest notifications</h2><div class="table"><table>
        <thead><tr><th>Notification</th><th>Result</th><th>Opened</th><th>When</th></tr></thead>
        <tbody>${d.recent.map((r) => html`<tr key=${r.id}>
          <td class="title"><a href=${link(`notification/${r.notificationId}`)}>${messageTitle(r.message)}</a></td>
          <td>${r.state === 'sent' ? html`<${Status} tone="good">Sent<//>` : r.state === 'failed' ? html`<${Status} tone="bad">Failed<//><div class="small muted">${reasonText(r.reason)}</div>` : html`<${Status} tone="warn">Waiting<//>`}</td>
          <td>${r.openedAt ? html`<${Ago} at=${r.openedAt} />` : r.deliveredAt ? 'No, but delivered' : 'No'}</td><td><${Ago} at=${r.at} /></td>
        </tr>`)}</tbody></table></div></section>`}
    </div>
    ${deleting && html`<${Confirm} title="Delete this device?" action="Delete device" danger onClose=${() => setDeleting(false)}
      onConfirm=${async () => { await api('DELETE', `${base}/devices/${d.id}`); toast('Device deleted'); location.hash = link('devices'); }}>
      It comes back if the app is opened on it again.<//>`}
  <//>`}<//>`;
}
