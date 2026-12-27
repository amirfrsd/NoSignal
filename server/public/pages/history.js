import { percent } from '/pages/stats.js';
import {
  Ago, api, audienceText, can, Confirm, count, dateTime, Empty, html, Icon, Loaded, messageTitle, Note, number, Page, Pager, Panel, reasonText, Stat, Status, toast, useEffect, useLoad, useState,
} from '/ui.js';

const STATES = { scheduled: ['warn', 'Scheduled'], sending: ['warn', 'Sending'], done: ['good', 'Finished'], cancelled: ['', 'Cancelled'] };

function State({ n }) {
  let [tone, text] = STATES[n.status];
  if (n.status === 'done' && !n.total) [tone, text] = ['', 'No devices matched'];
  else if (n.status === 'done' && !n.sent) [tone, text] = ['bad', 'Failed'];
  return html`<${Status} tone=${tone}>${text}<//>`;
}

export const NotificationTable = ({ items, link }) => html`<div class="table"><table>
  <thead><tr><th>Notification</th><th>Audience</th><th>Status</th><th>When</th><th class="num">Sent</th><th class="num">Failed</th><th class="num">Delivered</th><th class="num">Opened</th></tr></thead>
  <tbody>${items.map((n) => html`<tr key=${n.id}>
    <td class="title"><a href=${link(`notification/${n.id}`)}>${messageTitle(n.message)}</a></td>
    <td>${audienceText(n.audience)}</td>
    <td><${State} n=${n} /></td>
    <td class="nowrap"><${Ago} at=${n.scheduledAt} /></td>
    <td class="num">${number(n.sent)}</td><td class="num">${number(n.failed)}</td><td class="num">${number(n.delivered)}</td><td class="num">${number(n.opened)}</td>
  </tr>`)}</tbody>
</table></div>`;

export function History({ app, base, link }) {
  const [page, setPage] = useState(0);
  const load = useLoad(`${base}/notifications?page=${page}`);
  return html`<${Page} title="History">
    <${Loaded} load=${load}>${(h) => (h.total ? html`<div class="stack">
      <${NotificationTable} items=${h.items} link=${link} />
      <${Pager} page=${page} pageSize=${h.pageSize} total=${h.total} onPage=${setPage} />
      <p class="muted small">Sent means Apple accepted it. Delivered means the phone confirmed it, which needs the <a href=${link('guide?part=images')}>notification extension</a> in your app.</p>
    </div>` : html`<${Empty} icon="history" title="Nothing sent yet" actions=${can(app, 'send') && html`<a class="button primary" href=${link('send')}><${Icon} name="send" />Send a notification</a>`}>Notifications from the panel and from your backend both appear here.<//>`)}<//>
  <//>`;
}

export function Notification({ app, base, link, item }) {
  const load = useLoad(`${base}/notifications/${encodeURIComponent(item)}`);
  const [cancelling, setCancelling] = useState(false);
  const moving = load.data && (load.data.status === 'sending' || (load.data.status === 'scheduled' && load.data.scheduledAt < Date.now() + 5000));
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(load.reload, 1500);
    return () => clearInterval(timer);
  }, [moving, load.reload]);

  return html`<${Loaded} load=${load}>${(n) => html`<${Page} title=${messageTitle(n.message)} back=${{ href: link('history'), label: 'History' }} actions=${can(app, 'send') && html`
      ${n.status === 'scheduled' && html`<button class="danger" onClick=${() => setCancelling(true)}>Cancel sending</button>`}
      <a class="button" href=${link(`send?copy=${n.id}`)}>Use again</a>`}>
    <div class="stack">
      <div class="cards" aria-live="polite">
        <${Stat} label="Sent" value=${number(n.sent)} note=${`of ${count(n.total, 'device')}`} />
        <${Stat} label="Delivered" value=${number(n.delivered)} note=${n.sent > 0 && percent(n.delivered, n.sent)} />
        <${Stat} label="Opened" value=${number(n.opened)} note=${n.sent > 0 && percent(n.opened, n.sent)} />
        <${Stat} label="Failed" value=${number(n.failed)} />
      </div>
      ${n.failures.length > 0 && html`<${Panel} title="Why some failed">
        <dl>${n.failures.map((f) => html`<dt key=${f.reason}>${count(f.devices, 'device')}</dt><dd>${reasonText(f.reason)}</dd>`)}</dl>
      <//>`}
      ${n.retrying.map((r) => html`<${Note} tone="warn" key=${r.reason}>${count(r.devices, 'device')} waiting to try again ${r.nextAt > Date.now() ? `at ${dateTime(r.nextAt)}` : 'now'}. ${reasonText(r.reason)}<//>`)}
      <div class="pair"><${Panel} title="Details">
        <dl>
          <dt>Status</dt><dd><${State} n=${n} /></dd>
          <dt>Audience</dt><dd>${audienceText(n.audience)}</dd>
          <dt>${n.status === 'scheduled' ? 'Will be sent' : 'Sent'}</dt><dd>${dateTime(n.scheduledAt)}</dd>
          <dt>Sent from</dt><dd>${n.source === 'api' ? 'Your backend' : 'This panel'}</dd>
          <dt>ID</dt><dd class="mono">${n.id}</dd>
        </dl>
      <//>
      <${Panel} title="Content"><pre tabindex="0">${JSON.stringify(n.message, null, 2)}</pre><//></div>
    </div>
    ${cancelling && html`<${Confirm} title="Cancel this notification?" action="Cancel sending" danger onClose=${() => setCancelling(false)}
      onConfirm=${async () => { await api('POST', `${base}/notifications/${n.id}/cancel`); await load.reload(); toast('Cancelled'); }}>It will not be sent to anyone.<//>`}
  <//>`}<//>`;
}
