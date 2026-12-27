import { count, html, Loaded, number, Page, Panel, useLoad } from '/ui.js';
import { appState } from '/pages/apps.js';
import { NotificationTable } from '/pages/history.js';
import { DayChart } from '/chart.js';
import { SENDING, statsPath } from '/pages/stats.js';

export function Overview({ app, base, link }) {
  const history = useLoad(`${base}/notifications`);
  const stats = useLoad(statsPath(base, 30));
  const [tone, text] = appState(app);
  return html`<${Page} title=${app.name} actions=${html`<a class="button primary" href=${link('send')}>Send a notification</a>`}>
    <div class="stack">
      ${tone !== 'good' && app.ios.credentials.length > 0 && app.ios.bundleId && html`<div class=${`note ${tone}`}>${text}. <a href=${link('settings')}>Replace it in Settings</a>.</div>`}
      <div class="figures">
        <div><strong>${number(app.devices.users)}</strong>${app.devices.users === 1 ? 'user' : 'users'}</div>
        <div><strong>${number(app.devices.total)}</strong>${app.devices.total === 1 ? 'device' : 'devices'}</div>
        <div><strong>${number(app.devices.reachable)}</strong>subscribed</div>
      </div>
      <${Loaded} load=${history}>${(h) => {
        const steps = [
          [!!app.ios.bundleId && app.ios.credentials.length > 0, 'Add the bundle ID and an Apple key', html`Upload a <code>.p8</code> or <code>.p12</code> in <a href=${link('settings')}>Settings</a>.`],
          [app.devices.total > 0, 'Add the SDK to your iOS app', html`The <a href=${link('guide')}>setup guide</a> has the code, with this app's key filled in.`],
          [h.total > 0, 'Send your first notification', html`Try it on <a href=${link('devices')}>one device</a> first.`],
        ];
        const left = steps.filter(([done]) => !done).length;
        return html`
          ${left > 0 && html`<${Panel} title="Get started" about=${`${count(left, 'step')} left.`}>
            <ol class="steps">${steps.map(([done, title, about], i) => html`<li key=${i} class=${done ? 'done' : ''}>
              <span class="mark" aria-hidden="true">${done ? '✓' : i + 1}</span>
              <div><strong>${title}</strong>${done ? html`<br /><span>Done</span>` : html`<br /><span>${about}</span>`}</div>
            </li>`)}</ol>
          <//>`}
          ${stats.data?.total.sent > 0 && html`<${Panel} title="Last 30 days" about=${html`By the day notifications were sent. <a href=${link('stats')}>All stats</a>`}>
            <${DayChart} label="Notifications sent, delivered and opened per day" days=${stats.data.days} series=${SENDING} /><//>`}
          ${h.total > 0 && html`<section class="stack"><div class="row spread"><h2>Latest notifications</h2><a href=${link('history')}>All history</a></div>
            <${NotificationTable} items=${h.items.slice(0, 5)} link=${link} /></section>`}`;
      }}<//>
    </div>
  <//>`;
}
