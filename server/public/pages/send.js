import {
  api, audienceText, Avatar, Confirm, count, dateTime, ErrorNote, Field, html, Icon, Loaded, Note, number, Options, Page, Panel, toast, useEffect, useLoad, useSettled, useState,
} from '/ui.js';

const BLANK = {
  type: 'normal', title: '', subtitle: '', body: '', image: '', sound: 'default', badge: '', threadId: '', category: '', interruptionLevel: '', relevanceScore: '',
  collapseId: '', priority: '', expiresIn: '', data: '', payload: '{\n  "aps": {\n    "alert": {\n      "title": "Hello",\n      "body": "World"\n    }\n  }\n}',
  audience: 'all', userIds: '', deviceIds: '', tags: '', environment: '', when: 'now', at: '',
};
const TEXT = ['title', 'subtitle', 'body', 'image', 'sound', 'threadId', 'category', 'interruptionLevel'];
const lines = (text) => [...new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean))];

function json(text, what) {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${what} is not valid JSON: ${error.message}`);
  }
}

function toMessage(f) {
  const message = {};
  if (f.type === 'custom') message.payload = json(f.payload, 'The payload');
  else {
    if (f.type === 'silent') message.silent = true;
    else {
      for (const key of TEXT) if (f[key].trim()) message[key] = f[key];
      if (f.badge !== '') message.badge = Number(f.badge);
      if (f.relevanceScore !== '') message.relevanceScore = Number(f.relevanceScore);
    }
    if (f.data.trim()) message.data = json(f.data, 'Custom data');
  }
  if (f.collapseId.trim()) message.collapseId = f.collapseId.trim();
  if (f.priority) message.priority = Number(f.priority);
  if (f.expiresIn !== '') message.expiresIn = Number(f.expiresIn);
  return message;
}

/** Null while the form doesn't name anyone yet. */
function toAudience(f) {
  const audience = f.environment ? { environment: f.environment } : {};
  if (f.audience === 'all') return { ...audience, all: true };
  if (f.audience === 'tags') {
    const tags = {};
    for (const line of f.tags.split('\n').filter((l) => l.trim())) {
      const at = line.indexOf('=');
      if (at < 1) throw new Error(`Write tags as name = value. This line has no "=": ${line.trim()}`);
      tags[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
    return Object.keys(tags).length ? { ...audience, tags } : null;
  }
  const ids = lines(f[f.audience]);
  return ids.length ? { ...audience, [f.audience]: ids } : null;
}

function fromSaved({ message: m, audience: a }) {
  const text = (value) => (value === undefined ? '' : String(value));
  const form = { ...BLANK, type: m.payload ? 'custom' : m.silent ? 'silent' : 'normal' };
  for (const key of [...TEXT, 'badge', 'relevanceScore', 'collapseId', 'priority', 'expiresIn']) form[key] = text(m[key]);
  if (m.data) form.data = JSON.stringify(m.data, null, 2);
  if (m.payload) form.payload = JSON.stringify(m.payload, null, 2);
  form.environment = a.environment ?? '';
  form.audience = ['userIds', 'deviceIds', 'tags'].find((key) => a[key]) ?? 'all';
  if (a.userIds) form.userIds = a.userIds.join('\n');
  if (a.deviceIds) form.deviceIds = a.deviceIds.join('\n');
  if (a.tags) form.tags = Object.entries(a.tags).map(([k, v]) => `${k} = ${v}`).join('\n');
  return form;
}

export function Send(props) {
  const { base, query } = props;
  if (query.get('copy')) return html`<${Copied} ...${props} path=${`${base}/notifications/${encodeURIComponent(query.get('copy'))}`} />`;
  const initial = { ...BLANK };
  if (query.get('user')) Object.assign(initial, { audience: 'userIds', userIds: query.get('user') });
  if (query.get('device')) Object.assign(initial, { audience: 'deviceIds', deviceIds: query.get('device') });
  return html`<${Compose} ...${props} initial=${initial} />`;
}
function Copied({ path, ...props }) {
  const load = useLoad(path);
  return html`<${Loaded} load=${load}>${(saved) => html`<${Compose} ...${props} initial=${fromSaved(saved)} />`}<//>`;
}

