/**
 * Sentinel dashboard. Plain JavaScript, no build step.
 * User data (site names, URLs, keywords, channel names) is always rendered with
 * textContent, never as HTML.
 */

import { gradeChart, responseChart, severityBars, uptimeBars } from './charts.js';

const INTERVALS = [1, 5, 15, 30, 60];
const REFRESH_MS = 60_000;
const LANGS = ['tr', 'en'];

/** @type {Record<string, string>} */
let strings = {};
let lang = 'tr';
/** @type {any[]} */
let sites = [];
/** @type {any[]} */
let channels = [];
/** @type {any[]} */
let heartbeats = [];
/** @type {any[]} */
let integrations = [];
/** @type {any[]} */
let customers = [];
let ports = [];
/** @type {any[]} */
let windows = [];
/** @type {{ last_tick_at: number | null, stale: boolean, last_error: { at: number, message: string } | null } | null} */
let worker = null;
/** What customers may see; a site's name and status are always shown. Defaults match the server's. */
const SHARE_KEYS = ['uptime', 'response', 'incidents', 'ssl', 'domain', 'grade', 'findings', 'report'];
const SHARE_DEFAULTS = { uptime: true, response: true, incidents: true, ssl: true, domain: true, grade: false, findings: false, report: false };
/** @type {Record<string, boolean> | null} share flags of the site being edited, as loaded */
let editingShare = null;
/** @type {number | null} id of the customer whose sites are being edited */
let editingCustomer = null;
/** @type {number | null} id of the site being edited, null when adding */
let editingId = null;

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/* ---------- i18n ---------- */

/**
 * @param {string} key
 * @param {Record<string, string | number>} [params]
 */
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
  const response = await fetch(`/i18n/${next}.json`);
  strings = await response.json();
  lang = next;
  document.documentElement.lang = next;
  /** @type {HTMLSelectElement} */ ($('lang-select')).value = next;
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.getAttribute('data-i18n'));
  for (const el of document.querySelectorAll('[data-i18n-label]')) el.setAttribute('aria-label', t(el.getAttribute('data-i18n-label')));
  fillIntervalOptions();
  render();
}

/* ---------- theme (two-state toggle: system default or the opposite of it) ---------- */

const meta = /** @type {HTMLMetaElement} */ (document.querySelector('meta[name="color-scheme"]'));
const systemDark = matchMedia('(prefers-color-scheme: dark)');

function storedScheme() {
  try {
    return localStorage.getItem('color-scheme');
  } catch {
    return null;
  }
}

function toggleTheme() {
  const system = systemDark.matches ? 'dark' : 'light';
  const rendered = storedScheme() ?? system;
  const target = rendered === 'dark' ? 'light' : 'dark';
  try {
    if (target === system) localStorage.removeItem('color-scheme');
    else localStorage.setItem('color-scheme', target);
  } catch {}
  meta.content = target === system ? 'light dark' : target;
}

window.addEventListener('storage', (event) => {
  if (event.key === 'color-scheme') meta.content = event.newValue ?? 'light dark';
  if (event.key === 'lang' && event.newValue && LANGS.includes(event.newValue)) setLanguage(event.newValue);
});

/* ---------- API ---------- */

/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [options]
 */
async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers: options.body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    credentials: 'same-origin',
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 403 && data.error === 'read_only') toast(t('team.readOnlyRefused'));
  return { ok: response.ok, status: response.status, data };
}

async function load() {
  const [s, c, b, i, u, w, p, m, me] = await Promise.all([
    api('/sites'), api('/channels'), api('/heartbeats'), api('/integrations'), api('/customers'), api('/worker'), api('/ports'), api('/maintenance-windows'), api('/me'),
  ]);
  // Viewers see everything but no controls that change data; the API refuses their changes anyway.
  const readOnly = me.ok && me.data.role === 'viewer';
  document.body.classList.toggle('read-only', readOnly);
  $('readonly-banner').hidden = !readOnly;
  // The worker banner is a hint: a failed request only hides it.
  worker = w.ok ? w.data : null;
  if (!s.ok || !c.ok || !b.ok || !i.ok || !u.ok || !p.ok || !m.ok) {
    $('sites-message').textContent = t('sites.loadError');
    $('sites-message').hidden = false;
    return;
  }
  sites = s.data.sites;
  channels = c.data.channels;
  heartbeats = b.data.heartbeats;
  integrations = i.data.integrations;
  customers = u.data.customers;
  ports = p.data.ports;
  windows = m.data.windows;
  render();
}

/* ---------- rendering ---------- */

/**
 * Creates an element. Text is set with textContent only.
 * @param {string} tag
 * @param {Record<string, any>} [props]
 * @param {(Node | string | null | false)[]} [children]
 */
function h(tag, props = {}, children = []) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') el.textContent = String(value);
    else if (key === 'class') el.className = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child === null || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

function render() {
  if (!strings['app.title']) return;
  renderWorker();
  renderSites();
  renderHeartbeats();
  renderPorts();
  renderWindows();
  renderIntegrations();
  renderChannels();
  renderCustomers();
  if (detail) renderDetail();
  if (historyData) renderHistory();
}

/** Warns when the cron worker has stopped or a background job failed. */
function renderWorker() {
  const banner = $('worker-banner');
  const messages = [];
  if (worker?.stale) {
    messages.push(worker.last_tick_at === null
      ? t('worker.never')
      : t('worker.stale', { minutes: Math.max(1, Math.round((Date.now() - worker.last_tick_at) / 60_000)) }));
  }
  if (worker?.last_error) messages.push(t('worker.error', { time: formatTime(worker.last_error.at), message: worker.last_error.message }));
  banner.replaceChildren(...messages.map((m) => h('p', { text: m })));
  banner.hidden = messages.length === 0;
  banner.classList.toggle('banner-danger', Boolean(worker?.stale));
}

/** @param {number} ms */
function formatDate(ms) {
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(ms));
}

function formatTime(ts) {
  if (!ts) return t('site.never');
  return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'medium' }).format(new Date(ts));
}

/** @param {string} label @param {string} value @param {boolean} [mono] */
function meta_(label, value, mono = false) {
  return h('div', {}, [h('dt', { text: label }), h('dd', { text: value, class: mono ? 'num' : undefined })]);
}

function renderSites() {
  const list = $('site-list');
  list.replaceChildren();
  const message = $('sites-message');
  message.hidden = sites.length > 0;
  message.textContent = t('sites.empty');

  for (const site of sites) {
    const details = [meta_(t('site.lastCheck'), formatTime(site.last_check_at))];
    if (site.last_response_ms != null) details.push(meta_(t('site.response'), `${site.last_response_ms} ms`, true));
    if (site.last_status_code != null) details.push(meta_(t('site.statusCode'), String(site.last_status_code), true));
    if (site.last_error) details.push(meta_(t('site.error'), site.last_error, true));
    if (site.keyword_ok != null) details.push(meta_(t('site.keyword'), t(site.keyword_ok ? 'site.keywordOk' : 'site.keywordFail')));
    if (site.headers) details.push(meta_(t('site.headers'), `${site.headers.length}/6`, true));
    if (site.cookies && site.cookies.length > 0) {
      const weak = site.cookies.filter((c) => !c.secure || !c.httponly || !c.samesite).length;
      details.push(meta_(t('site.cookies'), weak ? t('site.cookiesWeak', { weak, n: site.cookies.length }) : t('site.cookiesOk', { n: site.cookies.length })));
    }
    if (site.version_leaks && site.version_leaks.length > 0) {
      details.push(meta_(t('site.versionLeaks'), site.version_leaks.map((l) => `${l.header}: ${l.value}`).join(', '), true));
    }
    if (site.https_redirect_ok != null) details.push(meta_(t('site.httpsRedirect'), t(site.https_redirect_ok ? 'site.yes' : 'site.no')));
    if (site.ssl_not_after != null) {
      const days = Math.floor((site.ssl_not_after - Date.now()) / 864e5);
      details.push(meta_(t('site.ssl'), days < 0 ? t('site.sslExpired') : t('site.sslDays', { n: days, date: formatDate(site.ssl_not_after) })));
    }
    if (site.cms?.version) {
      details.push(meta_(t('site.cms'), site.cms.outdated
        ? t('site.cmsBehind', { name: site.cms.name, version: site.cms.version, latest: site.cms.latest })
        : `${site.cms.name} ${site.cms.version}`, true));
    }
    if (site.links_checked != null) {
      const broken = site.broken_links ?? [];
      details.push(meta_(t('site.links'), broken.length ? t('site.linksBroken', { broken: broken.length, n: site.links_checked }) : t('site.linksOk', { n: site.links_checked })));
    }

    const titleId = `site-${site.id}-name`;
    list.append(
      h('li', { class: 'site', 'aria-labelledby': titleId }, [
        h('div', { class: 'site-head' }, [
          site.score && h('span', { class: `grade grade-${site.score.grade}`, title: t('score.title', { grade: site.score.grade, points: site.score.points }), 'aria-label': t('score.title', { grade: site.score.grade, points: site.score.points }), text: site.score.grade }),
          h('h3', { class: 'site-name', id: titleId }, [h('a', { href: `#/site/${site.id}`, text: site.name })]),
          h('span', { class: `badge badge-${site.status}`, text: t(`status.${site.status}`) }),
          h('span', { class: 'muted', text: t('site.interval', { n: site.interval_min }) }),
          site.maintenance_window && !site.maintenance && h('span', { class: 'badge badge-MAINTENANCE', text: t('mw.siteBadge') }),
          site.scripts_pending > 0 && h('span', { class: 'badge badge-review', text: t('scripts.review', { n: site.scripts_pending }) }),
          site.dns_pending > 0 && h('span', { class: 'badge badge-review', text: t('dns.review', { n: site.dns_pending }) }),
          site.certs_pending > 0 && h('span', { class: 'badge badge-review', text: t('certs.review', { n: site.certs_pending }) }),
          site.vulnerable_libraries > 0 && h('span', { class: 'badge badge-review', text: t('libraries.badge', { n: site.vulnerable_libraries }) }),
          site.on_public_page && h('span', { class: 'badge', text: t('public.badge') }),
          site.exposed_files?.length > 0 && h('span', { class: 'badge badge-DOWN', text: t('exposed.badge', { n: site.exposed_files.length }) }),
        ]),
        h('a', { class: 'site-url', href: site.url, target: '_blank', rel: 'noopener noreferrer', text: site.url }),
        h('dl', { class: 'site-meta' }, details),
        Array.isArray(site.exposed_files) && site.exposed_files.length > 0 &&
          h('ul', { class: 'broken-links', 'aria-label': t('exposed.list') }, site.exposed_files.map((path) =>
            h('li', {}, [h('span', { text: t('exposed.tag') }), h('code', { class: 'num', text: path })]))),
        Array.isArray(site.takeover) && site.takeover.length > 0 &&
          h('ul', { class: 'broken-links', 'aria-label': t('takeover.list') }, site.takeover.map((name) =>
            h('li', {}, [h('span', { text: t('takeover.tag') }), h('code', { class: 'num', text: name })]))),
        Array.isArray(site.dnsbl) && site.dnsbl.length > 0 &&
          h('ul', { class: 'broken-links', 'aria-label': t('dnsbl.list') }, site.dnsbl.map((l) =>
            h('li', {}, [h('span', { text: t('dnsbl.tag') }), h('code', { class: 'num', text: l.target }), ` ${l.list}`]))),
        Array.isArray(site.lookalikes) && site.lookalikes.length > 0 &&
          h('ul', { class: 'broken-links', 'aria-label': t('lookalike.list') }, site.lookalikes.map((name) =>
            h('li', {}, [h('span', { text: t('lookalike.tag') }), h('code', { class: 'num', text: name })]))),
        Array.isArray(site.seo_spam) && site.seo_spam.length > 0 &&
          h('ul', { class: 'broken-links', 'aria-label': t('spam.list') }, site.seo_spam.map((code) =>
            h('li', {}, [h('span', { text: t('spam.tag') }), t(`spam.reason.${code}`)]))),
        Array.isArray(site.search_blocked) && site.search_blocked.length > 0 &&
          h('ul', { class: 'broken-links', 'aria-label': t('search.list') }, site.search_blocked.map((code) =>
            h('li', {}, [h('span', { text: t('search.tag') }), t(`search.reason.${code}`)]))),
        Array.isArray(site.broken_links) && site.broken_links.length > 0 &&
          h('ul', { class: 'broken-links', 'aria-label': t('site.linksBrokenList') }, site.broken_links.map((link) =>
            h('li', {}, [
              h('span', { class: 'num', text: link.status ? String(link.status) : t(`linkError.${link.error === 'timeout' ? 'timeout' : 'network'}`) }),
              h('a', { href: link.url, target: '_blank', rel: 'noopener noreferrer', class: 'num', text: link.url }),
            ]))),
        h('div', { class: 'site-actions', role: 'group', 'aria-label': t('site.actions', { name: site.name }) }, [
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.edit'), onclick: () => openSiteDialog(site) }),
          h('button', {
            type: 'button',
            class: 'button button-ghost button-small',
            text: t(site.active ? 'action.pause' : 'action.resume'),
            onclick: () => updateSite(site.id, { active: !site.active }),
          }),
          h('button', {
            type: 'button',
            class: 'button button-ghost button-small',
            text: t(site.maintenance ? 'action.maintenanceOff' : 'action.maintenanceOn'),
            onclick: () => setMaintenance(site.id, !site.maintenance),
          }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.scripts'), onclick: () => openScriptsDialog(site) }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.dns'), onclick: () => openDnsDialog(site) }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.certs'), onclick: () => openCertsDialog(site) }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.delete'), onclick: () => confirmDeleteSite(site) }),
        ]),
      ]),
    );
  }
}

