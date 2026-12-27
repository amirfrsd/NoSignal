import { html, useCallback, useEffect, useRef, useState } from '/vendor/preact.js';

export { html, useEffect, useRef, useState };

// ---- Talking to the server ----

export class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export async function api(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Can't reach the server. Check that it is running.", 'offline', 0);
  }
  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  const error = new ApiError(data?.error?.message ?? `The server answered with an error (${response.status}).`, data?.error?.code, response.status);
  if (error.code === 'signed_out') window.dispatchEvent(new Event('signed-out'));
  throw error;
}

/** Loads a path and reloads when it changes. Late answers for an old path are dropped. */
export function useLoad(path) {
  const [state, setState] = useState({});
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const data = await api('GET', path);
      if (turn === latest.current) setState({ path, data });
    } catch (error) {
      if (turn === latest.current) setState((old) => ({ path, error, data: old.path === path ? old.data : undefined }));
    }
  }, [path]);
  useEffect(() => {
    reload();
    return () => { latest.current++; };
  }, [reload]);
  const current = state.path === path ? state : {};
  return { data: current.data, error: current.error, reload };
}

/** For buttons and forms: runs one action at a time and keeps its error for display. */
export function useAction(work) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  async function run(event) {
    event?.preventDefault?.();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run, clear: () => setError(null) };
}

/** Follows a value, but only after it has stopped changing. */
export function useSettled(value, delay = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

export function toast(message) {
  window.dispatchEvent(new CustomEvent('toast', { detail: message }));
}

export function Toasts() {
  const [message, setMessage] = useState('');
  useEffect(() => {
    let timer;
    const show = (event) => {
      setMessage(event.detail);
      clearTimeout(timer);
      timer = setTimeout(() => setMessage(''), 4000);
    };
    window.addEventListener('toast', show);
    return () => { window.removeEventListener('toast', show); clearTimeout(timer); };
  }, []);
  return html`<div role="status">${message && html`<div class="toast">${message}</div>`}</div>`;
}

// ---- Page parts ----

export function Page({ title, back, actions, children }) {
  const heading = useRef();
  useEffect(() => {
    document.title = `${title} · NoSignal`;
  }, [title]);
  // Moves screen readers and the keyboard to the new page after navigating.
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return html`
    ${back && html`<a class="back" href=${back.href}>← ${back.label}</a>`}
    <div class="head"><h1 tabindex="-1" ref=${heading}>${title}</h1>${actions && html`<div class="row">${actions}</div>`}</div>
    ${children}`;
}

export function Panel({ title, about, danger, children }) {
  return html`<section class=${danger ? 'panel danger' : 'panel'}>
    ${title && html`<header><h2>${title}</h2>${about && html`<p>${about}</p>`}</header>`}
    ${children}
  </section>`;
}

export const ErrorNote = ({ error }) => (error ? html`<div class="note bad" role="alert">${error.message}</div>` : null);

/** Shows loading or an error until `load` has data, then the children. */
export function Loaded({ load, children }) {
  if (load.data !== undefined) return html`<${ErrorNote} error=${load.error} />${children(load.data)}`;
  if (load.error) return html`<div class="stack"><${ErrorNote} error=${load.error} /><div><button onClick=${load.reload}>Try again</button></div></div>`;
  return html`<p class="loading" role="status">Loading…</p>`;
}

export const Empty = ({ title, children, actions }) =>
  html`<div class="panel empty"><h2>${title}</h2><p>${children}</p>${actions && html`<div class="row">${actions}</div>`}</div>`;

export const Field = ({ label, hint, children }) =>
  html`<label class="field"><span>${label}</span>${children}${hint && html`<small>${hint}</small>`}</label>`;

export const Options = ({ label, name, value, onChange, options }) => html`<fieldset>
  <legend>${label}</legend>
  <div class="options">${options.map(([key, text]) => html`<label class="check" key=${key}>
    <input type="radio" name=${name} checked=${value === key} onChange=${() => onChange(key)} />${text}
  </label>`)}</div>
</fieldset>`;

export function Copy({ text, small = true }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast('Copying was blocked by the browser. Select the text instead.');
    }
  }
  return html`<button type="button" class=${small ? 'small' : ''} onClick=${copy}>${copied ? 'Copied' : 'Copy'}</button>`;
}

export const Secret = ({ value }) => html`<div class="secret"><code>${value}</code><${Copy} text=${value} /></div>`;
export const Code = ({ children }) => html`<div class="code-block"><pre tabindex="0"><code>${children}</code></pre><${Copy} text=${children} /></div>`;

/** The browser's own dialog element: it traps focus and closes with Escape. */
export function Dialog({ title, onClose, children }) {
  const ref = useRef();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return html`<dialog ref=${ref} aria-label=${title} onCancel=${(e) => { e.preventDefault(); onClose(); }}><h2>${title}</h2>${children}</dialog>`;
}

