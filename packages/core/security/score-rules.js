/**
 * The items of the security grade. Every item gets one of four results:
 *   pass     measured and fine
 *   fail     measured and not fine; the only result that costs points
 *   unknown  could not be measured (yet)
 *   na       does not apply to this site
 */
import { lookupNames, WARN_DAYS } from '../checks/tls.js';
import { registeredDomain } from './ct.js';

/** Raise this when a change here can move the grade of a site that did not change. */
export const RULES_VERSION = 3;
/** Header values are stored up to this length. */
export const MAX_HEADER_VALUE = 4000;
/** HSTS below 180 days protects too short a time. */
export const MIN_HSTS_SECONDS = 180 * 86_400;
export const PENALTY = { critical: 0, high: 15, medium: 5, low: 3 };

const WEIGHTS = ['critical', 'high', 'medium', 'low'];
const DAY = 24 * 60 * 60 * 1000;
/** A daily check without a conclusive run for this long counts as not measured. */
const STALE_MS = 7 * DAY;

/** @typedef {'critical' | 'high' | 'medium' | 'low'} Weight */
/** @typedef {{ result: 'pass' } | { result: 'unknown' | 'na', reason: string } | { result: 'fail', weight: Weight, code: string, details: string[], weights?: Weight[] }} Outcome */
/** @typedef {{ id: string, result: 'pass' | 'fail' | 'unknown' | 'na', weight: Weight, lost: number, code?: string, details?: string[], weights?: Weight[], reason?: string }} ScoreCheck */

/** @type {Outcome} */
const PASS = { result: 'pass' };
/** @param {string} reason @returns {Outcome} */
const unknown = (reason) => ({ result: 'unknown', reason });
/** @param {string} reason @returns {Outcome} */
const na = (reason) => ({ result: 'na', reason });
/** @param {Weight} weight @param {string} code @param {(string | number)[]} details @returns {Outcome} */
const fail = (weight, code, ...details) => ({ result: 'fail', weight, code, details: details.map(String) });

