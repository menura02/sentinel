/**
 * Customer status page. Shows only what /status/api returns for the signed-in
 * customer. Plain JavaScript, no build step; data is rendered with textContent.
 */

import { responseChart, uptimeBars } from '/status/assets/charts.js';

const LANGS = ['tr', 'en'];
const REFRESH_MS = 60_000;

/** @type {Record<string, string>} */
let strings = {};
let lang = 'tr';
/** @type {any[]} */
let sites = [];
/** @type {string | null} */
let customerLabel = null;
/** @type {any} */
let detail = null;
/** @type {any} */
let report = null;
let loadError = '';
let lastWidth = 0;

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/* ---------- i18n ---------- */

/** @param {string} key @param {Record<string, string | number>} [params] */
function t(key, params = {}) {
  const text = strings[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''));
}

function pickLanguage() {
  try {
    const stored = localStorage.getItem('lang');
    if (stored && LANGS.includes(stored)) return stored;
  } catch {}
  return navigator.language?.toLowerCase().startsWith('en') ? 'en' : 'tr';
}

/** @param {string} next */
async function setLanguage(next) {
  strings = await (await fetch(`/status/assets/i18n/${next}.json`)).json();
  lang = next;
  document.documentElement.lang = next;
  /** @type {HTMLSelectElement} */ ($('lang-select')).value = next;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.getAttribute('data-i18n'));
  render();
}

/* ---------- theme ---------- */

const meta = /** @type {HTMLMetaElement} */ (document.querySelector('meta[name="color-scheme"]'));
const systemDark = matchMedia('(prefers-color-scheme: dark)');

function toggleTheme() {
  const system = systemDark.matches ? 'dark' : 'light';
  let stored = null;
  try {
    stored = localStorage.getItem('color-scheme');
  } catch {}
  const target = (stored ?? system) === 'dark' ? 'light' : 'dark';
  try {
    if (target === system) localStorage.removeItem('color-scheme');
    else localStorage.setItem('color-scheme', target);
  } catch {}
  meta.content = target === system ? 'light dark' : target;
}

/* ---------- API ---------- */

/** @param {string} path */
async function api(path) {
  const response = await fetch(`/status/api${path}`, { credentials: 'same-origin' });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

async function load() {
  const result = await api('/sites');
  if (!result.ok) {
    loadError = result.status === 403 ? 'statusPage.noAccess' : 'sites.loadError';
    sites = [];
  } else {
    loadError = '';
    sites = result.data.sites;
    customerLabel = result.data.customer?.label ?? null;
  }
  render();
}

/* ---------- formatting ---------- */

/** @param {string} tag @param {Record<string, any>} [props] @param {(Node | string | null | false | undefined)[]} [children] */
function h(tag, props = {}, children = []) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') el.textContent = String(value);
    else if (key === 'class') el.className = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child === null || child === false || child === undefined) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

/** @param {number | null | undefined} n */
function pct(n) {
  if (n == null) return '—';
  const value = n.toLocaleString(lang, { maximumFractionDigits: 2 });
  return lang === 'tr' ? `%${value}` : `${value}%`;
}

/** @param {number} ms */
function formatDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return t('duration.min', { n: min });
  const hours = Math.floor(min / 60);
  if (hours < 48) return t('duration.hm', { h: hours, m: min % 60 });
  return t('duration.dh', { d: Math.floor(hours / 24), h: hours % 24 });
}

/** @param {number} ts */
const formatTime = (ts) => new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(ts));
/** @param {number} ms */
const formatHour = (ms) => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
/** @param {string} day */
function formatDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(y, m - 1, d));
}
/** @param {string} month  YYYY-MM */
function formatMonth(month) {
  const [y, m] = month.split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1));
}

/** @param {number | null} days */
function daysLeft(days) {
  if (days == null) return '—';
  return days < 0 ? t('statusPage.expired') : t('statusPage.daysLeft', { n: days });
}

/** @param {string} label @param {string} value @param {boolean} [mono] */
const meta_ = (label, value, mono = false) => h('div', {}, [h('dt', { text: label }), h('dd', { text: value, class: mono ? 'num' : undefined })]);

/* ---------- rendering ---------- */

function render() {
  if (!strings['app.title']) return;
  $('customer-name').textContent = customerLabel ? `· ${customerLabel}` : '';
  renderSites();
  if (detail) renderDetail();
}