const HB_BADGE = { UP: 'badge-UP', LATE: 'badge-DOWN', FAILED: 'badge-DOWN', NEW: '', PAUSED: '' };

function renderHeartbeats() {
  const list = $('hb-list');
  list.replaceChildren();
  const message = $('hb-message');
  message.hidden = heartbeats.length > 0;
  message.textContent = t('hb.empty');
  for (const hb of heartbeats) {
    list.append(
      h('li', { class: 'channel' }, [
        h('div', { class: 'channel-info' }, [
          h('strong', { text: hb.name }),
          h('span', { class: `badge ${HB_BADGE[hb.state] ?? ''}`, text: t(`hb.state.${hb.state}`) }),
          h('span', { class: 'muted', text: t('hb.every', { interval: hb.interval_min, grace: hb.grace_min }) }),
          h('span', { class: 'hint', text: `${t('hb.lastPing')}: ${hb.last_ping_at ? formatTime(hb.last_ping_at) : t('hb.never')}` }),
        ]),
        h('div', { class: 'site-actions' }, [
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.delete'), onclick: () => confirmDeleteHeartbeat(hb) }),
        ]),
      ]),
    );
  }
}

const PORT_BADGE = { UP: 'badge-UP', DOWN: 'badge-DOWN', UNKNOWN: '', PAUSED: '' };

function renderPorts() {
  const select = /** @type {HTMLSelectElement} */ ($('port-interval'));
  const chosen = select.value || '5';
  select.replaceChildren(...INTERVALS.map((n) => h('option', { value: n, text: t('form.intervalOption', { n }) })));
  select.value = chosen;

  const list = $('port-list');
  list.replaceChildren();
  const message = $('port-message');
  message.hidden = ports.length > 0;
  message.textContent = t('port.empty');
  for (const port of ports) {
    const last = port.last_check_at
      ? `${t('port.lastCheck')}: ${formatTime(port.last_check_at)}${port.last_ms != null && !port.last_error ? ` · ${port.last_ms} ms` : ''}`
      : `${t('port.lastCheck')}: ${t('site.never')}`;
    list.append(
      h('li', { class: 'channel' }, [
        h('div', { class: 'channel-info' }, [
          h('strong', { text: port.name }),
          h('span', { class: `badge ${PORT_BADGE[port.state] ?? ''}`, text: t(`port.state.${port.state}`) }),
          h('span', { class: 'mono', text: `${port.host.includes(':') ? `[${port.host}]` : port.host}:${port.port}${port.tls ? ' · TLS' : ''}` }),
          h('span', { class: 'muted', text: t('site.interval', { n: port.interval_min }) }),
          h('span', { class: 'hint', text: port.last_error ? `${last} · ${t(`port.error.${port.last_error}`)}` : last }),
        ]),
        h('div', { class: 'site-actions' }, [
          h('button', {
            type: 'button',
            class: 'button button-ghost button-small',
            text: t(port.active ? 'action.pause' : 'action.resume'),
            onclick: () => setPortActive(port, !port.active),
          }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.delete'), onclick: () => confirmDeletePort(port) }),
        ]),
      ]),
    );
  }
}

function renderWindows() {
  const select = /** @type {HTMLSelectElement} */ ($('mw-site'));
  const chosen = select.value;
  select.replaceChildren(
    h('option', { value: '', text: t('mw.allSites') }),
    ...sites.map((site) => h('option', { value: site.id, text: site.name })),
  );
  if ([...select.options].some((o) => o.value === chosen)) select.value = chosen;

  const list = $('mw-list');
  list.replaceChildren();
  const message = $('mw-message');
  message.hidden = windows.length > 0;
  message.textContent = t('mw.empty');
  const range = (start, end) => {
    const format = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
    return `${format.format(new Date(start))} – ${format.format(new Date(end))}`;
  };
  for (const w of windows) {
    const state = w.ended ? 'ended' : w.open ? 'open' : 'planned';
    list.append(
      h('li', { class: 'channel' }, [
        h('div', { class: 'channel-info' }, [
          h('strong', { text: w.site_name ?? t('mw.allSites') }),
          h('span', { class: `badge ${state === 'open' ? 'badge-MAINTENANCE' : ''}`, text: t(`mw.state.${state}`) }),
          h('span', { class: 'mono', text: w.ended ? range(w.starts_at, w.ends_at) : range(w.next_start, w.next_end) }),
          h('span', { class: 'muted', text: t(`mw.repeat.${w.repeat}`) }),
          w.note && h('span', { class: 'hint', text: w.note }),
        ]),
        h('div', { class: 'site-actions' }, [
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.delete'), onclick: () => confirmDeleteWindow(w) }),
        ]),
      ]),
    );
  }
}

/** @param {FormDataEntryValue | null} value  a datetime-local value, read in the browser's time zone */
function localTime(value) {
  const ms = value ? new Date(String(value)).getTime() : NaN;
  return Number.isFinite(ms) ? ms : null;
}

async function submitWindow(event) {
  event.preventDefault();
  const form = /** @type {HTMLFormElement} */ (event.target);
  const data = new FormData(form);
  const body = {
    site_id: data.get('site_id') ? Number(data.get('site_id')) : null,
    starts_at: localTime(data.get('starts_at')),
    ends_at: localTime(data.get('ends_at')),
    repeat: String(data.get('repeat') ?? 'none'),
    note: String(data.get('note') ?? '').trim() || null,
  };
  const result = await api('/maintenance-windows', { method: 'POST', body });
  if (result.status === 422) {
    showFieldErrors('mw', result.data.fields ?? {});
    return;
  }
  showFieldErrors('mw', {});
  if (!result.ok) {
    toast(t('error.generic'));
    return;
  }
  form.reset();
  toast(t('toast.saved'));
  await load();
}

/** @param {{ id: number, site_name: string | null }} w */
async function confirmDeleteWindow(w) {
  if (!(await confirmAction(t('deleteWindow.title', { name: w.site_name ?? t('mw.allSites') }), t('deleteWindow.body')))) return;
  const result = await api(`/maintenance-windows/${w.id}`, { method: 'DELETE' });
  toast(t(result.ok ? 'toast.deleted' : 'error.generic'));
  await load();
}

async function submitPort(event) {
  event.preventDefault();
  const form = /** @type {HTMLFormElement} */ (event.target);
  const data = new FormData(form);
  const body = {
    name: String(data.get('name') ?? ''),
    host: String(data.get('host') ?? ''),
    port: Number(data.get('port')),
    interval_min: Number(data.get('interval_min')),
    tls: data.get('tls') === 'on',
  };
  const result = await api('/ports', { method: 'POST', body });
  if (result.status === 422) {
    showFieldErrors('port', result.data.fields ?? {});
    return;
  }
  showFieldErrors('port', {});
  if (!result.ok) {
    toast(t('error.generic'));
    return;
  }
  form.reset();
  toast(t('toast.saved'));
  await load();
}

/** @param {{ id: number }} port @param {boolean} active */
async function setPortActive(port, active) {
  const result = await api(`/ports/${port.id}`, { method: 'PATCH', body: { active } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  await load();
}

/** @param {{ id: number, name: string }} port */
async function confirmDeletePort(port) {
  if (!(await confirmAction(t('deletePort.title', { name: port.name }), t('deletePort.body')))) return;
  const result = await api(`/ports/${port.id}`, { method: 'DELETE' });
  toast(t(result.ok ? 'toast.deleted' : 'error.generic'));
  await load();
}

async function submitHeartbeat(event) {
  event.preventDefault();
  const form = /** @type {HTMLFormElement} */ (event.target);
  const data = new FormData(form);
  const body = {
    name: String(data.get('name') ?? ''),
    interval_min: Number(data.get('interval_min')),
    grace_min: Number(data.get('grace_min')),
  };
  const result = await api('/heartbeats', { method: 'POST', body });
  if (result.status === 422) {
    showFieldErrors('hb', result.data.fields ?? {});
    return;
  }
  showFieldErrors('hb', {});
  if (!result.ok) {
    toast(t('error.generic'));
    return;
  }
  form.reset();
  const base = `${location.origin}/hb/${result.data.token}`;
  $('hb-created-title').textContent = t('hb.createdTitle', { name: result.data.heartbeat.name });
  /** @type {HTMLInputElement} */ ($('hb-ping-url')).value = base;
  /** @type {HTMLInputElement} */ ($('hb-fail-url')).value = `${base}/fail`;
  const dialog = /** @type {HTMLDialogElement} */ ($('hb-created-dialog'));
  dialog.addEventListener('close', () => {
    // Forget the token once the dialog is closed.
    /** @type {HTMLInputElement} */ ($('hb-ping-url')).value = '';
    /** @type {HTMLInputElement} */ ($('hb-fail-url')).value = '';
  }, { once: true });
  dialog.showModal();
  /** @type {HTMLInputElement} */ ($('hb-ping-url')).select();
  await load();
}

async function confirmDeleteHeartbeat(hb) {
  if (!(await confirmAction(t('deleteHb.title', { name: hb.name }), t('deleteHb.body')))) return;
  const result = await api(`/heartbeats/${hb.id}`, { method: 'DELETE' });
  toast(t(result.ok ? 'toast.deleted' : 'error.generic'));
  await load();
}

function renderChannels() {
  const list = $('channel-list');
  list.replaceChildren();
  const message = $('channels-message');
  message.hidden = channels.length > 0;
  message.textContent = t('channels.empty');

  for (const channel of channels) {
    list.append(
      h('li', { class: 'channel' }, [
        h('div', { class: 'channel-info' }, [
          h('strong', { text: channel.name }),
          h('span', { class: 'muted', text: t(`channels.${channel.type}`) }),
          h('code', { class: 'mono', text: channel.secret_name }),
          !channel.enabled && h('span', { class: 'badge', text: t('channels.disabled') }),
          channel.is_default && h('span', { class: 'badge badge-UP', text: t('channels.default') }),
          channel.site_count > 0 && h('span', { class: 'muted', text: t('channels.siteCount', { n: channel.site_count }) }),
        ]),
        h('div', { class: 'site-actions' }, [
          h('button', {
            type: 'button',
            class: 'button button-ghost button-small',
            text: t(channel.is_default ? 'channels.unsetDefault' : 'channels.setDefault'),
            onclick: () => setChannelDefault(channel, !channel.is_default),
          }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.test'), onclick: () => testChannel(channel) }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.delete'), onclick: () => confirmDeleteChannel(channel) }),
        ]),
      ]),
    );
  }
}

/* ---------- feedback ---------- */

let toastTimer = 0;
/** @param {string} text */
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.textContent = ''), 5000);
}

