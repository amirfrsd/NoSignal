import { count, deviceName, Empty, html, Loaded, number, Page, Panel, Stat, useLoad, useRef, useState } from '/ui.js';
import { DayChart, Shares, Spark } from '/chart.js';
import { PERMISSIONS } from '/pages/people.js';

export const SENDING = [{ key: 'sent', name: 'Sent', color: 's1' }, { key: 'delivered', name: 'Delivered', color: 's2' }, { key: 'opened', name: 'Opened', color: 's3' }];
export const statsPath = (base, days) => `${base}/stats?days=${days}&offset=${-new Date().getTimezoneOffset()}`;
export const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : 'None yet');

function changeText(now, before, days) {
  if (!before) return 'No earlier period to compare';
  const change = Math.round(((now - before) / before) * 100);
  return `${change === 0 ? 'Same as' : `${change > 0 ? '+' : '−'}${number(Math.abs(change))}% vs`} the ${days} days before`;
}

export function Stats({ base, link }) {
  const [days, setDays] = useState(30);
  const load = useLoad(statsPath(base, days));
  // Keeps the old charts on screen, dimmed, while another period loads.
  const last = useRef();
  if (load.data) last.current = load.data;
  const data = load.data ?? (load.error ? undefined : last.current);
  const period = html`<div class="segments" role="group" aria-label="Period">${[7, 30, 90].map((n) => html`<button key=${n} aria-pressed=${days === n} onClick=${() => setDays(n)}>${n} days</button>`)}</div>`;
  return html`<${Page} title="Stats" actions=${period}>
    <${Loaded} load=${{ ...load, data }}>${(s) => html`<div class=${`stack ${load.data ? '' : 'stale'}`}><${Charts} s=${s} link=${link} /></div>`}<//>
  <//>`;
}

function Charts({ s, link }) {
  const { total: t, previous: p, devices } = s;
  const days = s.days.length;
  const anyDevices = devices.permission.length > 0;
  if (!anyDevices && !t.notifications && !p.notifications) {
    return html`<${Empty} icon="chart-no-axes-combined" title="Nothing to show yet" actions=${html`<a class="button" href=${link('guide')}>Open the setup guide</a>`}>Numbers appear once your app has devices and you send notifications.<//>`;
  }
  return html`
    <div class="cards">
      <${Stat} label="Sent" value=${number(t.sent)} note=${changeText(t.sent, p.sent, days)}><${Spark} values=${s.days.map((d) => d.sent)} color="s1" /><//>
      <${Stat} label="Delivered" value=${percent(t.delivered, t.sent)} note=${`${number(t.delivered)} confirmed by phones`}><${Spark} values=${s.days.map((d) => d.delivered)} color="s2" /><//>
      <${Stat} label="Opened" value=${percent(t.opened, t.sent)} note=${count(t.opened, 'open')}><${Spark} values=${s.days.map((d) => d.opened)} color="s3" /><//>
      <${Stat} label="Failed" value=${number(t.failed)} note=${`of ${number(t.sent + t.failed)} attempts`} />
    </div>
    <${Panel} title="Notifications" about="By the day they were sent.">
      ${t.sent ? html`<${DayChart} label="Notifications sent, delivered and opened per day" days=${s.days} series=${SENDING} />` : html`<p class="muted">Nothing was sent in this period.</p>`}
      <p class="muted small">Delivered is what phones report back, which needs the <a href=${link('guide?part=images')}>notification extension</a> in your app. Phones without it only count once the notification is opened. Silent notifications are never confirmed.</p>
    <//>
    <${Panel} title="New devices" about=${`${count(t.newDevices, 'device')} added in this period. ${number(devices.seenRecently)} opened your app.`}>
      ${t.newDevices ? html`<${DayChart} label="New devices per day" days=${s.days} series=${[{ key: 'newDevices', name: 'New devices', color: 's1' }]} kind="bar" />` : html`<p class="muted">No new devices in this period.</p>`}
    <//>
    ${anyDevices && html`<section class="stack"><div><h2>Your devices now</h2><p class="muted">Share of active devices.</p></div><div class="pair">
      <${Panel} title="Permission"><${Shares} items=${devices.permission.map((x) => ({ ...x, name: PERMISSIONS[x.name] }))} /><//>
      <${Panel} title="App version"><${Shares} items=${devices.appVersion} /><//>
      <${Panel} title="iOS version"><${Shares} items=${devices.osVersion} /><//>
      <${Panel} title="Model"><${Shares} items=${devices.model.map((x) => ({ ...x, name: x.name && deviceName(x.name) }))} /><//>
    </div></section>`}
    <details><summary>Show the numbers as a table</summary><div class="table"><table>
      <thead><tr><th>Day</th><th class="num">Notifications</th><th class="num">Sent</th><th class="num">Delivered</th><th class="num">Opened</th><th class="num">Failed</th><th class="num">New devices</th></tr></thead>
      <tbody>${[...s.days].reverse().map((d) => html`<tr key=${d.date}><td>${d.date}</td>${['notifications', 'sent', 'delivered', 'opened', 'failed', 'newDevices'].map((k) => html`<td class="num" key=${k}>${number(d[k])}</td>`)}</tr>`)}</tbody>
    </table></div></details>`;
}
