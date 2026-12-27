import { api, ErrorNote, Field, html, useAction, useEffect, useState } from '/ui.js';

const Brand = () => html`<div class="brand"><img src="/icon.svg" alt="" />NoSignal</div>`;

export function SetUp({ onDone }) {
  const [form, setForm] = useState({ code: '', email: '', password: '' });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const save = useAction(async () => { await api('POST', '/api/setup', form); onDone(); });
  useEffect(() => { document.title = 'Set up · NoSignal'; }, []);
  return html`<main class="door">
    <${Brand} />
    <form class="panel stack" onSubmit=${save.run}>
      <header><h1>Create the admin account</h1></header>
      <p class="muted">The setup code is in the server's log. It proves that you run this server. With Docker, run <code>docker compose logs nosignal</code>.</p>
      <${Field} label="Setup code"><input class="code" value=${form.code} onInput=${set('code')} placeholder="XXXX-XXXX-XXXX" autocomplete="off" required /><//>
      <${Field} label="Email"><input type="email" value=${form.email} onInput=${set('email')} autocomplete="username" required /><//>
      <${Field} label="Password" hint="At least 12 characters."><input type="password" value=${form.password} onInput=${set('password')} autocomplete="new-password" minlength="12" required /><//>
      <${ErrorNote} error=${save.error} />
      <button class="primary" disabled=${save.busy}>${save.busy ? 'Creating…' : 'Create account'}</button>
    </form>
  </main>`;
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
  useEffect(() => { document.title = 'Sign in · NoSignal'; }, []);
  useEffect(() => { if (needsCode) document.getElementById('code').focus(); }, [needsCode]);
  return html`<main class="door">
    <${Brand} />
    <form class="panel stack" onSubmit=${enter.run}>
      <h1>Sign in</h1>
      <${Field} label="Email"><input type="email" value=${form.email} onInput=${set('email')} autocomplete="username" required /><//>
      <${Field} label="Password"><input type="password" value=${form.password} onInput=${set('password')} autocomplete="current-password" required /><//>
      ${needsCode && html`<${Field} label="Two-factor code" hint="The 6 digits from your authenticator app.">
        <input id="code" class="code" value=${form.code} onInput=${set('code')} inputmode="numeric" autocomplete="one-time-code" maxlength="7" required /><//>`}
      <${ErrorNote} error=${enter.error} />
      <button class="primary" disabled=${enter.busy}>${enter.busy ? 'Signing in…' : 'Sign in'}</button>
    </form>
  </main>`;
}
