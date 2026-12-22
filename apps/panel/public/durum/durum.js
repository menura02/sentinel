/**
 * Public status page. Shows only what /durum/api/status returns. Plain
 * JavaScript, no build step; data is rendered with textContent.
 */
import { uptimeBars } from '/durum/assets/charts.js';

const LANGS = ['tr', 'en'];
const REFRESH_MS = 60_000;
const DAY = 86_400_000;

/** @type {Record<string, string>} */
let strings = {};
let lang = 'tr';
/** @type {{ updated_at: number | null, stale: boolean, from: string | null, sites: any[] } | null} */
let data = null;
let failed = false;
let lastWidth = 0;

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @param {string} key @param {Record<string, string | number>} [params] */
function t(key, params = {}) {
  return (strings[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? ''));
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
  strings = await (await fetch(`/durum/assets/i18n/${next}.json`)).json();
  lang = next;
  document.documentElement.lang = next;
  document.title = t('publicPage.title');
  /** @type {HTMLSelectElement} */ ($('lang-select')).value = next;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.getAttribute('data-i18n'));
  render();
}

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

/** @param {string} tag @param {Record<string, any>} [props] @param {(Node | string)[]} [children] */
function h(tag, props = {}, children = []) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'text') el.textContent = String(value);
    else if (key === 'class') el.className = value;
    else el.setAttribute(key, String(value));
  }
  el.append(...children);
  return el;
}

/** @param {number | null} n */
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

/** @param {number} ms */
const formatTime = (ms) => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
/** @param {number} ms */
const formatDay = (ms) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(ms));

async function load() {
  try {
    const response = await fetch('/durum/api/status');
    if (!response.ok) throw new Error(String(response.status));
    data = await response.json();
    failed = false;
  } catch {
    failed = true;
  }
  render();
}

/** The one-line answer at the top. @returns {[string, string]}  text and class */
function overall() {
  if (failed || !data) return [t(failed ? 'publicPage.error' : 'publicPage.loading'), ''];
  if (data.sites.length === 0) return [t('publicPage.empty'), ''];
  if (data.stale) return [t('publicPage.stale', { time: formatTime(data.updated_at ?? 0) }), 'is-warn'];
  const count = (status) => data.sites.filter((s) => s.status === status).length;
  if (count('DOWN')) return [t('publicPage.someDown', { n: count('DOWN') }), 'is-down'];
  if (count('MAINTENANCE')) return [t('publicPage.maintenance'), 'is-warn'];
  if (count('UP') + count('PAUSED') < data.sites.length || count('UP') === 0) return [t('publicPage.unknown'), ''];
  return [t('publicPage.allUp'), 'is-up'];
}

function render() {
  if (!strings['publicPage.title']) return;
  const [text, tone] = overall();
  const banner = $('overall');
  // Written only when it changes, so screen readers do not hear it every minute.
  if (banner.textContent !== text) banner.textContent = text;
  banner.className = `public-overall ${tone}`;
  const sites = data?.sites ?? [];
  $('sites').hidden = sites.length === 0;
  if (!data || sites.length === 0) return;
  $('updated').textContent = t('publicPage.updated', { time: formatTime(data.updated_at ?? 0) });
  $('legend').replaceChildren(
    ...['ok', 'partial', 'bad', 'none'].map((level) => h('li', {}, [h('span', { class: `swatch bar-${level}`, 'aria-hidden': 'true' }), t(`detail.legend.${level}`)])),
  );
  $('site-list').replaceChildren(...sites.map((site) => {
    // With an old summary nothing is known about right now.
    const status = data?.stale ? 'UNKNOWN' : site.status;
    return h('li', { class: 'panel public-site' }, [
      h('div', { class: 'site-head' }, [
        h('h3', { text: site.name }),
        h('span', { class: `badge badge-${status}`, text: t(`status.${status}`) }),
        h('span', { class: 'muted public-uptime', text: t('publicPage.uptime90', { uptime: pct(site.uptime) }) }),
      ]),
      h('div', {}, [
        h('div', { class: 'chart-host' }),
        h('div', { class: 'bar-axis muted' }, [h('span', { text: formatDay(Date.parse(data?.from ?? '')) }), h('span', { text: t('detail.today') })]),
      ]),
      h('h4', { text: t('publicPage.outages') }),
      site.outages.length === 0
        ? h('p', { class: 'muted', text: t('publicPage.noOutages') })
        : h('ol', { class: 'timeline' }, site.outages.map((o) =>
            h('li', { class: o.closed_at ? 'incident' : 'incident incident-open' }, [
              o.closed_at
                ? t('publicPage.outage', { from: formatTime(o.opened_at), to: formatTime(o.closed_at), duration: formatDuration(o.closed_at - o.opened_at) })
                : t('publicPage.outageOpen', { from: formatTime(o.opened_at), duration: formatDuration(Date.now() - o.opened_at) }),
            ]))),
    ]);
  }));
  lastWidth = 0;
  drawCharts();
}

function drawCharts() {
  const width = $('site-list').clientWidth;
  if (!data || width === lastWidth) return;
  lastWidth = width;
  const from = Date.parse(data.from ?? '');
  document.querySelectorAll('#site-list .chart-host').forEach((host, i) => {
    const site = data?.sites[i];
    const days = site.days.map((uptime, n) => ({ day: new Date(from + n * DAY).toISOString().slice(0, 10), uptime, checks: 0, failed: 0 }));
    uptimeBars(/** @type {HTMLElement} */ (host), days, {
      label: t('publicPage.chart', { name: site.name, uptime: pct(site.uptime) }),
      describe: (d) => [d.uptime == null ? t('detail.legend.none') : pct(d.uptime), formatDay(Date.parse(d.day))],
    });
  });
}

$('theme-toggle').addEventListener('click', toggleTheme);
$('lang-select').addEventListener('change', (event) => {
  const next = /** @type {HTMLSelectElement} */ (event.target).value;
  try {
    localStorage.setItem('lang', next);
  } catch {}
  setLanguage(next);
});
new ResizeObserver(() => drawCharts()).observe($('main'));

await setLanguage(pickLanguage());
await load();
setInterval(() => {
  if (document.visibilityState === 'visible') load();
}, REFRESH_MS);
