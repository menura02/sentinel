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

/** Narrower hosts than this get a chart that sticks out rather than an unreadable one. */
const MIN_WIDTH = 220;

/**
 * Reading a chart by touch: a tap or a sideways drag picks the nearest mark,
 * and its tooltip stays after the finger is lifted, until something else is
 * tapped. Dragging up or down still scrolls the page (touch-action in styles.css).
 * @param {SVGElement} svg
 * @param {{ pick: (clientX: number) => void, clear: () => void }} on
 */
function touchReading(svg, on) {
  let touching = false;
  let open = false;
  const close = (/** @type {Event} */ event) => {
    if (svg.contains(/** @type {Node} */ (event.target))) return;
    document.removeEventListener('pointerdown', close, true);
    open = false;
    on.clear();
  };
  svg.addEventListener('pointerdown', (event) => {
    touching = event.pointerType === 'touch';
    if (!touching) return;
    on.pick(event.clientX);
    if (!open) document.addEventListener('pointerdown', close, true);
    open = true;
  });
  svg.addEventListener('pointermove', (event) => {
    if (event.pointerType === 'touch') on.pick(event.clientX);
  });
  // The finger scrolls the page instead.
  svg.addEventListener('pointercancel', on.clear);
  // The mouse events that follow a tap would focus another mark and show that one.
  svg.addEventListener('mousedown', (event) => {
    if (touching) event.preventDefault();
  });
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
 * Where the time axis gets a label, in local time: every 6 hours of a day (12
 * on narrow screens), or midnights far enough apart for a date to fit.
 * @param {number} since
 * @param {number} end
 * @param {number} plotW  width of the plot in pixels
 */
export function timeTicks(since, end, plotW) {
  const ticks = [];
  const days = (end - since) / (24 * 3600_000);
  if (days <= 1) {
    const every = plotW < 400 ? 12 : 6;
    for (let ts = Math.ceil(since / 3600_000) * 3600_000; ts <= end; ts += 3600_000) {
      if (new Date(ts).getHours() % every === 0) ticks.push(ts);
    }
    return ticks;
  }
  const step = Math.max(1, Math.ceil(days / Math.max(1, Math.floor(plotW / 70))));
  const date = new Date(since);
  date.setHours(24, 0, 0, 0);
  // setDate keeps midnight at midnight when the clocks change.
  for (; date.getTime() <= end; date.setDate(date.getDate() + step)) ticks.push(date.getTime());
  return ticks;
}

/**
 * Response time line, over 24 hours unless `end` says otherwise. Buckets without an answer break the line and
 * buckets with failed checks get a mark on the baseline.
 * @param {HTMLElement} host
 * @param {{ ts: number, avg_ms: number | null, checks: number, failed: number }[]} points
 * @param {{ since: number, end?: number, bucketMs: number, label: string, formatTime: (ms: number) => string, formatHour: (ms: number) => string, formatDate?: (ms: number) => string, describe: (p: { ts: number, avg_ms: number | null, checks: number, failed: number }) => [string, string] }} opts
 */
export function responseChart(host, points, opts) {
  host.replaceChildren();
  const width = Math.max(MIN_WIDTH, host.clientWidth);
  const height = 220;
  const pad = { top: 12, right: 12, bottom: 28, left: 52 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const end = opts.end ?? opts.since + 24 * 3600_000;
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
  for (const ts of timeTicks(opts.since, end, plotW)) {
    const px = pad.left + ((ts - opts.since) / (end - opts.since)) * plotW;
    const label = s('text', { x: px, y: height - 8, 'text-anchor': 'middle', class: 'chart-label' });
    label.textContent = end - opts.since > 24 * 3600_000 && opts.formatDate ? opts.formatDate(ts) : opts.formatHour(ts);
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
  const pick = (/** @type {number} */ clientX) => {
    const px = clientX - svg.getBoundingClientRect().left;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(points[i].ts) - px) < Math.abs(x(points[best].ts) - px)) best = i;
    select(best);
  };
  svg.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'touch') pick(event.clientX);
  });
  svg.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch') clear();
  });
  touchReading(svg, { pick, clear });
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
 * Touch reading for charts whose bars carry their own tooltip.
 * @param {SVGElement} svg
 * @param {(() => void)[]} marks  shows the tooltip of each bar
 * @param {{ hide: () => void }} tip
 * @param {(px: number) => number} slotAt  which slot a horizontal position falls in
 */