function renderSites() {
  const message = $('sites-message');
  message.hidden = !loadError && sites.length > 0;
  message.textContent = loadError ? t(loadError) : t('statusPage.empty');
  $('site-list').replaceChildren(
    ...sites.map((site) => {
      const details = [];
      if ('uptime_24h' in site) {
        details.push(
          meta_(t('detail.uptime24h'), pct(site.uptime_24h), true),
          meta_(t('statusPage.uptime7d'), pct(site.uptime_7d), true),
          meta_(t('detail.uptime30d'), pct(site.uptime_30d), true),
        );
      }
      if ('ssl_days' in site) details.push(meta_(t('share.ssl'), daysLeft(site.ssl_days)));
      if ('domain_days' in site) details.push(meta_(t('share.domain'), daysLeft(site.domain_days)));
      if ('grade' in site) details.push(meta_(t('score.heading'), site.grade ?? '—', true));
      if ('findings' in site) {
        details.push(meta_(t('statusPage.findings'), site.findings.length
          ? site.findings.map((f) => `${t(`statusPage.finding.${f.kind}`)} (${t(`statusPage.severity.${f.severity}`)})${f.count > 1 ? ` ×${f.count}` : ''}`).join(', ')
          : t('statusPage.noFindings')));
      }
      return h('li', { class: 'site' }, [
        h('div', { class: 'site-head' }, [
          h('h3', { class: 'site-name' }, [h('a', { href: `#site-${site.id}`, text: site.name })]),
          h('span', { class: `badge badge-${site.status}`, text: t(`status.${site.status}`) }),
        ]),
        h('dl', { class: 'site-meta' }, details),
      ]);
    }),
  );
}

function detailId() {
  const m = /^#site-(\d{1,10})$/.exec(location.hash);
  return m ? Number(m[1]) : null;
}

async function route() {
  const id = detailId();
  $('overview').hidden = id !== null;
  $('detail-view').hidden = id === null;
  detail = null;
  report = null;
  if (id === null) {
    document.title = t('app.title');
    return;
  }
  $('detail-heading').textContent = '';
  $('detail-message').hidden = false;
  $('detail-message').textContent = t('sites.loading');
  await loadDetail();
  $('detail-heading').focus();
}

async function loadDetail() {
  const id = detailId();
  if (id === null) return;
  const result = await api(`/sites/${id}?tz=${new Date().getTimezoneOffset()}`);
  if (detailId() !== id) return;
  if (!result.ok) {
    detail = null;
    $('detail-message').hidden = false;
    $('detail-message').textContent = t(result.status === 404 ? 'detail.notFound' : 'sites.loadError');
    return;
  }
  const site = sites.find((s) => s.id === id);
  if (site?.share.report && !report) {
    const r = await api(`/sites/${id}/report`);
    if (r.ok) report = r.data.report;
  }
  $('detail-message').hidden = true;
  detail = result.data;
  renderDetail();
}

