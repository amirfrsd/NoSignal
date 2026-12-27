import { api, Avatar, Dialog, Empty, ErrorNote, Field, html, Icon, Loaded, number, Page, Status, useAction, useLoad, useState } from '/ui.js';

export function appState(app) {
  if (!app.ios.bundleId || !app.ios.credentials.length) return ['warn', 'Setup not finished'];
  const soonest = Math.min(...app.ios.credentials.map((c) => c.expiresAt ?? Infinity));
  if (soonest < Date.now()) return ['bad', 'Certificate expired'];
  if (soonest < Date.now() + 30 * 86_400_000) return ['warn', 'Certificate expires soon'];
  return ['good', 'Ready'];
}

export function Apps({ status }) {
  const apps = useLoad('/api/apps');
  const [adding, setAdding] = useState(false);
  const { isOwner } = status.admin;
  const add = isOwner && html`<button class="primary" onClick=${() => setAdding(true)}><${Icon} name="plus" />Add app</button>`;
  return html`<${Page} title="Apps" actions=${apps.data?.length ? add : null}>
    <${Loaded} load=${apps}>${(list) => (list.length ? html`<div class="table"><table>
      <thead><tr><th>App</th><th>Status</th><th class="num">Users</th><th class="num">Devices</th><th class="num">Subscribed</th></tr></thead>
      <tbody>${list.map((app) => {
        const [tone, text] = appState(app);
        return html`<tr key=${app.id}>
          <td class="title"><div class="who"><${Avatar} text=${app.name} /><div><a href=${`#/apps/${app.id}`}>${app.name}</a><div class="small muted">${app.ios.bundleId ?? 'No bundle ID yet'}</div></div></div></td>
          <td><${Status} tone=${tone}>${text}<//></td>
          <td class="num">${number(app.devices.users)}</td><td class="num">${number(app.devices.total)}</td><td class="num">${number(app.devices.reachable)}</td>
        </tr>`;
      })}</tbody></table></div>`
      : isOwner ? html`<${Empty} icon="grid-2x2" title="No apps yet" actions=${add}>Each app has its own keys, users and history.<//>`
      : html`<${Empty} icon="grid-2x2" title="No apps yet">The owner of this panel has not given you access to an app.<//>`)}<//>
    ${adding && html`<${AddApp} onClose=${() => setAdding(false)} />`}
  <//>`;
}

function AddApp({ onClose }) {
  const [name, setName] = useState('');
  const save = useAction(async () => {
    const { id } = await api('POST', '/api/apps', { name });
    location.hash = `#/apps/${id}`;
  });
  return html`<${Dialog} title="Add app" onClose=${onClose}>
    <form class="stack" onSubmit=${save.run}>
      <${Field} label="Name" hint="Shown in this panel only."><input value=${name} onInput=${(e) => setName(e.target.value)} maxlength="80" required /><//>
      <${ErrorNote} error=${save.error} />
      <div class="actions"><button type="button" onClick=${onClose}>Cancel</button><button class="primary" disabled=${save.busy}>Add app</button></div>
    </form>
  <//>`;
}
