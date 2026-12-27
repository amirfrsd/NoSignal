import {
  api, Confirm, dateTime, ENVIRONMENTS, ErrorNote, Field, html, Icon, Note, Options, Page, Panel, reasonText, Secret, Status, toast, useAction, useEffect, useState,
} from '/ui.js';

export function Settings({ app, base, link, reload }) {
  const changed = async () => { await reload(); window.dispatchEvent(new Event('apps-changed')); };
  return html`<${Page} title="Settings"><div class="stack">
    <${Name} app=${app} base=${base} onSaved=${changed} />
    <${Bundle} app=${app} base=${base} onSaved=${reload} />
    <${Credentials} app=${app} base=${base} link=${link} onSaved=${reload} />
    <${Keys} app=${app} base=${base} onSaved=${reload} />
    <${Identity} app=${app} base=${base} link=${link} onSaved=${reload} />
    ${app.access === 'owner' && html`<${Remove} app=${app} base=${base} />`}
  </div><//>`;
}

function Name({ app, base, onSaved }) {
  const [name, setName] = useState(app.name);
  const save = useAction(async () => { await api('PATCH', base, { name }); await onSaved(); toast('Name saved'); });
  return html`<${Panel} split title="Name"><form class="stack" onSubmit=${save.run}>
    <div class="join"><input aria-label="Name" value=${name} onInput=${(e) => setName(e.target.value)} maxlength="80" required />
      <button disabled=${save.busy || !name.trim() || name === app.name}>Save</button></div>
    <${ErrorNote} error=${save.error} /></form><//>`;
}

function Bundle({ app, base, onSaved }) {
  const [bundleId, setBundleId] = useState(app.ios.bundleId ?? '');
  useEffect(() => setBundleId(app.ios.bundleId ?? ''), [app.ios.bundleId]); // A certificate can fill it in.
  const save = useAction(async () => { await api('PUT', `${base}/ios`, { bundleId }); await onSaved(); toast('Bundle ID saved'); });
  return html`<${Panel} split title="iOS bundle ID" about="In Xcode: your app target, Signing & Capabilities."><form class="stack" onSubmit=${save.run}>
    <div class="join"><input class="code" aria-label="Bundle ID" value=${bundleId} onInput=${(e) => setBundleId(e.target.value)} placeholder="com.company.app" spellcheck=${false} autocapitalize="off" required />
      <button disabled=${save.busy || !bundleId.trim() || bundleId === app.ios.bundleId}>Save</button></div>
    <${ErrorNote} error=${save.error} /></form><//>`;
}

function Credentials({ app, base, link, onSaved }) {
  const list = app.ios.credentials;
  const [adding, setAdding] = useState(false);
  const open = adding || !list.length;
  return html`<${Panel} split title="Apple key or certificate" about=${html`Lets this server send through Apple. The <a href=${link('guide')}>setup guide</a> shows how to create one.`}>
    <div class="stack">
      ${list.map((c) => html`<${Credential} key=${c.id} credential=${c} app=${app} base=${base} onSaved=${onSaved} />`)}
      ${open ? html`<${AddCredential} base=${base} onCancel=${list.length ? () => setAdding(false) : null} onSaved=${async () => { setAdding(false); await onSaved(); }} />`
        : html`<div><button onClick=${() => setAdding(true)}>Add or replace</button></div>`}
    </div><//>`;
}

