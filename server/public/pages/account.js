import qrcode from '/vendor/qrcode.js';
import { Ago, api, Avatar, Confirm, Dialog, ErrorNote, Field, html, Loaded, Page, Panel, Secret, toast, useAction, useLoad, useState } from '/ui.js';

export function Account({ status, reload }) {
  const activity = useLoad('/api/account/activity');
  const refresh = () => Promise.all([reload(), activity.reload()]);
  const { isOwner } = status.admin;
  return html`<${Page} title="Account" about=${status.admin.email} lead=${html`<${Avatar} text=${status.admin.email} kind="big" />`}><div class="stack">
    <${TwoFactor} on=${status.admin.twoFactor} isOwner=${isOwner} onChanged=${refresh} />
    <${Password} email=${status.admin.email} onChanged=${refresh} />
    <section class="stack"><div><h2>Activity</h2><p class="muted">${isOwner ? 'The last 100 sign-ins and changes by everyone.' : 'Your last 100 sign-ins and changes.'}</p></div>
      <${Loaded} load=${activity}>${(items) => html`<div class="table"><table>
        <thead><tr><th>What</th><th>Details</th>${isOwner && html`<th>Who</th>`}<th>Address</th><th>When</th></tr></thead>
        <tbody>${items.map((a) => html`<tr key=${a.id}><td>${a.action}</td><td class="title">${a.detail}</td>${isOwner && html`<td>${a.who}</td>`}<td class="mono">${a.ip}</td><td class="nowrap"><${Ago} at=${a.at} /></td></tr>`)}</tbody>
      </table></div>`}<//></section>
  </div><//>`;
}

function Password({ email, onChanged }) {
  const blank = { current: '', next: '' };
  const [form, setForm] = useState(blank);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const save = useAction(async () => { await api('POST', '/api/account/password', form); setForm(blank); await onChanged(); toast('Password changed. Other sessions were signed out.'); });
  return html`<${Panel} split title="Password" about="Changing it signs out every other browser."><form class="stack" onSubmit=${save.run}>
    <input type="email" value=${email} autocomplete="username" hidden readonly />
    <div class="fields">
      <${Field} label="Current password"><input type="password" value=${form.current} onInput=${set('current')} autocomplete="current-password" required /><//>
      <${Field} label="New password" hint="At least 12 characters."><input type="password" value=${form.next} onInput=${set('next')} autocomplete="new-password" minlength="12" required /><//>
    </div>
    <${ErrorNote} error=${save.error} /><div><button disabled=${save.busy}>${save.busy ? 'Changing…' : 'Change password'}</button></div>
  </form><//>`;
}

function TwoFactor({ on, isOwner, onChanged }) {
  const [setup, setSetup] = useState(null);
  const [stopping, setStopping] = useState(false);
  const [password, setPassword] = useState('');
  const start = useAction(async () => setSetup(await api('POST', '/api/account/two-factor/start')));
  return html`<${Panel} split title="Two-factor sign-in" about=${on ? 'On. Signing in needs a code from your authenticator app.' : 'Off. Turn it on so a stolen password is not enough to get in.'}>
    <${ErrorNote} error=${start.error} />
    ${on ? html`<button class="danger" onClick=${() => { setPassword(''); setStopping(true); }}>Turn off</button>` : html`<button class="primary" disabled=${start.busy} onClick=${start.run}>Turn on</button>`}
    ${setup && html`<${Enable} setup=${setup} isOwner=${isOwner} onClose=${() => setSetup(null)} onDone=${async () => { setSetup(null); await onChanged(); toast('Two-factor sign-in is on'); }} />`}
    ${stopping && html`<${Confirm} title="Turn off two-factor sign-in?" action="Turn off" danger onClose=${() => setStopping(false)}
      onConfirm=${async () => { await api('POST', '/api/account/two-factor/disable', { password }); await onChanged(); toast('Two-factor sign-in is off'); }}>
      <${Field} label="Password"><input type="password" value=${password} onInput=${(e) => setPassword(e.target.value)} autocomplete="current-password" required /><//><//>`}
  <//>`;
}

function Qr({ text }) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const size = code.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (code.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return html`<div class="qr"><svg viewBox=${`0 0 ${size} ${size}`} role="img" aria-label="QR code for your authenticator app" shape-rendering="crispEdges"><path d=${path} fill="#000" /></svg></div>`;
}

function Enable({ setup, isOwner, onClose, onDone }) {
  const [form, setForm] = useState({ code: '', password: '' });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const save = useAction(async () => { await api('POST', '/api/account/two-factor/enable', { ...form, secret: setup.secret }); await onDone(); });
  return html`<${Dialog} title="Turn on two-factor sign-in" onClose=${onClose}><form class="stack" onSubmit=${save.run}>
    <p>Scan this with an authenticator app, such as the Passwords app on iPhone.</p>
    <${Qr} text=${setup.uri} />
    <details><summary>Can't scan it?</summary><p>Enter this key in the app instead:</p><${Secret} value=${setup.secret} /></details>
    <${Field} label="6-digit code from the app"><input class="code" value=${form.code} onInput=${set('code')} inputmode="numeric" autocomplete="one-time-code" maxlength="7" required /><//>
    <${Field} label="Your password"><input type="password" value=${form.password} onInput=${set('password')} autocomplete="current-password" required /><//>
    <${ErrorNote} error=${save.error} />
    <p class="muted small">${isOwner ? 'If you lose your phone, run the password reset on the server. The README explains how.' : 'If you lose your phone, ask the owner of this panel for a new sign-in link.'}</p>
    <div class="actions"><button type="button" onClick=${onClose}>Cancel</button><button class="primary" disabled=${save.busy}>Turn on</button></div>
  </form><//>`;
}
