import { api, ErrorNote, Field, html, Icon, useAction, useEffect, useState } from '/ui.js';

/** The form on one side, the test card from the logo on the other. */
function Door({ title, about, onSubmit, children }) {
  useEffect(() => { document.title = `${title} · NoSignal`; }, [title]);
  return html`<main class="door">
    <div class="entry">
      <div class="brand"><img src="/icon.svg" alt="" />NoSignal</div>
      <div><h1>${title}</h1>${about && html`<p class="muted">${about}</p>`}</div>
      <form class="stack" onSubmit=${onSubmit}>${children}</form>
    </div>
    <div class="card-art" aria-hidden="true"><div class="bubble"><img src="/icon.svg" alt="" class="avatar" /><div>
      <div class="top"><b>NoSignal</b><span>now</span></div>Your own push server is on the air.</div></div></div>
  </main>`;
}
const Submit = ({ busy, busyText, children }) => html`<button class="primary" disabled=${busy}>${busy ? busyText : html`${children}<${Icon} name="arrow-right" />`}</button>`;

export function SetUp({ onDone }) {
  const [form, setForm] = useState({ code: '', email: '', password: '' });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const save = useAction(async () => { await api('POST', '/api/setup', form); onDone(); });
  return html`<${Door} title="Create the owner account" onSubmit=${save.run} about=${html`The setup code is in the server's log. It proves that you run this server. With Docker, run <code>docker compose logs nosignal</code>.`}>
    <${Field} label="Setup code"><input class="code" value=${form.code} onInput=${set('code')} placeholder="XXXX-XXXX-XXXX" autocomplete="off" required /><//>
    <${Field} label="Email"><input type="email" value=${form.email} onInput=${set('email')} autocomplete="username" required /><//>
    <${Field} label="Password" hint="At least 12 characters."><input type="password" value=${form.password} onInput=${set('password')} autocomplete="new-password" minlength="12" required /><//>
    <${ErrorNote} error=${save.error} />
    <${Submit} busy=${save.busy} busyText="Creating…">Create account<//>
  <//>`;
}

export function Join({ token, onDone }) {
  const [password, setPassword] = useState('');
  const save = useAction(async () => { await api('POST', '/api/join', { token, password }); onDone(); });
  return html`<${Door} title="Choose a password" onSubmit=${save.run} about="You were invited to this panel. Next time, sign in with the email address the invitation was made for.">
    <${Field} label="Password" hint="At least 12 characters."><input type="password" value=${password} onInput=${(e) => setPassword(e.target.value)} autocomplete="new-password" minlength="12" required /><//>
    <${ErrorNote} error=${save.error} />
    <${Submit} busy=${save.busy} busyText="Joining…">Join<//>
  <//>`;
}

export function SignIn({ onDone }) {
  const [form, setForm] = useState({ email: '', password: '', code: '' });
  const [needsCode, setNeedsCode] = useState(false);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const enter = useAction(async () => {
    try {
      await api('POST', '/api/login', { email: form.email, password: form.password, ...(form.code ? { code: form.code } : {}) });
    } catch (error) {
      if (error.code === 'code_required' && !needsCode) return setNeedsCode(true);
      throw error;
    }
    onDone();
  });
  useEffect(() => { if (needsCode) document.getElementById('code').focus(); }, [needsCode]);
  return html`<${Door} title="Sign in" onSubmit=${enter.run}>
    <${Field} label="Email"><input type="email" value=${form.email} onInput=${set('email')} autocomplete="username" required /><//>
    <${Field} label="Password"><input type="password" value=${form.password} onInput=${set('password')} autocomplete="current-password" required /><//>
    ${needsCode && html`<${Field} label="Two-factor code" hint="The 6 digits from your authenticator app.">
      <input id="code" class="code" value=${form.code} onInput=${set('code')} inputmode="numeric" autocomplete="one-time-code" maxlength="7" required /><//>`}
    <${ErrorNote} error=${enter.error} />
    <${Submit} busy=${enter.busy} busyText="Signing in…">Sign in<//>
  <//>`;
}