function Credential({ credential: c, app, base, onSaved }) {
  const [removing, setRemoving] = useState(false);
  const [results, setResults] = useState(null);
  const check = useAction(async () => { setResults(null); setResults(await api('POST', `${base}/ios/credentials/${c.id}/check`)); });
  const daysLeft = c.expiresAt ? Math.floor((c.expiresAt - Date.now()) / 86_400_000) : null;
  return html`<div class="stack">
    <dl>
      <dt>Type</dt><dd>${c.kind === 'p8' ? '.p8 key' : `.p12 certificate: ${c.name}`}</dd>
      <dt>Works for</dt><dd>${ENVIRONMENTS[c.environment]}</dd>
      ${c.kind === 'p8' && html`<dt>Key ID</dt><dd class="mono">${c.keyId}</dd><dt>Team ID</dt><dd class="mono">${c.teamId}</dd>`}
      ${c.expiresAt && html`<dt>Expires</dt><dd>${daysLeft < 30 ? html`<${Status} tone=${daysLeft < 0 ? 'bad' : 'warn'}>${dateTime(c.expiresAt)}<//>` : dateTime(c.expiresAt)}</dd>`}
      <dt>Added</dt><dd>${dateTime(c.createdAt)}</dd>
    </dl>
    ${results?.map((r) => html`<${Note} key=${r.environment} tone=${r.ok ? 'good' : 'bad'} role="status">${ENVIRONMENTS[r.environment]}: ${r.ok ? 'Apple accepts it.' : reasonText(r.reason)}<//>`)}
    <${ErrorNote} error=${check.error} />
    <div class="row"><button disabled=${check.busy || !app.ios.bundleId} onClick=${check.run}>${check.busy ? 'Asking Apple…' : 'Check with Apple'}</button>
      <button class="danger" onClick=${() => setRemoving(true)}>Remove</button></div>
    ${removing && html`<${Confirm} title="Remove this key?" action="Remove" danger onClose=${() => setRemoving(false)}
      onConfirm=${async () => { await api('DELETE', `${base}/ios/credentials/${c.id}`); await onSaved(); toast('Removed'); }}>
      Notifications for ${ENVIRONMENTS[c.environment]} will fail until you add another.<//>`}
  </div>`;
}

async function base64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function AddCredential({ base, onSaved, onCancel }) {
  const [kind, setKind] = useState('p8');
  const [file, setFile] = useState(null);
  const [form, setForm] = useState({ keyId: '', teamId: '', environment: 'both', password: '' });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const save = useAction(async () => {
    if (!file) throw new Error('Choose a file.');
    if (file.size > 100_000) throw new Error('That file is too large to be a key or certificate.');
    const { keyId, teamId, environment, password } = form;
    await api('POST', `${base}/ios/credentials`, { kind, file: await base64(file), ...(kind === 'p8' ? { keyId, teamId, environment } : { password }) });
    await onSaved();
    toast('Saved. Use “Check with Apple” to test it.');
  });
  function choose(event) {
    const chosen = event.target.files[0] ?? null;
    setFile(chosen);
    // Apple puts the Key ID in the file name.
    const keyId = /^AuthKey_([A-Z0-9]{10})\.p8$/i.exec(chosen?.name ?? '')?.[1];
    if (keyId) setForm({ ...form, keyId: keyId.toUpperCase() });
  }
  return html`<form class="stack" onSubmit=${save.run}>
    <${Options} label="What do you have?" name="kind" value=${kind} onChange=${(v) => { setKind(v); setFile(null); save.clear(); }} options=${[['p8', '.p8 key (recommended)'], ['p12', '.p12 certificate']]} />
    <label class="drop"><${Icon} name=${file ? 'check' : 'upload'} size=${20} /><strong>${file ? file.name : kind === 'p8' ? 'Choose the key file' : 'Choose the certificate file'}</strong>
      <small>${file ? 'Click to choose another' : `Or drop the .${kind} here`}</small><input key=${kind} type="file" aria-label=${kind === 'p8' ? 'Key file' : 'Certificate file'} accept=${`.${kind}`} onChange=${choose} /></label>
    ${kind === 'p8' ? html`<div class="fields">
      <${Field} label="Key ID" hint="Also in the file name."><input class="code" value=${form.keyId} onInput=${set('keyId')} maxlength="10" required /><//>
      <${Field} label="Team ID" hint="Apple Developer account, Membership details."><input class="code" value=${form.teamId} onInput=${set('teamId')} maxlength="10" required /><//>
      <${Field} label="Environment" hint="As chosen when the key was created."><select value=${form.environment} onChange=${set('environment')}>
        <option value="both">Sandbox and Production</option><option value="sandbox">Sandbox</option><option value="production">Production</option></select><//>
    </div>` : html`<${Field} label="Password" hint="The one you chose when exporting it. Leave empty if there is none."><input type="password" value=${form.password} onInput=${set('password')} autocomplete="off" /><//>`}
    <p class="muted small">It is encrypted before it is stored and cannot be downloaded again. It replaces the current one for the same environment.</p>
    <${ErrorNote} error=${save.error} />
    <div class="row"><button class="primary" disabled=${save.busy}>${save.busy ? 'Saving…' : 'Save'}</button>${onCancel && html`<button type="button" onClick=${onCancel}>Cancel</button>`}</div>
  </form>`;
}

function Keys({ app, base, onSaved }) {
  const [asking, setAsking] = useState(null);
  const [secret, setSecret] = useState(null);
  const create = async (kind) => {
    const { key } = await api('POST', `${base}/keys/${kind}`);
    if (kind === 'secret') setSecret(key);
    await onSaved();
  };
  const first = useAction(() => create('secret'));
  return html`<${Panel} split title="App keys"><div class="stack">
    <div><h3>Public app key</h3><p class="muted">Goes inside your iOS app. It can register devices, but cannot send.</p></div>
    <${Secret} value=${app.publicKey} />
    <div><button onClick=${() => setAsking('public')}>Replace public key</button></div>
    <div><h3>Secret server key</h3><p class="muted">For your backend only. Anyone who has it can send to all your users, so never put it in an app.</p></div>
    ${secret ? html`<${Note} tone="warn">Copy it now. It will not be shown again.<//><${Secret} value=${secret} />`
      : app.secretKeyHint ? html`<p>Current key ends in <code>${app.secretKeyHint}</code>.</p>` : html`<p>Not created yet. You only need it to send from your own backend.</p>`}
    <${ErrorNote} error=${first.error} />
    <div>${app.secretKeyHint ? html`<button onClick=${() => setAsking('secret')}>Replace secret key</button>` : html`<button disabled=${first.busy} onClick=${first.run}>Create secret key</button>`}</div>
    ${asking && html`<${Confirm} title=${`Replace the ${asking} key?`} action="Replace" danger onClose=${() => setAsking(null)} onConfirm=${() => create(asking)}>
      ${asking === 'public' ? 'Versions of your app that have the old key can no longer register or update devices. Devices already registered keep getting notifications.' : 'The old key stops working right away. Your backend cannot send until you give it the new one.'}<//>`}
  </div><//>`;
}