/**
 * Shows field errors from a 422 response next to their inputs.
 * @param {string} prefix  id prefix, e.g. "site" or "channel"
 * @param {Record<string, string>} fields
 * @param {Record<string, string>} [aliases]  field name → id suffix
 */
function showFieldErrors(prefix, fields, aliases = {}) {
  for (const el of document.querySelectorAll(`[id^="${prefix}-"][id$="-error"]`)) {
    el.hidden = true;
    el.textContent = '';
  }
  for (const input of document.querySelectorAll(`[id^="${prefix}-"][aria-invalid]`)) input.removeAttribute('aria-invalid');
  let first = null;
  for (const [field, code] of Object.entries(fields)) {
    const suffix = aliases[field] ?? field;
    const error = document.getElementById(`${prefix}-${suffix}-error`);
    if (!error) continue;
    error.textContent = t(`error.${code}`);
    error.hidden = false;
    const input = document.querySelector(`[aria-describedby~="${prefix}-${suffix}-error"]`);
    input?.setAttribute('aria-invalid', 'true');
    first ??= input;
  }
  /** @type {HTMLElement | null} */ (first)?.focus();
}

/* ---------- site dialog ---------- */

function fillIntervalOptions() {
  const select = /** @type {HTMLSelectElement} */ ($('site-interval'));
  const current = select.value || '5';
  select.replaceChildren(...INTERVALS.map((n) => h('option', { value: n, text: t('form.intervalOption', { n }) })));
  select.value = current;
}

/** @param {any | null} site */
async function openSiteDialog(site = null) {
  editingId = site ? site.id : null;
  const form = /** @type {HTMLFormElement} */ ($('site-form'));
  form.reset();
  showFieldErrors('site', {});
  $('site-form-error').hidden = true;
  $('site-dialog-title').textContent = t(site ? 'form.editTitle' : 'form.addTitle');
  form.elements.namedItem('name').value = site?.name ?? '';
  form.elements.namedItem('url').value = site?.url ?? '';
  form.elements.namedItem('interval_min').value = String(site?.interval_min ?? 5);
  form.elements.namedItem('keyword').value = site?.keyword ?? '';
  form.elements.namedItem('error_keyword').value = site?.error_keyword ?? '';
  form.elements.namedItem('http_method').value = site?.http_method ?? 'GET';
  form.elements.namedItem('expected_status').value = site?.expected_status ?? '';
  form.elements.namedItem('request_headers').value = site?.request_headers ?? '';
  form.elements.namedItem('auth_secret').value = site?.auth_secret ?? '';
  form.elements.namedItem('request_body').value = site?.request_body ?? '';
  form.elements.namedItem('json_assertions').value = site?.json_assertions ?? '';
  // Open the API options when the site uses any of them.
  /** @type {HTMLDetailsElement} */ ($('site-api')).open = Boolean(site && (site.http_method !== 'GET' || site.expected_status
    || site.request_headers || site.auth_secret || site.request_body || site.json_assertions));
  form.elements.namedItem('check_exposed').checked = site?.check_exposed ?? true;
  form.elements.namedItem('check_spam').checked = site?.check_spam ?? true;
  editingPublic = null;
  fillPublic({ enabled: false, label: null, position: 0 });
  const chosen = new Set(site?.channel_ids ?? []);
  $('site-channels').replaceChildren(
    ...(channels.length === 0
      ? [h('p', { class: 'muted', text: t('form.noChannels') })]
      : channels.map((channel) =>
          h('label', { class: 'check' }, [
            h('input', { type: 'checkbox', name: 'channel_ids', value: String(channel.id), checked: chosen.has(channel.id) }),
            h('span', { text: `${channel.name} · ${t(`channels.${channel.type}`)}` }),
          ]))),
  );
  editingShare = null;
  renderShareChecks(SHARE_DEFAULTS);
  /** @type {HTMLDialogElement} */ ($('site-dialog')).showModal();
  if (site) {
    const [result, page] = await Promise.all([api(`/sites/${site.id}/share`), api(`/sites/${site.id}/public`)]);
    if (editingId !== site.id) return;
    if (result.ok) {
      editingShare = result.data.share;
      renderShareChecks(editingShare);
    }
    if (page.ok) {
      editingPublic = page.data.public;
      fillPublic(editingPublic);
    }
  }
}

/** @type {{ enabled: boolean, label: string | null, position: number } | null} */
let editingPublic = null;

/** @param {{ enabled: boolean, label: string | null, position: number }} page */
function fillPublic(page) {
  /** @type {HTMLInputElement} */ ($('site-public')).checked = page.enabled;
  /** @type {HTMLInputElement} */ ($('site-public-label')).value = page.label ?? '';
  /** @type {HTMLInputElement} */ ($('site-public-position')).value = String(page.position);
  $('site-public-options').hidden = !page.enabled;
}

/** @param {Record<string, boolean>} share */
function renderShareChecks(share) {
  $('site-share').replaceChildren(
    ...SHARE_KEYS.map((key) =>
      h('label', { class: 'check' }, [
        h('input', { type: 'checkbox', name: 'share', value: key, checked: share[key] }),
        h('span', { text: t(`share.${key}`) }),
      ])),
  );
}

const API_FIELDS = ['http_method', 'expected_status', 'request_headers', 'auth_secret', 'request_body', 'json_assertions'];

async function submitSite(event) {
  event.preventDefault();
  const form = /** @type {HTMLFormElement} */ (event.target);
  const data = new FormData(form);
  const body = {
    name: String(data.get('name') ?? ''),
    url: String(data.get('url') ?? ''),
    interval_min: Number(data.get('interval_min')),
    keyword: String(data.get('keyword') ?? ''),
    error_keyword: String(data.get('error_keyword') ?? ''),
    channel_ids: data.getAll('channel_ids').map(Number),
    check_exposed: data.has('check_exposed'),
    check_spam: data.has('check_spam'),
    http_method: String(data.get('http_method') ?? 'GET'),
    expected_status: String(data.get('expected_status') ?? ''),
    request_headers: String(data.get('request_headers') ?? ''),
    auth_secret: String(data.get('auth_secret') ?? '').trim().toUpperCase(),
    request_body: String(data.get('request_body') ?? ''),
    json_assertions: String(data.get('json_assertions') ?? ''),
  };
  const result = editingId === null
    ? await api('/sites', { method: 'POST', body })
    : await api(`/sites/${editingId}`, { method: 'PUT', body });
  if (result.status === 422) {
    const fields = result.data.fields ?? {};
    if (API_FIELDS.some((f) => f in fields)) /** @type {HTMLDetailsElement} */ ($('site-api')).open = true;
    showFieldErrors('site', fields, { interval_min: 'interval_min' });
    return;
  }
  if (!result.ok) {
    $('site-form-error').textContent = t('error.generic');
    $('site-form-error').hidden = false;
    return;
  }
  const chosen = new Set(data.getAll('share').map(String));
  const share = Object.fromEntries(SHARE_KEYS.map((key) => [key, chosen.has(key)]));
  const before = editingShare ?? SHARE_DEFAULTS;
  if (SHARE_KEYS.some((key) => share[key] !== before[key])) {
    const siteId = editingId ?? result.data.site?.id;
    const saved = siteId ? await api(`/sites/${siteId}/share`, { method: 'PUT', body: share }) : { ok: false };
    if (!saved.ok) {
      $('site-form-error').textContent = t('error.generic');
      $('site-form-error').hidden = false;
      editingId = siteId ?? editingId;
      return;
    }
  }
  const page = {
    enabled: data.has('public'),
    label: String(data.get('public_label') ?? '').trim() || null,
    position: Number(data.get('public_position') || 0),
  };
  const shown = editingPublic ?? { enabled: false, label: null, position: 0 };
  if (page.enabled !== shown.enabled || (page.enabled && (page.label !== shown.label || page.position !== shown.position))) {
    const siteId = editingId ?? result.data.site?.id;
    const saved = siteId ? await api(`/sites/${siteId}/public`, { method: 'PUT', body: page }) : { ok: false, status: 0, data: {} };
    if (!saved.ok) {
      editingId = siteId ?? editingId;
      if (saved.status === 422) showFieldErrors('site', saved.data.fields ?? {});
      else {
        $('site-form-error').textContent = t('error.generic');
        $('site-form-error').hidden = false;
      }
      return;
    }
  }
  /** @type {HTMLDialogElement} */ ($('site-dialog')).close();
  toast(t('toast.saved'));
  await load();
}

/**
 * @param {number} id
 * @param {Record<string, unknown>} changes
 */
async function updateSite(id, changes) {
  const result = await api(`/sites/${id}`, { method: 'PUT', body: changes });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  await load();
}