/** Runs `work` and returns [value, error message], so half-typed input doesn't break the page. */
function attempt(work) {
  try {
    return [work(), null];
  } catch (error) {
    return [null, error.message];
  }
}

function Compose({ app, base, link, initial }) {
  const [form, setForm] = useState(initial);
  const [confirming, setConfirming] = useState(null);
  const [problem, setProblem] = useState(null);
  const [preview, setPreview] = useState({});
  const [reach, setReach] = useState(null);
  const tags = useLoad(`${base}/tags`);
  const put = (key, value) => { setProblem(null); setForm((old) => ({ ...old, [key]: value })); };
  const bind = (key) => ({ value: form[key], onInput: (e) => put(key, e.target.value) });

  const [message, messageError] = attempt(() => toMessage(form));
  const [audience, audienceError] = attempt(() => toAudience(form));
  const isEmpty = form.type === 'normal' && !form.title.trim() && !form.body.trim() && form.badge === '';
  const messageKey = useSettled(message && !isEmpty ? JSON.stringify(message) : '');
  const audienceKey = useSettled(audience ? JSON.stringify(audience) : '');

  useEffect(() => {
    let stale = false;
    if (!messageKey) setPreview({});
    else api('POST', `${base}/preview`, JSON.parse(messageKey)).then((data) => !stale && setPreview({ data }), (error) => !stale && setPreview({ error }));
    return () => { stale = true; };
  }, [messageKey]);
  useEffect(() => {
    let stale = false;
    setReach(null);
    if (audienceKey) api('POST', `${base}/audience`, JSON.parse(audienceKey)).then((data) => !stale && setReach(data.devices), () => {});
    return () => { stale = true; };
  }, [audienceKey]);

  async function review(event) {
    event.preventDefault();
    try {
      if (isEmpty) throw new Error('Add a title or a message.');
      const request = { message: toMessage(form), audience: toAudience(form) };
      if (!request.audience) throw new Error('Choose who should get it.');
      if (form.when === 'later') {
        const at = new Date(form.at);
        if (!form.at || Number.isNaN(at.getTime())) throw new Error('Choose a date and time.');
        if (at < Date.now()) throw new Error('That time has already passed.');
        request.scheduledAt = at.toISOString();
      }
      await api('POST', `${base}/preview`, request.message);
      const { devices } = await api('POST', `${base}/audience`, request.audience);
      setConfirming({ request, devices });
    } catch (error) {
      setProblem(error);
    }
  }

  async function send() {
    const { id } = await api('POST', `${base}/notifications`, confirming.request);
    toast(confirming.request.scheduledAt ? 'Scheduled' : 'Sending');
    location.hash = link(`notification/${id}`);
  }

  const ready = app.ios.bundleId && app.ios.credentials.length > 0;
  return html`<${Page} title="Send a notification">
    <form class="compose" onSubmit=${review}>
      <div class="stack">
        ${!ready && html`<${Note} tone="warn">This app has no Apple key yet, so sending will fail. <a href=${link('settings')}>Add one in Settings</a>.<//>`}
        <${Panel} title="Audience"><div class="stack">
          <${Options} label="Send to" name="audience" value=${form.audience} onChange=${(v) => put('audience', v)}
            options=${[['all', 'Everyone', 'bell'], ['userIds', 'Specific users', 'users'], ['tags', 'Users with tags', 'tag'], ['deviceIds', 'Specific devices', 'smartphone']]} />
          ${form.audience === 'userIds' && html`<${Field} label="User IDs" hint="One per line, or separated by commas."><textarea rows="3" ...${bind('userIds')}></textarea><//>`}
          ${form.audience === 'deviceIds' && html`<${Field} label="Device IDs" hint="One per line. You find the ID on the device's page."><textarea class="code" rows="2" ...${bind('deviceIds')}></textarea><//>`}
          ${form.audience === 'tags' && html`<${Field} label="Tags" hint="One per line. A device must have all of them."><textarea class="code" rows="3" placeholder="plan = pro" ...${bind('tags')}></textarea><//>
            ${tags.data?.length > 0 && html`<div class="chips" role="group" aria-label="Add a tag your devices have">${tags.data.slice(0, 20).map((t) => html`
              <button type="button" class="small" key=${`${t.key}=${t.value}`} onClick=${() => put('tags', `${form.tags.trim()}\n${t.key} = ${t.value}`.trim())}>${t.key} = ${t.value} (${number(t.devices)})</button>`)}</div>`}`}
          <${Field} label="Environment" hint="Sandbox is for builds run from Xcode. TestFlight and the App Store use Production.">
            <select value=${form.environment} onChange=${(e) => put('environment', e.target.value)}><option value="">Both</option><option value="sandbox">Sandbox only</option><option value="production">Production only</option></select><//>
        </div><//>

        <${Panel} title="Content"><div class="stack">
          <${Options} label="Type" name="type" value=${form.type} onChange=${(v) => put('type', v)} options=${[['normal', 'Notification'], ['silent', 'Silent'], ['custom', 'Custom JSON payload']]} />
          ${form.type === 'normal' && html`
            <${Field} label="Title"><input ...${bind('title')} maxlength="1000" /><//>
            <${Field} label="Subtitle (optional)"><input ...${bind('subtitle')} maxlength="1000" /><//>
            <${Field} label="Message"><textarea rows="3" ...${bind('body')} maxlength="4000"></textarea><//>
            <${Field} label="Image address (optional)" hint="Starts with https://. Your app needs the notification extension from the setup guide."><input type="url" ...${bind('image')} /><//>`}
          ${form.type === 'silent' && html`<p class="muted">Shows nothing. It wakes your app in the background so it can update. iOS limits how often this works.</p>`}
          ${form.type === 'custom' && html`<${Field} label="Payload" hint="Sent to Apple exactly as written, plus a small “nosignal” field used to count opens."><textarea class="code" rows="12" spellcheck=${false} ...${bind('payload')}></textarea><//>`}
          ${form.type !== 'custom' && html`<${Field} label="Custom data (optional)" hint="A JSON object. Your app gets it when the notification is opened."><textarea class="code" rows="3" spellcheck=${false} placeholder='{ "orderId": 1234 }' ...${bind('data')}></textarea><//>`}
          <details><summary>More options</summary><div class="fields">
            ${form.type === 'normal' && html`
              <${Field} label="Sound" hint="“default”, or a sound file in your app. Empty is silent."><input ...${bind('sound')} /><//>
              <${Field} label="Badge" hint="Number on the app icon. 0 removes it."><input type="number" min="0" ...${bind('badge')} /><//>
              <${Field} label="Importance"><select value=${form.interruptionLevel} onChange=${(e) => put('interruptionLevel', e.target.value)}>
                <option value="">Normal</option><option value="passive">Passive: no sound or screen wake</option><option value="time-sensitive">Time sensitive: can break through Focus</option><option value="critical">Critical: needs Apple's approval</option></select><//>
              <${Field} label="Group" hint="Notifications with the same group are stacked together."><input ...${bind('threadId')} /><//>
              <${Field} label="Category" hint="Shows the buttons your app defined for this category."><input ...${bind('category')} /><//>
              <${Field} label="Summary rank" hint="0 to 1. Higher comes first in the notification summary."><input type="number" min="0" max="1" step="0.01" ...${bind('relevanceScore')} /><//>`}
            <${Field} label="Replace ID" hint="A new notification with the same ID replaces the old one."><input ...${bind('collapseId')} maxlength="64" /><//>
            <${Field} label="Priority"><select value=${form.priority} onChange=${(e) => put('priority', e.target.value)}>
              <option value="">Automatic</option>${form.type !== 'silent' && html`<option value="10">Right away</option>`}<option value="5">Save battery</option><option value="1">Lowest</option></select><//>
            <${Field} label="If the device is offline"><select value=${form.expiresIn} onChange=${(e) => put('expiresIn', e.target.value)}>
              <option value="">Let Apple decide</option><option value="0">Don't try again</option><option value="3600">Keep trying for 1 hour</option><option value="86400">Keep trying for 1 day</option><option value="604800">Keep trying for 1 week</option>
              ${!['', '0', '3600', '86400', '604800'].includes(form.expiresIn) && html`<option value=${form.expiresIn}>Keep trying for ${form.expiresIn} seconds</option>`}</select><//>
          </div></details>
        </div><//>

        <${Panel} title="When"><div class="stack">
          <${Options} label="Send" name="when" value=${form.when} onChange=${(v) => put('when', v)} options=${[['now', 'Now', 'send'], ['later', 'Later', 'calendar-clock']]} />
          ${form.when === 'later' && html`<${Field} label="Date and time" hint=${`In your time zone, ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`}><input type="datetime-local" ...${bind('at')} /><//>`}
        </div><//>
        <${ErrorNote} error=${problem} />
        <div class="sendbar"><span role="status">${audienceError ?? (reach === null ? (audience ? 'Counting…' : 'No one chosen yet') : `Reaches ${count(reach, 'device')}`)}</span>
          <button class="primary">${form.when === 'later' ? 'Schedule' : 'Send'}…</button></div>
      </div>

      <aside class="stack" aria-label="Preview">
        <${Phone} app=${app} form=${form} isEmpty=${isEmpty} message=${message} />
        ${messageError ? html`<${Note} tone="bad">${messageError}<//>` : html`<${ErrorNote} error=${preview.error} />`}
        ${preview.data && !messageError && html`<details open=${form.type !== 'normal'}><summary>Payload, ${number(preview.data.bytes)} of ${number(preview.data.limit)} bytes</summary><pre tabindex="0">${JSON.stringify(preview.data.payload, null, 2)}</pre></details>`}
      </aside>
    </form>
    ${confirming && html`<${Confirm} title=${confirming.request.scheduledAt ? 'Schedule this notification?' : 'Send this notification?'}
      action=${confirming.request.scheduledAt ? 'Schedule' : `Send to ${count(confirming.devices, 'device')}`} onClose=${() => setConfirming(null)} onConfirm=${send}>
      <dl><dt>To</dt><dd>${audienceText(confirming.request.audience)}, ${count(confirming.devices, 'device')}</dd>
        ${confirming.request.scheduledAt && html`<dt>At</dt><dd>${dateTime(Date.parse(confirming.request.scheduledAt))}. The audience is worked out at that moment.</dd>`}</dl>
      ${confirming.devices === 0 && html`<br /><${Note} tone="warn">Nobody matches this audience right now.<//>`}
    <//>`}
  <//>`;
}

/** What the lock screen will roughly look like. */
function Phone({ app, form, isEmpty, message }) {
  const now = new Date();
  const alert = message?.payload?.aps?.alert;
  const shown = form.type === 'silent' ? null
    : form.type === 'normal' ? { title: form.title || (isEmpty ? 'Title' : ''), subtitle: form.subtitle, body: form.body || (isEmpty ? 'Your message' : ''), image: form.image }
    : alert && (typeof alert === 'string' ? { body: alert } : alert);
  const text = (value) => (typeof value === 'string' ? value : '');
  return html`<div class="phone">
    <div class="island"></div>
    <div class="date">${now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</div>
    <div class="clock">${now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }).replace(/\s?[AP]M$/i, '')}</div>
    ${shown ? html`<div class="bubble"><${Avatar} text=${app.name} /><div>
      <div class="top"><b>${text(shown.title) || app.name}</b><span>now</span></div>
      ${text(shown.subtitle) && html`<div><b>${shown.subtitle}</b></div>`}${text(shown.body)}
      ${/^https:\/\/\S+$/.test(shown.image) && html`<img src=${shown.image} alt="" referrerpolicy="no-referrer" />`}
    </div></div>` : html`<p class="quiet">Nothing is shown on the phone.</p>`}
  </div>`;
}