function renderDetail() {
  const site = sites.find((s) => s.id === detailId());
  if (!site) return;
  document.title = `${site.name} · ${t('app.title')}`;
  $('detail-heading').textContent = site.name;
  const badge = $('detail-status');
  badge.className = `badge badge-${site.status}`;
  badge.textContent = t(`status.${site.status}`);

  const stats = [];
  if (detail.uptime) stats.push(meta_(t('detail.uptime24h'), pct(detail.uptime_24h), true), meta_(t('detail.uptime30d'), pct(detail.uptime_30d), true));
  if (detail.response) stats.push(meta_(t('detail.p95'), detail.p95_ms == null ? '—' : `${detail.p95_ms} ms`, true));
  $('detail-stats').replaceChildren(...stats.map((el) => { el.className = 'stat'; return el; }));

  $('response-figure').hidden = !detail.response;
  if (detail.response) {
    const answered = detail.response.filter((p) => p.avg_ms != null);
    const slowest = answered.reduce((a, p) => (!a || p.avg_ms > a.avg_ms ? p : a), null);
    const weighted = answered.reduce((a, p) => a + p.avg_ms * (p.checks - p.failed), 0);
    const count = answered.reduce((a, p) => a + (p.checks - p.failed), 0);
    $('response-summary').textContent = answered.length
      ? t('detail.responseSummary', { avg: count ? Math.round(weighted / count) : '—', p95: detail.p95_ms, max: slowest.avg_ms, at: formatHour(slowest.ts) })
      : t('detail.noData');
  }

  $('uptime-figure').hidden = !detail.uptime;
  if (detail.uptime) {
    const badDays = detail.uptime.filter((d) => d.uptime != null && d.uptime < 100).length;
    $('uptime-summary').textContent = detail.uptime_30d == null ? t('detail.noData') : t('detail.uptimeSummary', { uptime: pct(detail.uptime_30d), n: badDays });
    $('uptime-first').textContent = formatDay(detail.uptime[0].day);
    $('uptime-legend').replaceChildren(
      ...['ok', 'partial', 'bad', 'none'].map((level) => h('li', {}, [h('span', { class: `swatch bar-${level}`, 'aria-hidden': 'true' }), t(`detail.legend.${level}`)])),
    );
  }

  $('incidents-section').hidden = !detail.incidents;
  if (detail.incidents) {
    $('incident-list').replaceChildren(
      ...detail.incidents.map((incident) =>
        h('li', { class: incident.closed_at ? 'incident' : 'incident incident-open' }, [
          h('div', { class: 'incident-head' }, [
            h('span', { class: `badge ${incident.closed_at ? 'badge-UP' : 'badge-DOWN'}`, text: t(incident.closed_at ? 'detail.resolved' : 'detail.ongoing') }),
            h('strong', { text: t('incident.down') }),
          ]),
          h('p', { class: 'muted', text: t('detail.incidentTime', { from: formatTime(incident.opened_at), duration: formatDuration(incident.duration_ms) }) }),
        ])),
    );
    $('incidents-empty').hidden = detail.incidents.length > 0;
  }

  $('report-section').hidden = !report;
  if (report) {
    $('report-summary').textContent = t('statusPage.reportMonth', { month: formatMonth(report.month) });
    const rows = [];
    if ('uptime' in report) {
      rows.push(
        meta_(t('detail.uptime'), pct(report.uptime), true),
        meta_(t('statusPage.downtime'), report.downtime_ms ? formatDuration(report.downtime_ms) : '—'),
      );
    }
    rows.push(
      meta_(t('statusPage.outages'), String(report.down_incidents ?? 0), true),
      meta_(t('statusPage.avgResponse'), report.avg_ms == null ? '—' : `${report.avg_ms} ms`, true),
    );
    if (report.grade) rows.push(meta_(t('score.heading'), report.grade.grade, true));
    $('report-stats').replaceChildren(...rows.map((el) => { el.className = 'stat'; return el; }));
  }

  lastWidth = 0;
  drawCharts();
}

function drawCharts() {
  if (!detail) return;
  const width = $('detail-stats').clientWidth;
  if (width === lastWidth) return;
  lastWidth = width;
  if (detail.response) {
    responseChart($('response-chart'), detail.response, {
      since: detail.since,
      bucketMs: detail.bucket_ms,
      label: $('response-summary').textContent,
      formatTime,
      formatHour,
      describe: (p) => [
        p.avg_ms == null ? t('detail.noAnswer') : `${p.avg_ms} ms`,
        `${formatHour(p.ts)}${p.failed ? ` · ${t('detail.failedChecks', { n: p.failed })}` : ''}`,
      ],
    });
  }
  if (!detail.uptime) return;
  uptimeBars($('uptime-chart'), detail.uptime, {
    label: $('uptime-summary').textContent,
    describe: (d) => [
      d.uptime == null ? t('detail.noChecks') : pct(d.uptime),
      `${formatDay(d.day)}${d.failed ? ` · ${t('detail.failedChecks', { n: d.failed })}` : ''}`,
    ],
  });
}

/* ---------- start ---------- */

$('theme-toggle').addEventListener('click', toggleTheme);
$('lang-select').addEventListener('change', (event) => {
  const next = /** @type {HTMLSelectElement} */ (event.target).value;
  try {
    localStorage.setItem('lang', next);
  } catch {}
  setLanguage(next);
});
window.addEventListener('hashchange', route);
new ResizeObserver(() => drawCharts()).observe($('detail-view'));

await setLanguage(pickLanguage());
await load();
await route();
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  load().then(() => (detailId() ? loadDetail() : undefined));
}, REFRESH_MS);
