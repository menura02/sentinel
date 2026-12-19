/**
 * Small SVG charts for the site detail page. No library: plain SVG elements,
 * colors from CSS custom properties (set through classes in styles.css), text
 * through textContent only. Each chart has a crosshair or per-mark tooltip that
 * also works from the keyboard; the page adds a table view and a text summary.
 */

const SVG = 'http://www.w3.org/2000/svg';

/**
 * @param {string} tag
 * @param {Record<string, string | number>} [attrs]
 */
function s(tag, attrs = {}) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

/**
 * A rounded axis maximum and its tick step.
 * @param {number} max
 */
export function niceScale(max) {
  if (!(max > 0)) return { max: 100, step: 25 };
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((v) => v >= raw) ?? 10 * pow;
  return { max: Math.ceil(max / step) * step, step };
}

/**
 * Tooltip shared by both charts: a value line (strong) and a label line.
 * @param {HTMLElement} host  positioned container
 */
function tooltip(host) {
  const box = document.createElement('div');
  box.className = 'chart-tip';
  box.hidden = true;
  const value = document.createElement('strong');
  const label = document.createElement('span');
  box.append(value, label);
  host.append(box);
  return {
    /** @param {number} x @param {number} y @param {string} v @param {string} l @param {boolean} [below] */
    show(x, y, v, l, below = false) {
      value.textContent = v;
      label.textContent = l;
      box.hidden = false;
      const w = box.offsetWidth;
      box.style.left = `${Math.min(Math.max(0, x - w / 2), host.clientWidth - w)}px`;
      box.style.top = `${below ? y + 8 : Math.max(0, y - box.offsetHeight - 8)}px`;
    },
    hide() {
      box.hidden = true;
    },
  };
}

/**
 * 24-hour response time line. Buckets without an answer break the line and
 * buckets with failed checks get a mark on the baseline.
 * @param {HTMLElement} host
 * @param {{ ts: number, avg_ms: number | null, checks: number, failed: number }[]} points
 * @param {{ since: number, bucketMs: number, label: string, formatTime: (ms: number) => string, formatHour: (ms: number) => string, describe: (p: { ts: number, avg_ms: number | null, checks: number, failed: number }) => [string, string] }} opts
 */
