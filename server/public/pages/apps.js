import { api, Dialog, Empty, ErrorNote, Field, html, Loaded, number, Page, Status, useAction, useLoad, useState } from '/ui.js';

export function appState(app) {
  if (!app.ios.bundleId || !app.ios.credentials.length) return ['warn', 'Setup not finished'];
  const soonest = Math.min(...app.ios.credentials.map((c) => c.expiresAt ?? Infinity));
  if (soonest < Date.now()) return ['bad', 'Certificate expired'];
  if (soonest < Date.now() + 30 * 86_400_000) return ['warn', 'Certificate expires soon'];
  return ['good', 'Ready'];
}

export function Apps() {
  const apps = useLoad('/api/apps');
  const [adding, setAdding] = useState(false);
  const add = html`<button class="primary" onClick=${() => setAdding(true)}>Add app</button>`;
  return html`<${Page} title="Apps" actions=${apps.data?.length ? add : null}>
    <${Loaded} load=${apps}>${(list) => (list.length ? html`<div class="table"><table>
      <thead><tr><th>App</th><th>Bundle ID</th><th>Status</th><th class="num">Users</th><th class="num">Devices</th></tr></thead>
      <tbody>${list.map((app) => {
        const [tone, text] = appState(app);
        return html`<tr key=${app.id}>
          <td class="title"><a href=${`#/apps/${app.id}`}>${app.name}</a></td>
          <td class="mono">${app.ios.bundleId ?? 'Not set'}</td>
          <td><${Status} tone=${tone}>${text}<//></td>
          <td class="num">${number(app.devices.users)}</td>
          <td class="num" title=${`${number(app.devices.reachable)} subscribed`}>${number(app.devices.total)}</td>
        </tr>`;
      })}</tbody></table></div>`
      : html`<${Empty} title="No apps yet" actions=${add}>Each app has its own keys, users and history.<//>`)}<//>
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
      <${Field} label="Name" hint="Only you see this."><input value=${name} onInput=${(e) => setName(e.target.value)} maxlength="80" required /><//>
      <${ErrorNote} error=${save.error} />
      <div class="actions"><button type="button" onClick=${onClose}>Cancel</button><button class="primary" disabled=${save.busy}>Add app</button></div>
    </form>
  <//>`;
}