function Identity({ app, base, link, onSaved }) {
  const [secret, setSecret] = useState(null);
  const [asking, setAsking] = useState(false);
  const create = async () => { setSecret((await api('POST', `${base}/keys/identity`)).key); await onSaved(); };
  const first = useAction(create);
  const toggle = useAction(async () => { await api('PATCH', base, { requireIdentity: !app.requireIdentity }); await onSaved(); });
  return html`<${Panel} split title="Identity verification" about=${html`Optional. Stops someone from registering their phone under another person's user ID. Your backend signs each user ID with a secret. <a href=${link('guide?part=identity')}>How it works</a>.`}><div class="stack">
    ${secret ? html`<${Note} tone="warn">Copy the identity secret now. It will not be shown again.<//><${Secret} value=${secret} />` : app.hasIdentitySecret && html`<p>An identity secret exists.</p>`}
    <${ErrorNote} error=${first.error ?? toggle.error} />
    ${app.hasIdentitySecret && html`<label class="switch"><input type="checkbox" role="switch" checked=${app.requireIdentity} disabled=${toggle.busy} onChange=${toggle.run} />Require identity verification</label>`}
    <div>${app.hasIdentitySecret ? html`<button onClick=${() => setAsking(true)}>Replace identity secret</button>` : html`<button disabled=${first.busy} onClick=${first.run}>Create identity secret</button>`}</div>
    ${asking && html`<${Confirm} title="Replace the identity secret?" action="Replace" danger onClose=${() => setAsking(false)} onConfirm=${create}>
      Signatures made with the old secret stop working right away.<//>`}
  </div><//>`;
}

function Remove({ app, base }) {
  const [asking, setAsking] = useState(false);
  return html`<${Panel} split title="Delete app" about="Deletes its keys, users, devices and history from this server. This cannot be undone." danger>
    <button class="danger" onClick=${() => setAsking(true)}>Delete ${app.name}</button>
    ${asking && html`<${Confirm} title=${`Delete ${app.name}?`} action="Delete app" danger typeToConfirm=${app.name} onClose=${() => setAsking(false)}
      onConfirm=${async () => { await api('DELETE', base); toast('App deleted'); location.hash = '#/'; }}>Everything stored for this app is deleted.<//>`}
  <//>`;
}