function touchBars(svg, marks, tip, slotAt) {
  if (marks.length === 0) return;
  touchReading(svg, {
    pick(clientX) {
      const slot = Math.floor(slotAt(clientX - svg.getBoundingClientRect().left));
      marks[Math.max(0, Math.min(marks.length - 1, slot))]();
    },
    clear: () => tip.hide(),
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
  const width = Math.max(MIN_WIDTH, host.clientWidth);
  const height = 40;
  // Many bars on a narrow screen keep more width than gap.
  const gap = width / days.length < 5 ? 1 : 2;
  const barW = (width - gap * (days.length - 1)) / days.length;
  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': opts.label, class: 'chart' });
  const tip = tooltip(host);
  /** @type {(() => void)[]} */
  const marks = [];
  days.forEach((day, i) => {
    const level = day.uptime == null ? 'none' : day.uptime >= 100 ? 'ok' : day.uptime >= 99 ? 'partial' : 'bad';
    const [value, label] = opts.describe(day);
    const bar = s('rect', { x: i * (barW + gap), y: 0, width: barW, height, rx: 2, class: `bar bar-${level}`, tabindex: 0, role: 'img', 'aria-label': `${label}: ${value}` });
    const show = () => tip.show(i * (barW + gap) + barW / 2, height, value, label, true);
    bar.addEventListener('pointerenter', show);
    bar.addEventListener('focus', show);
    bar.addEventListener('pointerleave', (event) => {
      if (event.pointerType !== 'touch') tip.hide();
    });
    bar.addEventListener('blur', () => tip.hide());
    svg.append(bar);
    marks.push(show);
  });
  touchBars(svg, marks, tip, (px) => px / (barW + gap));
  host.append(svg);
}

/**
 * Stacked columns: how many problems of each severity began per day or week.
 * The worst severity sits on the baseline. Each column is focusable.
 * @template {{ start: number, critical: number, high: number, medium: number, low: number }} T
 * @param {HTMLElement} host
 * @param {T[]} bars
 * @param {{ label: string, formatDay: (ms: number) => string, describe: (b: T) => [string, string] }} opts
 */
export function severityBars(host, bars, opts) {
  host.replaceChildren();
  const width = Math.max(MIN_WIDTH, host.clientWidth);
  const height = 200;
  const pad = { top: 12, right: 8, bottom: 26, left: 36 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const order = /** @type {const} */ (['critical', 'high', 'medium', 'low']);
  const totals = bars.map((b) => order.reduce((a, k) => a + b[k], 0));
  // Counts are whole numbers, so the axis is too.
  const step = Math.max(1, Math.ceil(niceScale(Math.max(1, ...totals)).step));
  const max = Math.max(step, Math.ceil(Math.max(1, ...totals) / step) * step);
  const y = (/** @type {number} */ n) => pad.top + plotH - (n / max) * plotH;
  const slot = plotW / bars.length;
  const barW = Math.min(24, Math.max(3, slot - 2));

  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': opts.label, class: 'chart' });
  for (let v = 0; v <= max; v += step) {
    svg.append(s('line', { x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v), class: v === 0 ? 'chart-axis' : 'chart-grid' }));
    const label = s('text', { x: pad.left - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'chart-label' });
    label.textContent = String(v);
    svg.append(label);
  }
  const every = Math.max(1, Math.ceil(bars.length / Math.max(2, Math.floor(plotW / 90))));
  const tip = tooltip(host);
  /** @type {(() => void)[]} */
  const marks = [];
  bars.forEach((bar, i) => {
    const x = pad.left + i * slot + (slot - barW) / 2;
    if (i % every === 0 && x + 28 < width) {
      const label = s('text', { x: x + barW / 2, y: height - 8, 'text-anchor': i === 0 ? 'start' : 'middle', class: 'chart-label' });
      label.textContent = opts.formatDay(bar.start);
      svg.append(label);
    }
    const [value, text] = opts.describe(bar);
    const group = s('g', { class: 'bar', tabindex: totals[i] ? 0 : -1, role: 'img', 'aria-label': `${text}: ${value}` });
    // The whole column reacts, not only its painted part.
    group.append(s('rect', { x: pad.left + i * slot, y: pad.top, width: slot, height: plotH, class: 'chart-hit' }));
    let below = 0;
    const parts = order.filter((k) => bar[k] > 0);
    parts.forEach((k, n) => {
      const top = y(below + bar[k]);
      const h = Math.max(1, y(below) - top - (n > 0 ? 2 : 0));
      const r = n === parts.length - 1 ? Math.min(4, h, barW / 2) : 0;
      const d = `M${x},${top + h}V${top + r}Q${x},${top} ${x + r},${top}H${x + barW - r}Q${x + barW},${top} ${x + barW},${top + r}V${top + h}Z`;
      group.append(s('path', { d, class: `sev-${k}` }));
      below += bar[k];
    });
    const show = () => tip.show(x + barW / 2, y(totals[i]), value, text);
    group.addEventListener('pointerenter', show);
    group.addEventListener('focus', show);
    group.addEventListener('pointerleave', (event) => {
      if (event.pointerType !== 'touch') tip.hide();
    });
    group.addEventListener('blur', () => tip.hide());
    svg.append(group);
    marks.push(show);
  });
  touchBars(svg, marks, tip, (px) => (px - pad.left) / slot);
  host.append(svg);
}

/**
 * The security grade over time as steps between A and F. A dashed line marks
 * the day the rules changed. Days without a grade keep the last one.
 * @template {{ day: string, grade: string, points: number, rules_version: number }} T
 * @param {HTMLElement} host
 * @param {T[]} grades  oldest first
 * @param {{ from: string, days: number, label: string, rulesLabel: string, formatDay: (day: string) => string, describe: (g: T) => [string, string] }} opts
 */
export function gradeChart(host, grades, opts) {
  host.replaceChildren();
  const letters = ['A', 'B', 'C', 'D', 'F'];
  const width = Math.max(MIN_WIDTH, host.clientWidth);
  const height = 180;
  const pad = { top: 20, right: 16, bottom: 26, left: 28 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const start = Date.parse(opts.from);
  const index = (/** @type {string} */ day) => Math.round((Date.parse(day) - start) / 86_400_000);
  const x = (/** @type {T} */ g) => pad.left + (index(g.day) / (opts.days - 1)) * plotW;
  const y = (/** @type {string} */ grade) => pad.top + (letters.indexOf(grade) / (letters.length - 1)) * plotH;

  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': opts.label, tabindex: 0, class: 'chart' });
  for (const letter of letters) {
    svg.append(s('line', { x1: pad.left, x2: width - pad.right, y1: y(letter), y2: y(letter), class: 'chart-grid' }));
    const label = s('text', { x: pad.left - 10, y: y(letter) + 4, 'text-anchor': 'end', class: 'chart-label' });
    label.textContent = letter;
    svg.append(label);
  }
  for (const [at, anchor] of /** @type {const} */ ([[0, 'start'], [Math.floor((opts.days - 1) / 2), 'middle'], [opts.days - 1, 'end']])) {
    const label = s('text', { x: pad.left + (at / (opts.days - 1)) * plotW, y: height - 6, 'text-anchor': anchor, class: 'chart-label' });
    label.textContent = opts.formatDay(new Date(start + at * 86_400_000).toISOString().slice(0, 10));
    svg.append(label);
  }
  grades.forEach((g, i) => {
    if (i === 0 || g.rules_version === grades[i - 1].rules_version) return;
    const px = x(g);
    svg.append(s('line', { x1: px, x2: px, y1: pad.top - 6, y2: pad.top + plotH, class: 'chart-ref' }));
    const label = s('text', { x: px, y: 10, 'text-anchor': px > width - 90 ? 'end' : px < 90 ? 'start' : 'middle', class: 'chart-label' });
    label.textContent = opts.rulesLabel;
    svg.append(label);
  });
  const d = grades.map((g, i) => (i === 0 ? `M${x(g).toFixed(1)},${y(g.grade).toFixed(1)}` : `H${x(g).toFixed(1)}V${y(g.grade).toFixed(1)}`)).join('');
  svg.append(s('path', { d, class: 'chart-line' }));
  const dot = s('circle', { r: 4, class: 'chart-dot' });
  svg.append(dot);
  host.append(svg);

  const tip = tooltip(host);
  let at = grades.length - 1;
  const place = (/** @type {number} */ i) => {
    at = Math.max(0, Math.min(grades.length - 1, i));
    dot.setAttribute('cx', String(x(grades[at])));
    dot.setAttribute('cy', String(y(grades[at].grade)));
  };
  const select = (/** @type {number} */ i) => {
    place(i);
    const [value, label] = opts.describe(grades[at]);
    tip.show(x(grades[at]), y(grades[at].grade), value, label, grades[at].grade === 'A');
  };
  const clear = () => {
    place(grades.length - 1);
    tip.hide();
  };
  place(at);
  const pick = (/** @type {number} */ clientX) => {
    const px = clientX - svg.getBoundingClientRect().left;
    let best = 0;
    grades.forEach((g, i) => {
      if (Math.abs(x(g) - px) < Math.abs(x(grades[best]) - px)) best = i;
    });
    select(best);
  };
  svg.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'touch') pick(event.clientX);
  });
  svg.addEventListener('pointerleave', (event) => {
    if (event.pointerType !== 'touch') clear();
  });
  touchReading(svg, { pick, clear });
  svg.addEventListener('focus', () => select(at));
  svg.addEventListener('blur', clear);
  svg.addEventListener('keydown', (event) => {
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: grades.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    select(to);
  });
}
