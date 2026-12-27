import {
  Ago, api, Avatar, Confirm, dateTime, Dialog, Empty, ErrorNote, Field, html, Icon, Loaded, Note, Page, Secret, Status, toast, useAction, useLoad, useState,
} from '/ui.js';

const ACCESS = { view: 'Can view', send: 'Can send', manage: 'Can manage' };

export function Team() {
  const members = useLoad('/api/members');
  const apps = useLoad('/api/apps');
  const [open, setOpen] = useState(null); // 'new', or the person being edited
  const [link, setLink] = useState(null);
  const add = html`<button class="primary" onClick=${() => setOpen('new')}><${Icon} name="plus" />Invite someone</button>`;
  const names = Object.fromEntries((apps.data ?? []).map((a) => [a.id, a.name]));
  return html`<${Page} title="Team" about="People who can open some of your apps." actions=${members.data?.length ? add : null}>
    <${Loaded} load=${members}>${(list) => (list.length ? html`<div class="table"><table>
      <thead><tr><th>Person</th><th>Access</th><th>Status</th><th>Last seen</th><th></th></tr></thead>
      <tbody>${list.map((m) => html`<tr key=${m.id}>
        <td class="title"><div class="who"><${Avatar} text=${m.email} kind="round" />${m.email}</div></td>
        <td><div class="chips">${Object.entries(m.apps).map(([id, access]) => html`<span class="chip" key=${id}>${names[id] ?? '…'}: ${ACCESS[access].slice(4)}</span>`)}${!Object.keys(m.apps).length && html`<span class="muted">No apps</span>`}</div></td>
        <td>${m.joined ? html`<${Status} tone="good">Active<//>` : m.inviteExpiresAt > Date.now() ? html`<${Status} tone="warn">Invited<//>` : html`<${Status} tone="bad">Invitation expired<//>`}</td>
        <td class="nowrap">${m.lastSeenAt ? html`<${Ago} at=${m.lastSeenAt} />` : html`<span class="muted">Not signed in</span>`}</td>
        <td class="num"><button class="small" aria-label=${`Edit ${m.email}`} onClick=${() => setOpen(m)}>Edit</button></td>
      </tr>`)}</tbody></table></div>`
      : html`<${Empty} icon="users" title="Only you so far" actions=${add}>Invite someone and choose what they can do in each app.<//>`)}<//>
    ${open && apps.data && html`<${Person} person=${open === 'new' ? null : open} apps=${apps.data} onClose=${() => setOpen(null)}
      onDone=${async (newLink) => { setOpen(null); if (newLink) setLink(newLink); await members.reload(); }} />`}
    ${link && html`<${Dialog} title="Send them this link" onClose=${() => setLink(null)}><div class="stack">
      <p>It lets one person choose a password and sign in. It works once, for 7 days, and is not shown again. NoSignal does not send emails, so pass it on yourself.</p>
      <${Secret} value=${link} />
      <div class="actions"><button class="primary" onClick=${() => setLink(null)}>Done</button></div>
    </div><//>`}
  <//>`;
}

function Person({ person, apps, onClose, onDone }) {
  const [email, setEmail] = useState('');
  const [access, setAccess] = useState(person?.apps ?? {});
  const [asking, setAsking] = useState(null);
  const chosen = Object.fromEntries(Object.entries(access).filter(([, level]) => level));
  const save = useAction(async () => {
    if (person) {
      await api('PUT', `/api/members/${person.id}`, { apps: chosen });
      toast('Access saved');
      return onDone();
    }
    if (!Object.keys(chosen).length) throw new Error('Choose at least one app.');
    onDone((await api('POST', '/api/members', { email, apps: chosen })).link);
  });
  if (asking === 'remove') {
    return html`<${Confirm} title=${`Remove ${person.email}?`} action="Remove" danger onClose=${() => setAsking(null)}
      onConfirm=${async () => { await api('DELETE', `/api/members/${person.id}`); toast('Removed'); await onDone(); }}>They are signed out right away and can't come back without a new invitation.<//>`;
  }
  if (asking === 'link') {
    return html`<${Confirm} title="Create a new sign-in link?" action="Create link" onClose=${() => setAsking(null)}
      onConfirm=${async () => { await onDone((await api('POST', `/api/members/${person.id}/invite`)).link); }}>For a lost invitation, password or authenticator. Their old password stops working and they are signed out.<//>`;
  }
  return html`<${Dialog} title=${person ? person.email : 'Invite someone'} onClose=${onClose}><form class="stack" onSubmit=${save.run}>
    ${!person && html`<${Field} label="Email" hint="They sign in with it. Nothing is sent there."><input type="email" value=${email} onInput=${(e) => setEmail(e.target.value)} autocomplete="off" required /><//>`}
    <fieldset><legend>Access</legend>
      ${apps.length ? html`<div class="access">${apps.map((app) => html`<label key=${app.id}><${Avatar} text=${app.name} /><span>${app.name}</span>
        <select value=${access[app.id] ?? ''} onChange=${(e) => setAccess({ ...access, [app.id]: e.target.value })}>
          <option value="">No access</option>${Object.entries(ACCESS).map(([value, text]) => html`<option key=${value} value=${value} selected=${access[app.id] === value}>${text}</option>`)}
        </select></label>`)}</div>` : html`<p class="muted">Add an app first.</p>`}
    </fieldset>
    <p class="muted small">View shows stats, history, users and devices. Send adds sending. Manage adds settings, keys and deleting devices. Only you can add or delete apps and invite people.</p>
    ${person && !person.joined && person.inviteExpiresAt > Date.now() && html`<${Note}>The invitation works until ${dateTime(person.inviteExpiresAt)}.<//>`}
    <${ErrorNote} error=${save.error} />
    <div class="row spread">
      <div class="row">${person && html`<button type="button" class="danger" onClick=${() => setAsking('remove')}>Remove</button><button type="button" onClick=${() => setAsking('link')}>New link</button>`}</div>
      <div class="row"><button type="button" onClick=${onClose}>Cancel</button><button class="primary" disabled=${save.busy}>${person ? 'Save' : 'Create invitation'}</button></div>
    </div>
  </form><//>`;
}
