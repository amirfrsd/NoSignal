import { html, useEffect, useRef, useState } from '/ui.js';

const LEFT = 46, RIGHT = 12, TOP = 10, BOTTOM = 26, HEIGHT = 260;
const compact = (n) => (n < 10_000 ? n.toLocaleString() : n.toLocaleString(undefined, { notation: 'compact' }));
const dayText = (date, options = { day: 'numeric', month: 'short' }) => new Date(`${date}T12:00:00`).toLocaleDateString(undefined, options);

/** Round steps (1, 2, 5, 10, 20...) that cover the largest value in about four lines. */
function scale(max) {
  if (max <= 4) return { top: 4, step: max <= 2 ? 2 : 1 };
  const rough = max / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].find((m) => m * power >= rough) * power;
  return { top: Math.ceil(max / step) * step, step };
}

/** A smooth line through every point that never swings past them, so nothing dips below zero. */
function curve(points) {
  const slope = (a, b) => (b[1] - a[1]) / (b[0] - a[0]);
  const tangent = points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return 0;
    const before = slope(points[i - 1], p);
    const after = slope(p, points[i + 1]);
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  return points.map(([px, py], i) => {
    if (!i) return `M${px} ${py}`;
    const [ox, oy] = points[i - 1];
    const third = (px - ox) / 3;
    return `C${ox + third} ${oy + tangent[i - 1] * third} ${px - third} ${py - tangent[i] * third} ${px} ${py}`;
  }).join('');
}

/** The shape of a trend beside a number. The chart below it has the details. */
export function Spark({ values, color = 's1' }) {
  const top = Math.max(1, ...values);
  const points = values.map((v, i) => [2 + (i * 84) / Math.max(1, values.length - 1), 34 - (v / top) * 30]);
  return html`<svg class=${`spark ${color}`} width="88" height="36" aria-hidden="true"><path class="line" d=${curve(points)} /></svg>`;
}

function useWidth(ref) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return width;
}

/** One value per day and series. `kind` is "line" or "bar"; bars are for a single series. */
export function DayChart({ label, days, series, kind = 'line' }) {
  const box = useRef();
  const width = useWidth(box);
  const [at, setAt] = useState(null);
  const { top, step } = scale(Math.max(...days.flatMap((d) => series.map((s) => d[s.key]))));
  const slot = (width - LEFT - RIGHT) / days.length;
  const x = (i) => LEFT + slot * (i + 0.5);
  const y = (value) => TOP + (HEIGHT - TOP - BOTTOM) * (1 - value / top);
  const everyNth = Math.max(1, Math.ceil(days.length / Math.max(2, Math.floor((width - LEFT) / 80))));
  const lines = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const bar = Math.min(24, Math.max(2, slot - 2));

  function point(event) {
    const i = Math.floor((event.clientX - box.current.getBoundingClientRect().left - LEFT) / slot);
    setAt(Math.min(days.length - 1, Math.max(0, i)));
  }
  function key(event) {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!move) return;
    event.preventDefault();
    setAt((old) => Math.min(days.length - 1, Math.max(0, (old ?? days.length - 1) + move)));
  }
  const day = at === null ? null : days[at];

  return html`<figure class="chart">
    ${series.length > 1 && html`<ul class="legend">${series.map((s) => html`<li key=${s.key} class=${s.color}>${s.name}</li>`)}</ul>`}
    <div class="plot" ref=${box} tabindex="0" role="group" aria-label=${`${label}. Use the left and right arrow keys to read each day.`}
      onPointerMove=${point} onPointerDown=${point} onPointerLeave=${() => setAt(null)} onKeyDown=${key} onFocus=${(e) => e.target.matches(':focus-visible') && setAt(days.length - 1)} onBlur=${() => setAt(null)}>
      ${width > 0 && html`<svg width=${width} height=${HEIGHT} aria-hidden="true">
        ${lines.map((v) => html`<g key=${v}><line class="rule" x1=${LEFT} x2=${width - RIGHT} y1=${y(v)} y2=${y(v)} /><text x=${LEFT - 8} y=${y(v) + 4} text-anchor="end">${compact(v)}</text></g>`)}
        ${days.map((d, i) => (days.length - 1 - i) % everyNth === 0 && html`<text key=${d.date} x=${Math.min(x(i), width - 22)} y=${HEIGHT - 6} text-anchor="middle">${dayText(d.date)}</text>`)}
        ${day && kind === 'line' && html`<line class="cross" x1=${x(at)} x2=${x(at)} y1=${TOP} y2=${HEIGHT - BOTTOM} />`}
        ${kind === 'bar' ? days.map((d, i) => {
          const value = d[series[0].key];
          const h = y(0) - y(value);
          const r = Math.min(4, h, bar / 2);
          return value > 0 && html`<path key=${d.date} class=${`fill ${series[0].color} ${at === i ? 'lit' : ''}`}
            d=${`M${x(i) - bar / 2} ${y(0)}v${-(h - r)}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`} />`;
        }) : series.map((s, n) => html`<g key=${s.key} class=${s.color}>
          ${n === 0 && html`<defs><linearGradient id=${`wash-${s.key}`} class="wash" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-opacity="0.16" /><stop offset="1" stop-opacity="0" /></linearGradient></defs>
          <path fill=${`url(#wash-${s.key})`} d=${`${curve(days.map((d, i) => [x(i), y(d[s.key])]))}L${x(days.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z`} />`}
          <path class="line" d=${curve(days.map((d, i) => [x(i), y(d[s.key])]))} />
          ${day && html`<circle class="dot" cx=${x(at)} cy=${y(day[s.key])} r="4" />`}
        </g>`)}
      </svg>`}
      ${day && html`<div class=${`tip ${x(at) > width / 2 ? 'left' : ''}`} role="status" style=${{ left: `${x(at)}px` }}>
        <div class="muted">${dayText(day.date, { weekday: 'short', day: 'numeric', month: 'short' })}</div>
        ${series.map((s) => html`<div key=${s.key} class=${`key ${s.color}`}><strong>${day[s.key].toLocaleString()}</strong> ${s.name.toLowerCase()}</div>`)}
      </div>`}
    </div>
  </figure>`;
}

/** Horizontal bars with the value written at the end of each. Small groups are folded into "Other". */
export function Shares({ items, limit = 6 }) {
  const total = items.reduce((sum, i) => sum + i.devices, 0);
  const shown = items.length > limit + 1 ? [...items.slice(0, limit), { name: 'Other', devices: items.slice(limit).reduce((sum, i) => sum + i.devices, 0) }] : items;
  const most = Math.max(...shown.map((i) => i.devices));
  return html`<table class="shares"><tbody>${shown.map((i) => html`<tr key=${i.name}>
    <th scope="row">${i.name ?? 'Unknown'}</th>
    <td><span class="share" style=${{ width: `${(i.devices / most) * 100}%` }}></span></td>
    <td class="num" title=${`${i.devices.toLocaleString()} of ${total.toLocaleString()}`}>${Math.round((i.devices / total) * 100)}%</td>
  </tr>`)}</tbody></table>`;
}