/** Asks before something that can't be undone. With `typeToConfirm`, the text must be typed first. */
export function Confirm({ title, action, danger, typeToConfirm, onConfirm, onClose, children }) {
  const [typed, setTyped] = useState('');
  const { busy, error, run } = useAction(async () => { await onConfirm(); onClose(); });
  return html`<${Dialog} title=${title} onClose=${onClose}>
    <form class="stack" onSubmit=${run}>
      <div>${children}</div>
      ${typeToConfirm && html`<${Field} label=${`Type “${typeToConfirm}” to confirm`}>
        <input value=${typed} onInput=${(e) => setTyped(e.target.value)} autocomplete="off" /><//>`}
      <${ErrorNote} error=${error} />
      <div class="actions">
        <button type="button" onClick=${onClose}>Cancel</button>
        <button class=${danger ? 'danger' : 'primary'} disabled=${busy || (typeToConfirm && typed !== typeToConfirm)}>${busy ? 'Working…' : action}</button>
      </div>
    </form>
  <//>`;
}

export function Pager({ page, pageSize, total, onPage }) {
  if (total <= pageSize) return null;
  const last = Math.ceil(total / pageSize) - 1;
  return html`<nav class="row" aria-label="Pages">
    <button disabled=${page === 0} onClick=${() => onPage(page - 1)}>Previous</button>
    <span class="muted">${page * pageSize + 1} to ${Math.min(total, (page + 1) * pageSize)} of ${number(total)}</span>
    <button disabled=${page >= last} onClick=${() => onPage(page + 1)}>Next</button>
  </nav>`;
}

// ---- Words and numbers ----

export const number = (n) => n.toLocaleString();
export const count = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
export const dateTime = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const ENVIRONMENTS = { sandbox: 'Sandbox', production: 'Production', both: 'Sandbox and Production' };

export function ago(ms) {
  const seconds = (ms - Date.now()) / 1000;
  const units = [['day', 86_400], ['hour', 3600], ['minute', 60]];
  const [unit, size] = units.find(([, s]) => Math.abs(seconds) >= s) ?? [];
  if (!unit) return 'just now';
  if (Math.abs(seconds) > 30 * 86_400) return new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
  return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(Math.round(seconds / size), unit);
}
export const Ago = ({ at }) => html`<time datetime=${new Date(at).toISOString()} title=${dateTime(at)}>${ago(at)}</time>`;

export const Status = ({ tone = '', children }) => html`<span class=${`status ${tone}`}>${children}</span>`;

export function messageTitle(message) {
  if (message.silent) return 'Silent notification';
  if (message.payload) {
    const alert = message.payload.aps?.alert;
    return (typeof alert === 'string' ? alert : alert?.title ?? alert?.body) || 'Custom payload';
  }
  return message.title || message.body || (message.badge !== undefined ? `Badge: ${message.badge}` : 'Untitled');
}

export function audienceText(audience) {
  const where = audience.environment ? ` (${ENVIRONMENTS[audience.environment]} only)` : '';
  if (audience.all) return `Everyone${where}`;
  if (audience.userIds) return `${audience.userIds.length === 1 ? `User ${audience.userIds[0]}` : count(audience.userIds.length, 'user')}${where}`;
  if (audience.deviceIds) return `${count(audience.deviceIds.length, 'device')}${where}`;
  return `${Object.entries(audience.tags).map(([k, v]) => `${k} = ${v}`).join(' and ')}${where}`;
}

const REASONS = {
  NoBundleId: 'No bundle ID is saved. Add it in Settings.',
  NoCredential: 'There is no Apple key or certificate for this environment. Add one in Settings.',
  InvalidProviderToken: 'Apple refused the .p8 key. Check the Key ID and Team ID, and that the key was not revoked.',
  MissingProviderToken: 'Apple did not receive a key. Add the .p8 or .p12 again in Settings.',
  ExpiredProviderToken: "Apple says the request was too old. Check that the server's clock is right.",
  BadCertificate: 'Apple refused the certificate. It may have been revoked.',
  BadCertificateEnvironment: 'The certificate belongs to the other environment (Sandbox or Production).',
  BadEnvironmentKeyIdInToken: 'The .p8 key is limited to the other environment (Sandbox or Production).',
  UnrelatedKeyIdInToken: 'The Key ID does not belong to this team or bundle ID.',
  TopicDisallowed: 'The key or certificate is not allowed to send to this bundle ID.',
  BadTopic: 'Apple does not know this bundle ID.',
  MissingTopic: 'The certificate covers several apps and Apple could not tell which one.',
  DeviceTokenNotForTopic: 'These devices belong to an app with another bundle ID.',
  BadDeviceToken: "Apple does not recognise the device token. Often a Sandbox token sent to Production, or the reverse. The device was switched off until the app checks in again.",
  Unregistered: 'The app was removed from the device. It was switched off until the app checks in again.',
  ExpiredToken: 'The device token has expired. It was switched off until the app checks in again.',
  PayloadTooLarge: 'The notification is over 4 KB.',
  TooManyRequests: 'Too many notifications to the same device in a short time.',
  TooManyProviderTokenUpdates: 'Apple is limiting this key. Another server may be using it too.',
  Forbidden: 'Apple refused the key or certificate.',
  ConnectionFailed: "Could not connect to Apple. The server's firewall must allow outgoing connections on port 443.",
  Timeout: 'Apple did not answer in time.',
  ServiceUnavailable: 'Apple was temporarily unavailable.',
  InternalServerError: 'Apple had a temporary error.',
  Expired: 'It expired before it could be sent.',
};
export const reasonText = (reason) => REASONS[reason] ?? `Apple answered “${reason}”.`;