/** @param {number} id @param {boolean} enabled */
async function setMaintenance(id, enabled) {
  const result = await api(`/sites/${id}/maintenance`, { method: 'PUT', body: { enabled } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  await load();
}

/* ---------- script domains ---------- */

/** @param {any} site */
async function openScriptsDialog(site) {
  const dialog = /** @type {HTMLDialogElement} */ ($('scripts-dialog'));
  $('scripts-title').textContent = t('scripts.title', { name: site.name });
  await Promise.all([renderScripts(site), renderResources(site), renderScriptFiles(site)]);
  if (!dialog.open) dialog.showModal();
}

/** @param {any} site */
async function renderScripts(site) {
  const list = $('scripts-list');
  const result = await api(`/sites/${site.id}/scripts`);
  const domains = result.ok ? result.data.domains : [];
  list.replaceChildren();
  $('scripts-empty').hidden = domains.length > 0;
  for (const d of domains) {
    const pending = d.status === 'pending';
    list.append(
      h('li', {}, [
        h('span', {}, [
          h('span', { class: 'script-domain', text: d.domain }),
          ' ',
          h('span', { class: `badge ${pending ? 'badge-review' : 'badge-UP'}`, text: t(pending ? 'scripts.pending' : 'scripts.approved') }),
          ' ',
          h('span', { class: 'hint', text: `${t('scripts.firstSeen')}: ${formatTime(d.first_seen)}` }),
        ]),
        h('span', { class: 'site-actions' }, [
          pending && h('button', { type: 'button', class: 'button button-primary button-small', text: t('action.approve'), onclick: () => reviewScript(site, d.domain, 'approve') }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.remove'), onclick: () => reviewScript(site, d.domain, 'remove') }),
        ]),
      ]),
    );
  }
}

/**
 * @param {any} site
 * @param {string} domain
 * @param {'approve' | 'remove'} action
 */
async function reviewScript(site, domain, action) {
  const result = await api(`/sites/${site.id}/scripts`, { method: 'POST', body: { domain, action } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  await Promise.all([renderScripts(site), renderResources(site)]);
  $('scripts-title').focus();
  await load();
}

const RESOURCE_BADGE = { pending: 'badge-review', approved: 'badge-UP', learning: 'badge-UNKNOWN', ignored: 'badge-PAUSED' };

/** @param {any} site */
async function renderResources(site) {
  const result = await api(`/sites/${site.id}/resources`);
  /** @type {any[]} */
  const resources = result.ok ? result.data.resources : [];
  const pending = resources.filter((r) => r.status === 'pending');
  const known = resources.filter((r) => r.status !== 'pending');
  $('resources-empty').hidden = resources.length > 0;
  $('resources-pending').replaceChildren(...pending.map((r) => resourceItem(site, r)));
  $('resources-list').replaceChildren(...known.map((r) => resourceItem(site, r)));
  $('resources-known').hidden = known.length === 0;
  $('resources-known-title').textContent = t('resources.known', { n: known.length });
  const all = $('resources-approve-all');
  all.hidden = pending.length < 2;
  all.textContent = t('resources.approveAll', { n: pending.length });
  // Only what is on screen is approved, not what a scan adds meanwhile.
  all.onclick = () => reviewResources(site, pending, 'approve');
}

/** @param {any} site @param {any} r */
function resourceItem(site, r) {
  const inline = r.kind === 'inline_script';
  const action = (name, label, primary) =>
    h('button', { type: 'button', class: `button ${primary ? 'button-primary' : 'button-ghost'} button-small`, text: t(label), onclick: () => reviewResources(site, [r], name) });
  const details = [
    inline && r.position && t('resources.position', { n: r.position }),
    inline && r.sample && t('resources.hosts', { hosts: r.sample }),
    `${t('scripts.firstSeen')}: ${formatTime(r.first_seen)}`,
  ].filter(Boolean);
  return h('li', {}, [
    h('span', {}, [
      h('span', { text: `${t(`resources.kind.${r.kind}`)}: ` }),
      h('span', { class: 'script-domain', text: inline ? `#${r.key.slice(0, 8)}` : r.key }),
      ' ',
      h('span', { class: `badge ${RESOURCE_BADGE[r.status]}`, text: t(r.changed ? 'resources.status.changed' : `resources.status.${r.status}`) }),
      ' ',
      h('span', { class: 'hint', text: details.join(' · ') }),
    ]),
    h('span', { class: 'site-actions' }, [
      r.status === 'pending' && action('approve', 'action.approve', true),
      inline && (r.status === 'ignored' ? action('watch', 'scriptFiles.watch', false) : action('ignore', 'scriptFiles.ignore', false)),
    ]),
  ]);
}

/**
 * @param {any} site
 * @param {any[]} resources
 * @param {'approve' | 'ignore' | 'watch'} action
 */
async function reviewResources(site, resources, action) {
  const items = resources.map(({ kind, key }) => ({ kind, key }));
  let ok = true;
  for (let i = 0; i < items.length && ok; i += 300) {
    ok = (await api(`/sites/${site.id}/resources`, { method: 'POST', body: { action, items: items.slice(i, i + 300) } })).ok;
  }
  toast(t(ok ? 'toast.saved' : 'error.generic'));
  await renderResources(site);
  $('scripts-title').focus();
  await load();
}

const FILE_BADGE = { changed: 'badge-review', watched: 'badge-UP', learning: 'badge-UNKNOWN', ignored: 'badge-PAUSED' };

/** @param {any} site */
async function renderScriptFiles(site) {
  const result = await api(`/sites/${site.id}/script-files`);
  const files = result.ok ? result.data.files : [];
  $('script-files-empty').hidden = files.length > 0;
  const action = (file, name, label, primary) =>
    h('button', { type: 'button', class: `button ${primary ? 'button-primary' : 'button-ghost'} button-small`, text: t(label), onclick: () => reviewScriptFile(site, file.url, name) });
  $('script-files-list').replaceChildren(
    ...files.map((f) =>
      h('li', {}, [
        h('span', {}, [
          h('span', { class: 'script-domain', text: f.url }),
          ' ',
          h('span', { class: `badge ${FILE_BADGE[f.status]}`, text: t(`scriptFiles.status.${f.status}`) }),
          ' ',
          f.changed_at && h('span', { class: 'hint', text: `${t('scriptFiles.changedAt')}: ${formatTime(f.changed_at)}` }),
        ]),
        h('span', { class: 'site-actions' }, [
          f.status === 'changed' && action(f, 'approve', 'action.approve', true),
          f.status === 'ignored' ? action(f, 'watch', 'scriptFiles.watch', false) : action(f, 'ignore', 'scriptFiles.ignore', false),
        ]),
      ]),
    ),
  );
}

/**
 * @param {any} site
 * @param {string} url
 * @param {'approve' | 'ignore' | 'watch'} action
 */
async function reviewScriptFile(site, url, action) {
  const result = await api(`/sites/${site.id}/script-files`, { method: 'POST', body: { url, action } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  await renderScriptFiles(site);
  $('scripts-title').focus();
  await load();
}

/* ---------- DNS records ---------- */

/** @param {any} site */
async function openDnsDialog(site) {
  const dialog = /** @type {HTMLDialogElement} */ ($('dns-dialog'));
  $('dns-title').textContent = t('dns.title', { name: site.name });
  await renderDns(site);
  if (!dialog.open) dialog.showModal();
}

/** @param {any} site */
async function renderDns(site) {
  const list = $('dns-list');
  const result = await api(`/sites/${site.id}/dns`);
  const records = result.ok ? result.data.records : [];
  list.replaceChildren();
  $('dns-empty').hidden = records.length > 0;
  for (const r of records) {
    const pending = r.status === 'pending';
    list.append(
      h('li', {}, [
        h('span', {}, [
          h('span', { class: 'script-domain', text: `${r.type} ${r.value}` }),
          ' ',
          h('span', { class: `badge ${pending ? 'badge-review' : 'badge-UP'}`, text: t(pending ? 'scripts.pending' : 'scripts.approved') }),
          ' ',
          h('span', { class: 'hint', text: `${t('dns.lastSeen')}: ${formatTime(r.last_seen)}` }),
        ]),
        h('span', { class: 'site-actions' }, [
          pending && h('button', { type: 'button', class: 'button button-primary button-small', text: t('action.approve'), onclick: () => reviewDns(site, r, 'approve') }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.remove'), onclick: () => reviewDns(site, r, 'remove') }),
        ]),
      ]),
    );
  }
}

/**
 * @param {any} site
 * @param {{ type: string, value: string }} record
 * @param {'approve' | 'remove'} action
 */
async function reviewDns(site, record, action) {
  const result = await api(`/sites/${site.id}/dns`, { method: 'POST', body: { type: record.type, value: record.value, action } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  await renderDns(site);
  $('dns-title').focus();
  await load();
}

/* ---------- certificates and subdomains ---------- */

/** @param {any} site */
async function openCertsDialog(site) {
  const dialog = /** @type {HTMLDialogElement} */ ($('certs-dialog'));
  $('certs-title').textContent = t('certs.title', { name: site.name });
  await renderCerts(site);
  if (!dialog.open) dialog.showModal();
}

/** @param {any} site */
async function renderCerts(site) {
  const result = await api(`/sites/${site.id}/certs`);
  const entries = result.ok ? result.data.entries : [];
  $('certs-empty').hidden = entries.length > 0;
  for (const kind of ['issuer', 'subdomain']) {
    const list = $(kind === 'issuer' ? 'certs-issuers' : 'certs-subdomains');
    list.replaceChildren();
    for (const e of entries.filter((x) => x.kind === kind)) {
      const pending = e.status === 'pending';
      list.append(
        h('li', {}, [
          h('span', {}, [
            h('span', { class: 'script-domain', text: e.value }),
            ' ',
            kind === 'issuer' && h('span', { class: `badge ${pending ? 'badge-review' : 'badge-UP'}`, text: t(pending ? 'scripts.pending' : 'scripts.approved') }),
            ' ',
            h('span', { class: 'hint', text: `${t('scripts.firstSeen')}: ${formatTime(e.first_seen)}` }),
          ]),
          h('span', { class: 'site-actions' }, [
            pending && h('button', { type: 'button', class: 'button button-primary button-small', text: t('action.approve'), onclick: () => reviewCert(site, e, 'approve') }),
            h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.remove'), onclick: () => reviewCert(site, e, 'remove') }),
          ]),
        ]),
      );
    }
  }
}

/**
 * @param {any} site
 * @param {{ kind: string, value: string }} entry
 * @param {'approve' | 'remove'} action
 */
async function reviewCert(site, entry, action) {
  const result = await api(`/sites/${site.id}/certs`, { method: 'POST', body: { kind: entry.kind, value: entry.value, action } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  await renderCerts(site);
  $('certs-title').focus();
  await load();
}

/* ---------- alert settings ---------- */

/** @param {Record<string, string | number>} settings */
function fillAlertSettings(settings) {
  for (const [key, value] of Object.entries(settings)) {
    const field = /** @type {HTMLInputElement | null} */ (document.getElementById(`alerts-${key}`));
    if (field) field.value = String(value);
  }
}

async function loadAlertSettings() {
  const result = await api('/settings/alerts');
  if (result.ok) fillAlertSettings(result.data.settings);
}

/** @param {SubmitEvent} event */
async function submitAlertSettings(event) {
  event.preventDefault();
  const fields = /** @type {HTMLInputElement[]} */ ([.../** @type {HTMLFormElement} */ ($('alert-settings-form')).elements].filter((el) => 'name' in el && el.name));
  const body = Object.fromEntries(fields.map((f) => [f.name, f.name === 'language' ? f.value : f.value.trim() === '' ? null : Number(f.value)]));
  const result = await api('/settings/alerts', { method: 'PUT', body });
  const errors = result.ok ? {} : (result.data?.fields ?? {});
  for (const field of fields) {
    const code = errors[field.name];
    const error = $(`alerts-${field.name}-error`);
    error.hidden = !code;
    error.textContent = code ? t(`error.${code}`, { min: field.min, max: field.max }) : '';
    if (code) field.setAttribute('aria-invalid', 'true');
    else field.removeAttribute('aria-invalid');
  }
  if (result.ok) fillAlertSettings(result.data.settings);
  if (Object.keys(errors).length === 0) toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  fields.find((f) => errors[f.name])?.focus();
}

/* ---------- second-location confirmation ---------- */

async function loadSecondLocation() {
  const result = await api('/settings/second-location');
  if (result.ok) /** @type {HTMLInputElement} */ ($('second-enabled')).checked = result.data.enabled;
}

/** @param {SubmitEvent} event */
async function submitSecondLocation(event) {
  event.preventDefault();
  const enabled = /** @type {HTMLInputElement} */ ($('second-enabled')).checked;
  const result = await api('/settings/second-location', { method: 'PUT', body: { enabled } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
}

/* ---------- SEO spam keywords ---------- */

async function loadSpamKeywords() {
  const result = await api('/settings/spam-keywords');
  if (result.ok) /** @type {HTMLTextAreaElement} */ ($('spam-keywords')).value = result.data.keywords.join('\n');
}

/** @param {SubmitEvent} event */
async function submitSpamKeywords(event) {
  event.preventDefault();
  const field = /** @type {HTMLTextAreaElement} */ ($('spam-keywords'));
  const error = $('spam-keywords-error');
  const result = await api('/settings/spam-keywords', { method: 'PUT', body: { keywords: field.value } });
  if (result.ok) {
    error.hidden = true;
    field.removeAttribute('aria-invalid');
    field.value = result.data.keywords.join('\n');
    toast(t('toast.saved'));
    return;
  }
  const code = result.data?.fields?.keywords;
  error.textContent = t(code ? `error.${code}` : 'error.generic');
  error.hidden = false;
  field.setAttribute('aria-invalid', 'true');
  field.focus();
}

/* ---------- confirmation dialog ---------- */

/**
 * Asks for confirmation; resolves true when the user chose the destructive action.
 * @param {string} title
 * @param {string} body
 */
function confirmAction(title, body) {
  const dialog = /** @type {HTMLDialogElement} */ ($('confirm-dialog'));
  $('confirm-title').textContent = title;
  $('confirm-body').textContent = body;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        const confirmed = dialog.returnValue === 'confirm';
        dialog.returnValue = '';
        resolve(confirmed);
      },
      { once: true },
    );
  });
}

async function confirmDeleteSite(site) {
  if (!(await confirmAction(t('delete.title', { name: site.name }), t('delete.body')))) return;
  const result = await api(`/sites/${site.id}`, { method: 'DELETE' });
  toast(t(result.ok ? 'toast.deleted' : 'error.generic'));
  await load();
}

/* ---------- channels ---------- */

async function submitChannel(event) {
  event.preventDefault();
  const form = /** @type {HTMLFormElement} */ (event.target);
  const data = new FormData(form);
  const body = {
    type: String(data.get('type')),
    name: String(data.get('name') ?? ''),
    secret_name: String(data.get('secret_name') ?? '').trim().toUpperCase(),
    is_default: data.get('is_default') === 'on',
  };
  const result = await api('/channels', { method: 'POST', body });
  if (result.status === 422) {
    showFieldErrors('channel', result.data.fields ?? {}, { secret_name: 'secret' });
    return;
  }
  showFieldErrors('channel', {});
  if (!result.ok) {
    toast(t('error.generic'));
    return;
  }
  form.reset();
  toast(t('toast.saved'));
  await load();
}

/** @param {{ id: number }} channel @param {boolean} isDefault */
async function setChannelDefault(channel, isDefault) {
  const result = await api(`/channels/${channel.id}`, { method: 'PUT', body: { is_default: isDefault } });
  toast(t(result.ok ? 'toast.saved' : 'error.generic'));
  if (result.ok) await load();
}

async function testChannel(channel) {
  const result = await api(`/channels/${channel.id}/test`, { method: 'POST' });
  if (result.ok && result.data.ok) toast(t('toast.testSent', { name: channel.name }));
  else toast(t('toast.testFailed', { name: channel.name, error: result.data.error ?? result.status }));
}

async function confirmDeleteChannel(channel) {
  if (!(await confirmAction(t('deleteChannel.title', { name: channel.name }), t('deleteChannel.body')))) return;
  const result = await api(`/channels/${channel.id}`, { method: 'DELETE' });
  toast(t(result.ok ? 'toast.deleted' : 'error.generic'));
  await load();
}


/* ---------- customers ---------- */

/**
 * @param {string} hostId
 * @param {string} name
 * @param {number[]} chosen
 */
function renderSiteChecks(hostId, name, chosen) {
  const set = new Set(chosen);
  $(hostId).replaceChildren(
    ...(sites.length === 0
      ? [h('p', { class: 'muted', text: t('customers.noSites') })]
      : sites.map((site) =>
          h('label', { class: 'check' }, [
            h('input', { type: 'checkbox', name, value: String(site.id), checked: set.has(site.id) }),
            h('span', { text: site.name }),
          ]))),
  );
}

function renderCustomers() {
  const list = $('customer-list');
  const message = $('customers-message');
  message.hidden = customers.length > 0;
  message.textContent = t('customers.empty');
  const names = new Map(sites.map((s) => [s.id, s.name]));
  list.replaceChildren(
    ...customers.map((customer) =>
      h('li', { class: 'channel' }, [
        h('div', { class: 'channel-info' }, [
          h('strong', { text: customer.label }),
          h('code', { class: 'mono', text: customer.email_hint }),
          h('span', {
            class: 'muted',
            text: customer.site_ids.length
              ? customer.site_ids.map((id) => names.get(id) ?? `#${id}`).join(', ')
              : t('customers.noAssigned'),
          }),
        ]),
        h('div', { class: 'site-actions' }, [
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('customers.editSites'), onclick: () => openCustomerSites(customer) }),
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.delete'), onclick: () => confirmDeleteCustomer(customer) }),
        ]),
      ])),
  );
  // Keep the add form's ticks across refreshes.
  const form = /** @type {HTMLFormElement} */ ($('customer-form'));
  const ticked = new FormData(form).getAll('site_ids').map(Number);
  renderSiteChecks('customer-sites', 'site_ids', ticked);
}

async function submitCustomer(event) {
  event.preventDefault();
  const form = /** @type {HTMLFormElement} */ (event.target);
  const data = new FormData(form);
  const body = {
    label: String(data.get('label') ?? ''),
    email: String(data.get('email') ?? '').trim(),
    site_ids: data.getAll('site_ids').map(Number),
  };
  const result = await api('/customers', { method: 'POST', body });
  if (result.status === 422) {
    showFieldErrors('customer', result.data.fields ?? {});
    return;
  }
  showFieldErrors('customer', {});
  if (!result.ok) {
    toast(t('error.generic'));
    return;
  }
  form.reset();
  toast(t('toast.saved'));
  await load();
}

/** @param {any} customer */
function openCustomerSites(customer) {
  editingCustomer = customer.id;
  $('customer-sites-title').textContent = t('customers.editTitle', { name: customer.label });
  $('customer-sites-error').hidden = true;
  renderSiteChecks('customer-sites-edit', 'site_ids', customer.site_ids);
  /** @type {HTMLDialogElement} */ ($('customer-sites-dialog')).showModal();
}

async function submitCustomerSites(event) {
  event.preventDefault();
  if (editingCustomer === null) return;
  const data = new FormData(/** @type {HTMLFormElement} */ (event.target));
  const result = await api(`/customers/${editingCustomer}`, { method: 'PUT', body: { site_ids: data.getAll('site_ids').map(Number) } });
  if (!result.ok) {
    $('customer-sites-error').textContent = t('error.generic');
    $('customer-sites-error').hidden = false;
    return;
  }
  /** @type {HTMLDialogElement} */ ($('customer-sites-dialog')).close();
  toast(t('toast.saved'));
  await load();
}

/** @param {any} customer */
async function confirmDeleteCustomer(customer) {
  if (!(await confirmAction(t('customers.deleteTitle', { name: customer.label }), t('customers.deleteBody')))) return;
  const result = await api(`/customers/${customer.id}`, { method: 'DELETE' });
  toast(t(result.ok ? 'toast.deleted' : 'error.generic'));
  await load();
}


/* ---------- integrations ---------- */

const INT_BADGE = { ok: 'badge-UP', warn: 'badge-MAINTENANCE', error: 'badge-DOWN' };

/** @param {any} item */
function integrationSummary(item) {
  const m = item.metrics;
  if (!m) return t('int.notRun');
  if (m.error) return t('int.error', { code: m.error });
  if (item.type === 'domain_expiry') return t('int.expires', { n: m.days_left, date: formatDate(m.expires_at) });
  if (item.type === 'email_dns') {
    const dkim = Object.entries(m.dkim ?? {});
    return [
      `SPF ${m.spf ? '✓' : '✗'}`,
      `DMARC ${m.dmarc_policy ?? '✗'}`,
      dkim.length ? `DKIM ${dkim.map(([sel, ok]) => `${sel} ${ok ? '✓' : '✗'}`).join(', ')}` : null,
    ].filter(Boolean).join(' · ');
  }
  if (item.type === 'gsc') {
    const indexed = (m.pages ?? []).filter((page) => page.verdict === 'PASS').length;
    const sitemapErrors = (m.sitemaps ?? []).reduce((a, s) => a + s.errors, 0);
    return [
      t('int.gscClicks', { n: m.clicks, before: m.clicks_before }),
      t('int.gscImpressions', { n: m.impressions, before: m.impressions_before }),
      (m.pages ?? []).length ? t('int.gscIndexed', { n: indexed, total: m.pages.length }) : null,
      sitemapErrors ? t('int.gscSitemapErrors', { n: sitemapErrors }) : null,
    ].filter(Boolean).join(' · ');
  }
  if (item.type === 'safe_browsing') {
    return (m.flagged ?? []).length
      ? t('int.unsafeSites', { names: m.flagged.map((f) => f.site).join(', ') })
      : t('int.safeChecked', { n: m.checked ?? 0 });
  }
  if (item.type === 'hibp') {
    const names = Object.keys(m.breaches ?? {});
    return names.length ? t('int.hibpBreaches', { n: names.length, addresses: m.addresses, names: names.slice(0, 5).join(', ') }) : t('int.hibpClean');
  }
  if (item.type === 'brevo') {
    return [
      m.credits == null ? null : t('int.credits', { n: Math.floor(m.credits) }),
      ...(m.domains ?? []).map((d) => `${d.domain} ${d.verified && d.authenticated ? '✓' : '✗'}`),
    ].filter(Boolean).join(' · ');
  }
  return '';
}

function renderIntegrations() {
  const list = $('int-list');
  list.replaceChildren();
  const message = $('int-message');
  message.hidden = integrations.length > 0;
  message.textContent = t('int.empty');
  for (const item of integrations) {
    list.append(
      h('li', { class: 'channel' }, [
        h('div', { class: 'channel-info' }, [
          h('strong', { text: t(`int.type.${item.type}`) }),
          (item.config.domain || item.config.property || item.config.secret_name) &&
            h('code', { class: 'mono', text: item.config.domain ?? item.config.property ?? item.config.secret_name }),
          h('span', { class: `badge ${INT_BADGE[item.status] ?? ''}`, text: t(`int.status.${item.status ?? 'pending'}`) }),
          item.site_name && h('span', { class: 'muted', text: item.site_name }),
          h('span', { class: 'hint', text: integrationSummary(item) }),
        ]),
        h('div', { class: 'site-actions' }, [
          h('button', { type: 'button', class: 'button button-ghost button-small', text: t('action.delete'), onclick: () => confirmDeleteIntegration(item) }),
        ]),
      ]),
    );
  }
  const select = /** @type {HTMLSelectElement} */ ($('int-site'));
  const current = select.value;
  select.replaceChildren(h('option', { value: '', text: t('int.noSite') }), ...sites.map((site) => h('option', { value: String(site.id), text: site.name })));
  select.value = sites.some((site) => String(site.id) === current) ? current : '';
  toggleSelectors();
}

function toggleSelectors() {
  const type = /** @type {HTMLSelectElement} */ ($('int-type')).value;
  $('int-selectors-field').hidden = type !== 'email_dns';
  $('int-secret-field').hidden = !['brevo', 'gsc', 'hibp', 'safe_browsing'].includes(type);
  /** @type {HTMLInputElement} */ ($('int-secret')).placeholder = { gsc: 'GSC_SERVICE_ACCOUNT', hibp: 'HIBP_API_KEY', safe_browsing: 'GOOGLE_SAFE_BROWSING_KEY' }[type] ?? 'BREVO_API_KEY';
  $('int-secret-hint').textContent = t({ gsc: 'int.secretHintGsc', hibp: 'int.secretHintHibp', safe_browsing: 'int.secretHintGoogle' }[type] ?? 'int.secretHint');
  $('int-api-field').hidden = type !== 'safe_browsing';
  $('int-credits-field').hidden = type !== 'brevo';
  for (const id of ['int-property-field', 'int-pages-field', 'int-drop-field']) $(id).hidden = type !== 'gsc';
  $('int-domain-field').hidden = type === 'gsc' || type === 'safe_browsing';
  $('int-domain-hint').hidden = type !== 'brevo';
  /** @type {HTMLInputElement} */ ($('int-domain')).required = type === 'email_dns' || type === 'domain_expiry' || type === 'hibp';
}

/** @param {SubmitEvent} event */
async function submitIntegration(event) {
  event.preventDefault();
  const form = /** @type {HTMLFormElement} */ (event.target);
  const data = new FormData(form);
  const type = String(data.get('type'));
  const siteId = String(data.get('site_id') ?? '');
  /** @type {Record<string, unknown>} */
  const config = { domain: String(data.get('domain') ?? '').trim() };
  if (type === 'email_dns' && String(data.get('dkim_selectors') ?? '').trim()) config.dkim_selectors = String(data.get('dkim_selectors'));
  if (['brevo', 'gsc', 'hibp', 'safe_browsing'].includes(type)) config.secret_name = String(data.get('secret_name') ?? '').trim().toUpperCase();
  if (type === 'brevo') config.min_credits = String(data.get('min_credits') ?? '');
  if (type === 'safe_browsing') {
    delete config.domain;
    config.api = String(data.get('api') ?? 'safebrowsing');
  }
  if (type === 'gsc') {
    delete config.domain;
    config.property = String(data.get('property') ?? '').trim();
    config.pages = String(data.get('pages') ?? '');
    config.drop_percent = String(data.get('drop_percent') ?? '');
  }
  const result = await api('/integrations', { method: 'POST', body: { type, site_id: siteId ? Number(siteId) : null, config } });
  if (result.status === 422) {
    showFieldErrors('int', result.data.fields ?? {});
    return;
  }
  showFieldErrors('int', {});
  if (!result.ok) {
    toast(t('error.generic'));
    return;
  }
  form.reset();
  toggleSelectors();
  toast(t('toast.saved'));
  await load();
}

/** @param {any} item */
async function confirmDeleteIntegration(item) {
  if (!(await confirmAction(t('deleteInt.title', { name: t(`int.type.${item.type}`) }), t('deleteInt.body')))) return;
  const result = await api(`/integrations/${item.id}`, { method: 'DELETE' });
  toast(t(result.ok ? 'toast.deleted' : 'error.generic'));
  await load();
}

/* ---------- site detail page (#/site/<id>) ---------- */

/** @type {any} */
let detail = null;
let lastWidth = 0;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The period each chart shows with the data the page loads anyway. */
const SHORT_PERIOD = { response: '1', uptime: '30' };
/** Longer periods picked above the charts of the open site; null means the short one. */
/** @type {{ response: any, uptime: any }} */
const series = { response: null, uptime: null };
const seriesRequest = { response: 0, uptime: 0 };

function detailId() {
  const m = location.hash.match(/^#\/site\/(\d+)$/);
  return m ? Number(m[1]) : null;
}

async function route() {
  const id = detailId();
  const history = historyRoute();
  $('overview').hidden = id !== null || history !== null;
  $('detail-view').hidden = id === null;
  $('history-view').hidden = history === null;
  historyData = null;
  if (history !== null) {
    detail = null;
    await openHistory(history);
    return;
  }
  if (id === null) {
    detail = null;
    document.title = t('app.title');
    return;
  }
  detail = null;
  for (const type of /** @type {const} */ (['response', 'uptime'])) {
    series[type] = null;
    seriesRequest[type]++;
    /** @type {HTMLSelectElement} */ ($(`${type}-days`)).value = SHORT_PERIOD[type];
  }
  $('detail-heading').textContent = '';
  $('detail-message').hidden = false;
  $('detail-message').textContent = t('sites.loading');
  await loadDetail();
  $('detail-heading').focus?.();
}

async function loadDetail() {
  const id = detailId();
  if (id === null) return;
  const { ok, status, data } = await api(`/sites/${id}/detail?tz=${new Date().getTimezoneOffset()}`);
  if (detailId() !== id) return;
  if (!ok) {
    detail = null;
    $('detail-message').hidden = false;
    $('detail-message').textContent = t(status === 404 ? 'detail.notFound' : 'sites.loadError');
    return;
  }
  $('detail-message').hidden = true;
  detail = data;
  renderDetail();
  const libraries = await api(`/sites/${id}/libraries`);
  if (detailId() !== id || !detail) return;
  detail.libraries = libraries.ok ? libraries.data : null;
  renderLibraries();
  const grades = await api(`/sites/${id}/grades`);
  if (detailId() !== id || !detail) return;
  detail.grades = grades.ok ? grades.data : null;
  renderGrades();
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

/** @param {string} day  YYYY-MM-DD */
function formatDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(y, m - 1, d));
}

/** @param {number} ms */
const formatHour = (ms) => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit' }).format(new Date(ms));

/** Settings to copy for the items of the security grade; the same in every language. */
const SCORE_EXAMPLES = {
  hsts: 'Strict-Transport-Security: max-age=31536000',
  csp: "Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
  x_frame_options: 'X-Frame-Options: SAMEORIGIN',
  x_content_type_options: 'X-Content-Type-Options: nosniff',
  referrer_policy: 'Referrer-Policy: strict-origin-when-cross-origin',
  permissions_policy: 'Permissions-Policy: camera=(), microphone=(), geolocation=()',
  cookies: 'Set-Cookie: session=…; Secure; HttpOnly; SameSite=Lax',
  version_leak: 'server_tokens off;',
  spf: 'v=spf1 -all',
  dmarc: 'v=DMARC1; p=reject',
};

/** @param {{ code: string, detail?: string }} issue */
function scoreIssueText(issue) {
  const detail = issue.detail ?? '';
  return t(`score.issue.${issue.code}`, { detail: issue.code === 'seo_spam' ? t(`spam.reason.${detail}`) : issue.code === 'dnsbl' ? detail.replace(' ', ' · ') : detail });
}

/**
 * The result of every item behind the grade: what to fix first, then what
 * could not be measured, then the rest.
 * @param {any} score
 */
function renderScoreChecks(score) {
  const weight = (w) => h('span', { class: `badge weight-${w}`, text: t(`score.weight.${w}`) });
  const checks = score?.checks;
  $('score-coverage').hidden = !checks;
  if (!checks) {
    // Grades given before the items were stored list only the problems.
    $('score-checks').replaceChildren(h('ul', { class: 'score-issues' }, (score?.issues ?? []).map((i) => h('li', {}, [weight(i.weight), ' ', scoreIssueText(i)]))));
    return;
  }
  const by = (result) => checks.filter((c) => c.result === result);
  const applicable = checks.length - by('na').length;
  $('score-coverage').textContent = t('score.coverage', { applicable, measured: applicable - by('unknown').length });

  const order = ['critical', 'high', 'medium', 'low'];
  const failed = by('fail').sort((a, b) => order.indexOf(a.weight) - order.indexOf(b.weight));
  const failedList = h('ul', { class: 'score-issues' }, failed.map((c) =>
    h('li', { class: 'score-item' }, [
      h('div', { class: 'score-item-head' }, [
        weight(c.weight),
        h('strong', { text: t(`score.check.${c.id}`) }),
        h('span', { class: 'num score-lost', text: c.weight === 'critical' ? t('score.capsAtF') : t('score.lost', { n: c.lost }) }),
      ]),
      ...(c.details?.length ? c.details : [undefined]).map((detail) => h('p', { class: 'score-what', text: scoreIssueText({ code: c.code, detail }) })),
      strings[`score.fix.${c.id}`]
        ? h('details', {}, [
            h('summary', { text: t('score.fixHow') }),
            h('p', { text: t(`score.fix.${c.id}`) }),
            SCORE_EXAMPLES[c.id] ? h('p', {}, [`${t('score.example')}: `, h('code', { text: SCORE_EXAMPLES[c.id] })]) : null,
          ])
        : null,
    ])));
  const group = (result, open) => {
    const items = by(result);
    if (!items.length) return null;
    return h('details', { class: 'score-group', open }, [
      h('summary', { text: t(`score.group.${result}`, { n: items.length }) }),
      h('ul', { class: 'score-issues' }, items.map((c) =>
        h('li', {}, [h('strong', { text: t(`score.check.${c.id}`) }), c.reason ? h('span', { class: 'muted', text: ` · ${t(`score.reason.${c.reason}`)}` }) : null]))),
    ]);
  };
  $('score-checks').replaceChildren(...[
    failed.length ? h('h4', { text: t('score.group.fail', { n: failed.length }) }) : h('p', { text: t('score.allPassed') }),
    failed.length ? failedList : null,
    group('unknown', true),
    group('pass', false),
    group('na', false),
  ].filter((el) => el !== null));
}

const CERTAINTY_BADGE = { certain: 'badge-UP', likely: 'badge-UNKNOWN', uncertain: 'badge-PAUSED' };

/** Libraries of the open site, the vulnerable ones first. Every text comes from the scanned page or OSV, so it is set as text. */
function renderLibraries() {
  const data = detail.libraries;
  const list = data?.libraries ?? [];
  const message = $('libraries-message');
  const compared = list.length > 0 && list.every((l) => !l.vulnerabilities.length) && list.some((l) => l.checked_at && l.certainty !== 'uncertain');
  message.hidden = data === undefined || (list.length > 0 && !compared);
  message.textContent = data === null ? t('error.generic') : !data?.scanned_at ? t('libraries.notScanned') : list.length ? t('libraries.none') : t('libraries.empty');

  const vulnerability = (v) =>
    h('li', {}, [
      h('span', { class: `badge weight-${v.severity ?? 'low'}`, text: v.severity ? t(`score.weight.${v.severity}`) : t('libraries.severityUnknown') }),
      ' ',
      h('a', { href: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`, target: '_blank', rel: 'noopener noreferrer', class: 'num', text: v.cve ?? v.id }),
      ` ${v.summary} `,
      h('span', { class: 'muted', text: v.fixed ? t('libraries.fixed', { version: v.fixed }) : t('libraries.noFix') }),
    ]);
  $('libraries-list').replaceChildren(...list.map((l) =>
    h('li', { class: 'score-item' }, [
      h('div', { class: 'score-item-head' }, [
        h('strong', { class: 'num', text: `${l.package} ${l.version || `(${t('libraries.unknownVersion')})`}` }),
        h('span', { class: `badge ${CERTAINTY_BADGE[l.certainty]}`, text: t(`libraries.certainty.${l.certainty}`) }),
      ]),
      h('p', { class: 'hint score-what', text: t(`libraries.why.${l.certainty}`) }),
      ...l.files.slice(0, 3).map((f) => h('p', { class: 'hint score-what num', text: f })),
      l.vulnerabilities.length
        ? h('ul', { class: 'score-issues' }, l.vulnerabilities.map(vulnerability))
        : h('p', { class: 'score-what', text: t(!l.exact ? 'libraries.notComparable' : l.checked_at ? 'libraries.ok' : 'libraries.pending') }),
      l.fixed && l.vulnerabilities.length > 1 ? h('p', { class: 'score-what' }, [h('strong', { text: t('libraries.updateTo', { version: l.fixed }) })]) : null,
    ])));
}

/** @param {string} id @param {string[]} head @param {string[][]} rows  the first cell names the row */
function table(id, head, rows) {
  $(id).replaceChildren(
    h('thead', {}, [h('tr', {}, head.map((c) => h('th', { scope: 'col', text: c })))]),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h(i === 0 ? 'th' : 'td', i === 0 ? { scope: 'row', text: c } : { class: 'num', text: c }))))),
  );
}

/** The grade of the open site over time; shown once there are two days to compare. */
function renderGrades() {
  const data = detail.grades;
  const grades = data?.grades ?? [];
  $('grades-figure').hidden = grades.length < 2;
  if (grades.length < 2) return;
  const first = grades[0];
  const last = grades.at(-1);
  const newRules = grades.some((g, i) => i > 0 && g.rules_version !== grades[i - 1].rules_version);
  $('grades-summary').textContent = [
    t('grades.summary', { from: first.grade, fromDay: formatDay(first.day), to: last.grade, toDay: formatDay(last.day) }),
    newRules ? t('grades.rulesNote') : null,
  ].filter(Boolean).join(' ');
  table('grades-table', [t('detail.day'), t('score.heading'), t('grades.points')], [...grades].reverse().map((g) => [formatDay(g.day), g.grade, String(g.points)]));
  gradeChart($('grades-chart'), grades, {
    from: data.from,
    days: data.days,
    label: $('grades-summary').textContent,
    formatDay,
    rulesLabel: t('grades.newRules'),
    describe: (g) => [t('grades.value', { grade: g.grade, points: g.points }), formatDay(g.day)],
  });
}

function renderDetail() {
  const { site } = detail;
  document.title = `${site.name} · ${t('app.title')}`;
  $('detail-heading').textContent = site.name;
  $('detail-heading').setAttribute('tabindex', '-1');
  const badge = $('detail-status');
  badge.className = `badge badge-${site.status}`;
  badge.textContent = t(`status.${site.status}`);
  /** @type {HTMLAnchorElement} */ ($('export-uptime')).href = `/api/sites/${site.id}/export?type=uptime&days=30`;
  /** @type {HTMLAnchorElement} */ ($('export-incidents')).href = `/api/sites/${site.id}/export?type=incidents&days=30`;
  const url = /** @type {HTMLAnchorElement} */ ($('detail-url'));
  url.href = site.url;
  url.textContent = site.url;

  const score = site.score;
  $('score-summary').textContent = score ? t('score.summary', { grade: score.grade, points: score.points, day: formatDay(score.day) }) : t('score.none');
  renderScoreChecks(score);
  renderLibraries();
  renderGrades();
  /** @type {HTMLAnchorElement} */ ($('detail-history')).href = `#/incidents?site=${site.id}`;

  const { avg } = responseStats(detail.response);
  const stat = (label, value) => h('div', { class: 'stat' }, [h('dt', { text: label }), h('dd', { class: 'num', text: value })]);
  $('detail-stats').replaceChildren(
    stat(t('detail.uptime24h'), pct(detail.uptime_24h)),
    stat(t('detail.uptime30d'), pct(detail.uptime_30d)),
    stat(t('detail.avg24h'), avg == null ? '—' : `${avg} ms`),
    stat(t('detail.p95'), detail.p95_ms == null ? '—' : `${detail.p95_ms} ms`),
  );
  renderResponse();
  renderUptime();

  const list = $('incident-list');
  list.replaceChildren(
    ...detail.incidents.map((incident) =>
      h('li', { class: incident.closed_at ? 'incident' : 'incident incident-open' }, [
        h('div', { class: 'incident-head' }, [
          h('span', { class: `badge ${incident.closed_at ? 'badge-UP' : 'badge-DOWN'}`, text: t(incident.closed_at ? 'detail.resolved' : 'detail.ongoing') }),
          h('strong', { text: t(`incident.${incident.kind}`) }),
          incident.cause && h('span', { class: 'num muted', text: incident.cause }),
        ]),
        h('p', { class: 'muted', text: t('detail.incidentTime', { from: formatTime(incident.opened_at), duration: formatDuration(incident.duration_ms) }) }),
        incident.has_screenshot && h('a', { href: `/api/incidents/${incident.id}/screenshot`, target: '_blank', rel: 'noopener', text: t('detail.screenshot') }),
      ]),
    ),
  );
  $('incidents-empty').hidden = detail.incidents.length > 0;
  lastWidth = 0;
  drawCharts();
}

/** @param {{ avg_ms: number | null, checks: number, failed: number }[]} points */
function responseStats(points) {
  const answered = points.filter((p) => p.avg_ms != null);
  const weighted = answered.reduce((a, p) => a + p.avg_ms * (p.checks - p.failed), 0);
  const count = answered.reduce((a, p) => a + (p.checks - p.failed), 0);
  return {
    avg: count ? Math.round(weighted / count) : null,
    slowest: answered.reduce((a, p) => (!a || p.avg_ms > a.avg_ms ? p : a), null),
    failedBuckets: points.filter((p) => p.failed > 0).length,
  };
}

/** What the response chart shows: the page's own 24 hours, or the period picked above it. */
function responseView() {
  return series.response ?? { days: 1, since: detail.since, end: detail.since + DAY_MS, bucket_ms: detail.bucket_ms, p95_ms: detail.p95_ms, points: detail.response };
}

/** What the uptime chart shows: the page's own 30 days, or the period picked above it. */
function uptimeView() {
  return series.uptime ?? {
    days: 30,
    bar_days: 1,
    uptime: detail.uptime_30d,
    bad_days: detail.uptime.filter((d) => d.uptime != null && d.uptime < 100).length,
    first_day: null,
    bars: detail.uptime,
  };
}

/** Time of a point: the hour within a day, otherwise with its date. */
const pointTime = (view, ms) => (view.days === 1 ? formatHour(ms) : new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms)));

/** A day, or the first and last day of a bar that covers more. */
const barDay = (bar) => (bar.last_day && bar.last_day !== bar.day ? `${formatDay(bar.day)} – ${formatDay(bar.last_day)}` : formatDay(bar.day));

// The text descriptions double as the charts' accessible summaries.
function renderResponse() {
  const view = responseView();
  const { avg, slowest, failedBuckets } = responseStats(view.points);
  $('response-summary').textContent = slowest
    ? t('detail.responseSummary', { avg, p95: view.p95_ms, max: slowest.avg_ms, at: pointTime(view, slowest.ts) }) + (failedBuckets ? ` ${t('detail.failedSummary', { n: failedBuckets })}` : '')
    : t('detail.noData');
  const first = view.points[0];
  const note = $('response-note');
  note.hidden = view.days === 1 || !first || first.ts <= view.since + DAY_MS;
  if (!note.hidden) {
    note.textContent = t('charts.startsAt', { day: new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(first.ts)) })
      + (view.days > view.retention_days ? ` ${t('charts.retention', { n: view.retention_days })}` : '');
  }
  table('response-table', [t('detail.time'), t('detail.avgMs'), t('detail.checks'), t('detail.failed')],
    view.points.map((p) => [pointTime(view, p.ts), p.avg_ms == null ? '—' : String(p.avg_ms), String(p.checks), String(p.failed)]));
  drawResponse();
}

function renderUptime() {
  const view = uptimeView();
  $('uptime-summary').textContent = view.uptime == null ? t('detail.noData') : t('charts.uptimeSummary', { uptime: pct(view.uptime), n: view.bad_days });
  const note = $('uptime-note');
  const notes = [];
  if (view.first_day && view.first_day > view.bars[0].last_day) notes.push(t('charts.startsAt', { day: formatDay(view.first_day) }));
  if (view.bar_days > 1) notes.push(t('charts.weekly'));
  note.hidden = notes.length === 0;
  note.textContent = notes.join(' ');
  $('uptime-first').textContent = formatDay(view.bars[0].day);
  $('uptime-legend').replaceChildren(
    ...['ok', 'partial', 'bad', 'none'].map((level) => h('li', {}, [h('span', { class: `swatch bar-${level}`, 'aria-hidden': 'true' }), t(`detail.legend.${level}`)])),
  );
  table('uptime-table', [t('detail.day'), t('detail.uptime'), t('detail.checks'), t('detail.failed')],
    [...view.bars].reverse().map((d) => [barDay(d), pct(d.uptime), String(d.checks), String(d.failed)]));
  drawUptime();
}

/**
 * Loads the period picked above a chart. The minute refresh leaves longer
 * periods alone: reading 90 days of checks every minute would use up the
 * database's daily read allowance.
 * @param {'response' | 'uptime'} type
 */
async function pickPeriod(type) {
  const select = /** @type {HTMLSelectElement} */ ($(`${type}-days`));
  const days = select.value;
  const id = detailId();
  const request = ++seriesRequest[type];
  const render = type === 'response' ? renderResponse : renderUptime;
  if (days === SHORT_PERIOD[type]) {
    series[type] = null;
    if (detail) render();
    return;
  }
  const { ok, data } = await api(`/sites/${id}/series?type=${type}&days=${days}`);
  if (detailId() !== id || !detail || request !== seriesRequest[type]) return;
  if (!ok) {
    // The chart still shows the earlier period, so the choice goes back to it.
    select.value = String(series[type]?.days ?? SHORT_PERIOD[type]);
    $(`${type}-note`).hidden = false;
    $(`${type}-note`).textContent = t('charts.loadError');
    return;
  }
  series[type] = data;
  render();
}

function drawCharts() {
  const width = $('response-chart').clientWidth;
  if (!detail || width === lastWidth) return;
  lastWidth = width;
  if (detail.grades) renderGrades();
  drawResponse();
  drawUptime();
}

function drawResponse() {
  const view = responseView();
  responseChart($('response-chart'), view.points, {
    since: view.since,
    end: view.end,
    bucketMs: view.bucket_ms,
    label: $('response-summary').textContent,
    formatTime,
    formatHour,
    formatDate: (ms) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(ms)),
    describe: (p) => [
      p.avg_ms == null ? t('detail.noAnswer') : `${p.avg_ms} ms`,
      `${pointTime(view, p.ts)}${p.failed ? ` · ${t('detail.failedChecks', { n: p.failed })}` : ''}`,
    ],
  });
}

function drawUptime() {
  uptimeBars($('uptime-chart'), uptimeView().bars, {
    label: $('uptime-summary').textContent,
    describe: (d) => [
      d.uptime == null ? t('detail.noChecks') : pct(d.uptime),
      `${barDay(d)}${d.failed ? ` · ${t('detail.failedChecks', { n: d.failed })}` : ''}`,
    ],
  });
}

/* ---------- incident history ---------- */

const SEVERITIES = ['critical', 'high', 'medium', 'low'];
/** @type {any} */
let historyData = null;
let historyRequest = 0;

/** The site id in "#/incidents?site=1" ('' without one), or null on another page. */
function historyRoute() {
  const m = location.hash.match(/^#\/incidents(?:\?site=(\d{1,10}))?$/);
  return m ? (m[1] ?? '') : null;
}

/** @param {string} site */
async function openHistory(site) {
  document.title = `${t('history.heading')} · ${t('app.title')}`;
  renderHistorySites(site);
  await loadHistory();
  $('history-heading').focus();
}

/** @param {string} chosen */
function renderHistorySites(chosen) {
  const select = /** @type {HTMLSelectElement} */ ($('history-site'));
  select.replaceChildren(h('option', { value: '', text: t('history.allSites') }), ...sites.map((s) => h('option', { value: String(s.id), text: s.name })));
  select.value = chosen;
  if (select.selectedIndex < 0) select.value = '';
}

async function loadHistory() {
  const filter = new FormData(/** @type {HTMLFormElement} */ ($('history-filter')));
  const query = new URLSearchParams({ tz: String(new Date().getTimezoneOffset()) });
  for (const [key, value] of filter) if (value) query.set(key, String(value));
  const request = ++historyRequest;
  $('history-body').setAttribute('aria-busy', 'true');
  const result = await api(`/incidents?${query}`);
  if (request !== historyRequest || historyRoute() === null) return;
  $('history-body').removeAttribute('aria-busy');
  $('history-message').hidden = result.ok;
  $('history-message').textContent = result.ok ? '' : t('sites.loadError');
  $('history-body').hidden = !result.ok;
  if (!result.ok) return;
  historyData = result.data;
  renderHistory();
}

/** What an incident is about; most subjects are names, a few are codes. @param {any} i */
function incidentSubject(i) {
  if (i.type === 'availability') return i.cause;
  if (i.kind === 'seo_spam') return t(`spam.reason.${i.subject}`);
  if (i.kind === 'search_blocked') return t(`search.reason.${i.subject}`);
  if (i.kind === 'page_resource') {
    const [kind, ...name] = i.subject.split(' ');
    return `${t(`resources.kind.${kind}`)}: ${name.join(' ')}`;
  }
  if (i.kind === 'integration') {
    const [type, ...rest] = i.subject.split(':');
    return `${t(`int.type.${type}`)}: ${rest.join(' ')}`;
  }
  return i.subject || null;
}

function renderHistory() {
  const { summary, chart, bar_days: barDays, items } = historyData;
  renderHistorySites(/** @type {HTMLSelectElement} */ ($('history-site')).value);
  const stat = (label, value) => h('div', { class: 'stat' }, [h('dt', { text: label }), h('dd', { text: value })]);
  $('history-stats').replaceChildren(
    stat(t('history.openNow'), String(summary.open)),
    stat(t('history.opened'), String(summary.opened)),
    stat(t('history.closed'), String(summary.closed)),
    stat(t('history.average'), summary.avg_ms == null ? '—' : formatDuration(summary.avg_ms)),
  );
  const total = (b) => SEVERITIES.reduce((a, s) => a + b[s], 0);
  const day = (ms) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(new Date(ms));
  const range = (b) => (barDays === 1 ? day(b.start) : `${day(b.start)} – ${day(b.start + barDays * 86_400_000 - 1)}`);
  $('history-chart-heading').textContent = t(barDays === 1 ? 'history.perDay' : 'history.perWeek');
  const busiest = chart.reduce((a, b) => (total(b) > total(a) ? b : a), chart[0]);
  $('history-summary').textContent = total(busiest) ? t('history.busiest', { when: range(busiest), n: total(busiest) }) : t('history.nothingBegan');
  $('history-legend').replaceChildren(
    ...SEVERITIES.map((s) => h('li', {}, [h('span', { class: `swatch sev-${s}`, 'aria-hidden': 'true' }), t(`score.weight.${s}`)])),
  );
  table('history-table', [t(barDays === 1 ? 'detail.day' : 'history.week'), ...SEVERITIES.map((s) => t(`score.weight.${s}`))],
    [...chart].reverse().filter((b) => total(b) > 0).map((b) => [range(b), ...SEVERITIES.map((s) => String(b[s]))]));

  $('history-list').replaceChildren(...items.map((i) => {
    const subject = incidentSubject(i);
    return h('li', { class: i.closed_at ? 'incident' : 'incident incident-open' }, [
      h('div', { class: 'incident-head' }, [
        h('span', { class: `badge ${i.closed_at ? 'badge-UP' : 'badge-DOWN'}`, text: t(i.closed_at ? 'history.ended' : 'detail.ongoing') }),
        h('span', { class: `badge weight-${i.severity}`, text: t(`score.weight.${i.severity}`) }),
        h('strong', { text: t(`incident.${i.kind}`) }),
        h('a', { href: `#/site/${i.site_id}`, text: i.site_name }),
      ]),
      subject && h('p', { class: 'num incident-subject', text: subject }),
      h('p', { class: 'muted', text: i.closed_at
        ? t('history.time', { from: formatTime(i.opened_at), to: formatTime(i.closed_at), duration: formatDuration(i.duration_ms) })
        : t('history.timeOpen', { from: formatTime(i.opened_at), duration: formatDuration(i.duration_ms) }) }),
      i.has_screenshot && h('a', { href: `/api/incidents/${i.id}/screenshot`, target: '_blank', rel: 'noopener', text: t('detail.screenshot') }),
    ]);
  }));
  $('history-empty').hidden = items.length > 0;
  $('history-more').hidden = !historyData.more;
  $('history-more').textContent = t('history.more', { n: items.length });
  severityBars($('history-chart'), chart, {
    label: `${$('history-chart-heading').textContent}. ${$('history-summary').textContent}`,
    formatDay: day,
    describe: (b) => [t('history.count', { n: total(b) }), [range(b), ...SEVERITIES.filter((s) => b[s]).map((s) => `${t(`score.weight.${s}`)} ${b[s]}`)].join(' · ')],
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
$('add-site').addEventListener('click', () => openSiteDialog(null));
$('site-form').addEventListener('submit', submitSite);
$('site-dialog').querySelector('[data-close]').addEventListener('click', () => /** @type {HTMLDialogElement} */ ($('site-dialog')).close());
$('channel-form').addEventListener('submit', submitChannel);
$('channel-type').addEventListener('change', updateChannelPlaceholder);

/** Suggests a secret name for the chosen channel type. */
function updateChannelPlaceholder() {
  const type = /** @type {HTMLSelectElement} */ ($('channel-type')).value;
  /** @type {HTMLInputElement} */ ($('channel-secret')).placeholder = `ALERT_${type.toUpperCase()}_OPS`;
}
$('customer-form').addEventListener('submit', submitCustomer);
$('customer-sites-form').addEventListener('submit', submitCustomerSites);
$('customer-sites-dialog').querySelector('[data-close]').addEventListener('click', () => /** @type {HTMLDialogElement} */ ($('customer-sites-dialog')).close());
$('hb-form').addEventListener('submit', submitHeartbeat);
$('port-form').addEventListener('submit', submitPort);
$('mw-form').addEventListener('submit', submitWindow);
$('int-form').addEventListener('submit', submitIntegration);
$('spam-form').addEventListener('submit', submitSpamKeywords);
$('alert-settings-form').addEventListener('submit', submitAlertSettings);
$('second-form').addEventListener('submit', submitSecondLocation);
$('int-type').addEventListener('change', toggleSelectors);

window.addEventListener('hashchange', route);
new ResizeObserver(() => {
  if (detail) drawCharts();
}).observe($('detail-view'));
let historyWidth = 0;
new ResizeObserver(() => {
  const width = $('history-chart').clientWidth;
  if (!historyData || width === historyWidth) return;
  historyWidth = width;
  renderHistory();
}).observe($('history-view'));
$('response-days').addEventListener('change', () => pickPeriod('response'));
$('uptime-days').addEventListener('change', () => pickPeriod('uptime'));
$('history-filter').addEventListener('change', loadHistory);
$('history-filter').addEventListener('submit', (event) => event.preventDefault());
$('site-public').addEventListener('change', (event) => {
  $('site-public-options').hidden = !(/** @type {HTMLInputElement} */ (event.target).checked);
});

await setLanguage(pickLanguage());
await load();
await loadSpamKeywords();
await loadSecondLocation();
await loadAlertSettings();
await route();
setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (detailId()) loadDetail();
  else if (historyRoute() !== null) loadHistory();
  else load();
}, REFRESH_MS);