/** @param {string} value */
export function evaluateHsts(value) {
  const seconds = Number(value.match(/(?:^|;)\s*max-age\s*=\s*"?(\d+)/i)?.[1] ?? 0);
  if (seconds >= MIN_HSTS_SECONDS) return PASS;
  // max-age=0, or none at all, switches HSTS off.
  return fail(seconds === 0 ? 'high' : 'medium', 'hsts_weak', Math.floor(seconds / 86_400));
}

/** @param {string} policy @returns {Map<string, string[]>} */
function directives(policy) {
  const map = new Map();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().toLowerCase().split(/\s+/);
    if (name && !map.has(name)) map.set(name, sources);
  }
  return map;
}

/**
 * Whether the policy limits which scripts run. Several policies in one header
 * all apply, so one good policy is enough.
 * @param {string} value
 */
export function evaluateCsp(value) {
  /** @type {Outcome | null} */
  let weakest = null;
  for (const policy of value.split(',')) {
    const map = directives(policy);
    const sources = map.get('script-src') ?? map.get('default-src');
    if (!sources) continue;
    const strict = sources.some((s) => /^'(nonce-|sha(256|384|512)-)/.test(s));
    // A nonce or hash makes browsers ignore 'unsafe-inline', and with 'strict-dynamic' the host list too.
    const open = sources.find((s) => (s === "'unsafe-inline'" && !strict) || (/^(\*|https?:|data:)$/.test(s) && !(strict && sources.includes("'strict-dynamic'"))));
    if (!open) return PASS;
    weakest ??= fail('medium', 'csp_weak', open);
  }
  if (weakest) return weakest;
  return value.length >= MAX_HEADER_VALUE ? unknown('unavailable') : fail('medium', 'csp_no_script_src');
}

/** @param {string} value */
function evaluateReferrer(value) {
  const known = value.toLowerCase().split(',').map((v) => v.trim()).filter((v) =>
    ['no-referrer', 'no-referrer-when-downgrade', 'same-origin', 'origin', 'strict-origin', 'origin-when-cross-origin', 'strict-origin-when-cross-origin', 'unsafe-url'].includes(v));
  const policy = known.at(-1);
  if (!policy) return fail('medium', 'referrer_weak', value.slice(0, 60));
  return policy === 'unsafe-url' || policy === 'no-referrer-when-downgrade' ? fail('low', 'referrer_weak', policy) : PASS;
}

/**
 * @param {import('./score.js').ScoreInput} input
 * @param {string} name
 * @param {Weight} weight
 * @param {(value: string) => Outcome} evaluate
 * @returns {Outcome}
 */
function header(input, name, weight, evaluate) {
  if (!input.headers?.includes(name)) return fail(weight, 'header_missing', name);
  const value = input.header_values?.[name];
  // Known to be sent, but its value has not been read yet.
  return typeof value === 'string' ? evaluate(value) : unknown('not_checked');
}

/** @param {import('./score.js').ScoreInput} input @returns {Outcome} */
function frameOptions(input) {
  const csp = input.header_values?.['Content-Security-Policy'] ?? '';
  // frame-ancestors replaces X-Frame-Options in every current browser.
  if (csp.split(',').some((p) => directives(p).get('frame-ancestors')?.every((s) => !/^(\*|https?:)$/.test(s)))) return PASS;
  return header(input, 'X-Frame-Options', 'medium', (value) =>
    value.split(',').every((v) => /^(deny|sameorigin)$/i.test(v.trim())) ? PASS : fail('medium', 'xfo_weak', value.slice(0, 60)));
}

/** @param {import('./score.js').ScoreInput} input @returns {Outcome} */
function certificate(input) {
  if (!input.url.startsWith('https:')) return na('http_only');
  if (input.status_code == null) return unknown(input.checked ? 'unreachable' : 'not_checked');
  // 525 and 526 are the answers of Cloudflare's network when TLS to the site fails.
  return input.status_code === 526 || input.status_code === 525 ? fail('high', 'cert_invalid') : PASS;
}

/** @param {import('./score.js').ScoreInput} input @returns {Outcome} */
function certificateExpiry(input) {
  if (!input.url.startsWith('https:')) return na('http_only');
  if (!lookupNames(input.url)) return na('managed_cert');
  if (!input.ssl_checked) return unknown('not_checked');
  // A date that has passed belongs to an older certificate: an expired one in use fails the connection above.
  if (input.ssl_not_after == null || input.ssl_not_after < input.now) return unknown('unavailable');
  const days = Math.floor((input.ssl_not_after - input.now) / DAY);
  return days <= WARN_DAYS ? fail('medium', 'cert_expiring', days) : PASS;
}

/** @param {import('./score.js').ScoreInput} input @param {'spf' | 'dmarc'} part @returns {Outcome} */
function email(input, part) {
  const own = input.email_auth;
  const domain = registeredDomain(input.url);
  const fresh = own && own.domain === domain && input.now - own.checked_at < STALE_MS ? own[part] : null;
  // An email DNS integration covers sites on shared hosts, whose own domain is not theirs.
  const value = fresh ?? input.email_integration?.[part] ?? null;
  if (value === null) return domain ? unknown(own ? 'unavailable' : 'not_checked') : na('shared_host');
  const good = part === 'spf' ? value === 'ok' : value === 'reject' || value === 'quarantine';
  return good ? PASS : fail('medium', `${part}_${value}`);
}

/**
 * An item backed by `findings`: an open finding always counts, "pass" needs a conclusive run.
 * @param {import('./score.js').ScoreInput} input
 * @param {string} kind
 * @param {string} measured  key in site_state.measured
 * @param {{ code?: string, never?: string }} [options]  never: reason when the check has not run
 * @returns {Outcome}
 */
function findings(input, kind, measured, options = {}) {
  if (input.switched_off?.includes(measured)) return na('switched_off');
  const open = input.findings.filter((f) => f.kind === kind);
  if (open.length) {
    open.sort((a, b) => WEIGHTS.indexOf(a.severity) - WEIGHTS.indexOf(b.severity));
    const outcome = fail(/** @type {Weight} */ (open[0].severity), options.code ?? kind, ...open.map((f) => f.subject));
    return { .../** @type {any} */ (outcome), weights: open.map((f) => f.severity) };
  }
  const at = input.measured?.[measured];
  if (!at) return unknown(options.never ?? 'not_checked');
  return input.now - at < STALE_MS ? PASS : unknown('unavailable');
}

/** @param {number | undefined} count @param {boolean} known @param {Weight} weight @param {string} code @returns {Outcome} */
const reviews = (count, known, weight, code) => (count ? fail(weight, code, count) : known ? PASS : unknown('not_checked'));

/** @type {{ id: string, weight: Weight, kind?: string, run: (input: import('./score.js').ScoreInput) => Outcome }[]} */
const RULES = [
  {
    id: 'https_redirect', weight: 'high',
    run: (i) => (!i.url.startsWith('https:') || i.https_redirect_ok === 0 ? fail('high', 'no_https_redirect') : i.https_redirect_ok === 1 ? PASS : unknown('not_checked')),
  },
  { id: 'certificate', weight: 'high', run: certificate },
  { id: 'certificate_expiry', weight: 'medium', run: certificateExpiry },
  { id: 'hsts', weight: 'high', run: (i) => header(i, 'Strict-Transport-Security', 'high', evaluateHsts) },
  { id: 'csp', weight: 'high', run: (i) => header(i, 'Content-Security-Policy', 'high', evaluateCsp) },
  { id: 'x_frame_options', weight: 'medium', run: frameOptions },
  {
    id: 'x_content_type_options', weight: 'medium',
    run: (i) => header(i, 'X-Content-Type-Options', 'medium', (v) => (/^\s*nosniff\s*(,|$)/i.test(v) ? PASS : fail('medium', 'xcto_weak', v.slice(0, 60)))),
  },
  { id: 'referrer_policy', weight: 'medium', run: (i) => header(i, 'Referrer-Policy', 'medium', evaluateReferrer) },
  { id: 'permissions_policy', weight: 'medium', run: (i) => (i.headers?.includes('Permissions-Policy') ? PASS : fail('medium', 'header_missing', 'Permissions-Policy')) },
  {
    id: 'cookies', weight: 'medium',
    run: (i) => {
      if (!i.cookies) return unknown('not_checked');
      if (i.cookies.length === 0) return na('no_cookies');
      const weak = i.cookies.filter((c) => !c.secure || !c.httponly || !c.samesite).length;
      return weak ? fail('medium', 'weak_cookie', weak) : PASS;
    },
  },
  { id: 'version_leak', weight: 'medium', run: (i) => (!i.version_leaks ? unknown('not_checked') : i.version_leaks.length ? fail('medium', 'version_leak', i.version_leaks.length) : PASS) },
  { id: 'spf', weight: 'medium', run: (i) => email(i, 'spf') },
  { id: 'dmarc', weight: 'medium', run: (i) => email(i, 'dmarc') },
  { id: 'exposed_files', weight: 'critical', kind: 'exposed_file', run: (i) => findings(i, 'exposed_file', 'exposed') },
  { id: 'seo_spam', weight: 'critical', kind: 'seo_spam', run: (i) => findings(i, 'seo_spam', 'spam') },
  {
    id: 'takeover', weight: 'critical', kind: 'takeover',
    run: (i) => {
      const outcome = findings(i, 'takeover', 'takeover');
      if (outcome.result === 'fail') return outcome;
      if (!i.url.startsWith('https:') || !registeredDomain(i.url)) return na('shared_host');
      if (i.measured?.certs && i.subdomains === 0) return na('no_subdomains');
      return outcome;
    },
  },
  { id: 'unsafe', weight: 'critical', kind: 'unsafe', run: (i) => findings(i, 'unsafe', 'unsafe', { code: 'flagged_unsafe', never: 'needs_integration' }) },
  { id: 'script_domains', weight: 'critical', run: (i) => reviews(i.scripts_pending, Boolean(i.scripts_scanned), 'critical', 'script_pending') },
  { id: 'page_resources', weight: 'high', run: (i) => reviews(i.resources_pending, Boolean(i.resources_scanned), 'high', 'resource_pending') },
  { id: 'script_files', weight: 'high', run: (i) => reviews(i.scripts_changed, Boolean(i.measured?.script_files), 'high', 'script_changed') },
  {
    id: 'cert_issuers', weight: 'high',
    run: (i) => {
      if (!i.certs_pending && (!i.url.startsWith('https:') || !registeredDomain(i.url))) return na('shared_host');
      return reviews(i.certs_pending, Boolean(i.measured?.certs), 'high', 'cert_pending');
    },
  },
  { id: 'blocklists', weight: 'high', kind: 'dnsbl', run: (i) => findings(i, 'dnsbl', 'dnsbl') },
  {
    id: 'cms', weight: 'high', kind: 'outdated_cms',
    run: (i) => {
      const outcome = findings(i, 'outdated_cms', 'cms');
      if (outcome.result !== 'pass') return outcome;
      if (!i.cms_name) return na('no_cms');
      return i.cms_version && i.cms_latest ? PASS : unknown('version_hidden');
    },
  },
  {
    id: 'libraries', weight: 'high', kind: 'vulnerable_library',
    run: (i) => {
      const outcome = findings(i, 'vulnerable_library', 'libraries');
      if (outcome.result !== 'pass' || i.libraries > 0) return outcome;
      return i.libraries_unsure > 0 ? unknown('version_unsure') : na('no_libraries');
    },
  },
  {
    id: 'security_txt', weight: 'low',
    run: (i) => (i.security_txt === null ? unknown('not_checked') : i.security_txt === 'ok' ? PASS : fail('low', `security_txt_${i.security_txt}`)),
  },
];
const KNOWN_KINDS = new Set(RULES.map((r) => r.kind).filter(Boolean));

/** Item ids in display order. */
export const CHECK_IDS = RULES.map((r) => r.id);

/**
 * @param {import('./score.js').ScoreInput} input
 * @returns {ScoreCheck[]}
 */
export function evaluateChecks(input) {
  const outcomes = RULES.map((rule) => ({ id: rule.id, weight: rule.weight, outcome: rule.run(input) }));
  // Findings of a kind without an item of its own still count.
  for (const kind of new Set(input.findings.map((f) => f.kind))) {
    if (!KNOWN_KINDS.has(kind)) outcomes.push({ id: kind, weight: 'medium', outcome: findings(input, kind, kind) });
  }
  return outcomes.map(({ id, weight, outcome }) => {
    if (outcome.result === 'pass') return { id, result: outcome.result, weight, lost: 0 };
    if (outcome.result !== 'fail') return { id, result: outcome.result, weight, lost: 0, reason: outcome.reason };
    // Findings and only they can hold several problems, each with its own cost.
    const weights = outcome.weights ?? [outcome.weight];
    const lost = weights.reduce((sum, w) => sum + PENALTY[w], 0);
    return { id, result: outcome.result, weight: outcome.weight, lost, code: outcome.code, details: outcome.details, ...(outcome.weights && { weights }) };
  });
}