export function responseChart(host, points, opts) {
  host.replaceChildren();
  const width = Math.max(280, host.clientWidth);
  const height = 220;
  const pad = { top: 12, right: 12, bottom: 28, left: 52 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const end = opts.since + 24 * 3600_000;
  const values = points.map((p) => p.avg_ms).filter((v) => v != null);
  const { max, step } = niceScale(Math.max(0, ...values));
  const x = (ts) => pad.left + ((ts + opts.bucketMs / 2 - opts.since) / (end - opts.since)) * plotW;
  const y = (ms) => pad.top + plotH - (ms / max) * plotH;

  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': opts.label, tabindex: 0, class: 'chart' });
  for (let v = 0; v <= max; v += step) {
    svg.append(s('line', { x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v), class: v === 0 ? 'chart-axis' : 'chart-grid' }));
    const label = s('text', { x: pad.left - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'chart-label' });
    label.textContent = `${v}`;
    svg.append(label);
  }
  // Hour labels every 6 hours (12 on narrow screens), on local hour boundaries.
  const every = plotW < 400 ? 12 : 6;
  const firstHour = Math.ceil(opts.since / 3600_000) * 3600_000;
  for (let ts = firstHour; ts <= end; ts += 3600_000) {
    if (new Date(ts).getHours() % every !== 0) continue;
    const px = pad.left + ((ts - opts.since) / (end - opts.since)) * plotW;
    const label = s('text', { x: px, y: height - 8, 'text-anchor': 'middle', class: 'chart-label' });
    label.textContent = opts.formatHour(ts);
    svg.append(label);
  }

  let d = '';
  let prev = null;
  for (const p of points) {
    if (p.avg_ms == null) {
      prev = null;
      continue;
    }
    const gap = prev !== null && p.ts - prev > opts.bucketMs * 2;
    d += `${prev === null || gap ? 'M' : 'L'}${x(p.ts).toFixed(1)},${y(p.avg_ms).toFixed(1)}`;
    prev = p.ts;
  }
  svg.append(s('path', { d, class: 'chart-line' }));
  for (const p of points) {
    if (p.failed > 0) svg.append(s('rect', { x: x(p.ts) - 2, y: pad.top + plotH - 8, width: 4, height: 8, rx: 1, class: 'chart-fail' }));
  }

  const cross = s('line', { y1: pad.top, y2: pad.top + plotH, class: 'chart-cross', visibility: 'hidden' });
  const dot = s('circle', { r: 4, class: 'chart-dot', visibility: 'hidden' });
  svg.append(cross, dot);
  host.append(svg);
  if (points.length === 0) return;

  const tip = tooltip(host);
  let index = points.length - 1;
  const select = (i) => {
    index = Math.max(0, Math.min(points.length - 1, i));
    const p = points[index];
    const px = x(p.ts);
    cross.setAttribute('x1', String(px));
    cross.setAttribute('x2', String(px));
    cross.setAttribute('visibility', 'visible');
    if (p.avg_ms != null) {
      dot.setAttribute('cx', String(px));
      dot.setAttribute('cy', String(y(p.avg_ms)));
      dot.setAttribute('visibility', 'visible');
    } else {
      dot.setAttribute('visibility', 'hidden');
    }
    const [value, label] = opts.describe(p);
    tip.show(px, p.avg_ms != null ? y(p.avg_ms) : pad.top + plotH, value, label);
  };
  const clear = () => {
    cross.setAttribute('visibility', 'hidden');
    dot.setAttribute('visibility', 'hidden');
    tip.hide();
  };
  svg.addEventListener('pointermove', (event) => {
    const rect = svg.getBoundingClientRect();
    const px = event.clientX - rect.left;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(points[i].ts) - px) < Math.abs(x(points[best].ts) - px)) best = i;
    select(best);
  });
  svg.addEventListener('pointerleave', clear);
  svg.addEventListener('focus', () => select(index));
  svg.addEventListener('blur', clear);
  svg.addEventListener('keydown', (event) => {
    const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const m = moves[event.key];
    select(Number.isFinite(m) ? index + m : m < 0 ? 0 : points.length - 1);
  });
}

/**
 * One bar per day; the bar's class says whether the day was clean, had some
 * failed checks or had no data. Each bar is focusable and shows its numbers.
 * @param {HTMLElement} host
 * @param {{ day: string, checks: number, failed: number, uptime: number | null }[]} days
 * @param {{ label: string, describe: (d: { day: string, checks: number, failed: number, uptime: number | null }) => [string, string] }} opts
 */
export function uptimeBars(host, days, opts) {
  host.replaceChildren();
  const width = Math.max(280, host.clientWidth);
  const height = 40;
  const gap = 2;
  const barW = (width - gap * (days.length - 1)) / days.length;
  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': opts.label, class: 'chart' });
  const tip = tooltip(host);
  days.forEach((day, i) => {
    const level = day.uptime == null ? 'none' : day.uptime >= 100 ? 'ok' : day.uptime >= 99 ? 'partial' : 'bad';
    const [value, label] = opts.describe(day);
    const bar = s('rect', { x: i * (barW + gap), y: 0, width: barW, height, rx: 2, class: `bar bar-${level}`, tabindex: 0, role: 'img', 'aria-label': `${label}: ${value}` });
    const show = () => tip.show(i * (barW + gap) + barW / 2, height, value, label, true);
    bar.addEventListener('pointerenter', show);
    bar.addEventListener('focus', show);
    bar.addEventListener('pointerleave', () => tip.hide());
    bar.addEventListener('blur', () => tip.hide());
    svg.append(bar);
  });
  host.append(svg);
}
