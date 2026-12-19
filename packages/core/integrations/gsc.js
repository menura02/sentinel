/**
 * Google Search Console integration: index status of key pages (URL
 * Inspection API), sitemap errors, and week-over-week drops in clicks and
 * impressions. Authenticates as a service account that has read-only access
 * to the property; the service account's JSON key lives in a GSC_* Wrangler
 * secret and config holds only that secret's name.
 *
 * config: {
 *   secret_name: "GSC_SERVICE_ACCOUNT",
 *   property: "sc-domain:example.com" | "https://www.example.com/",
 *   pages?: ["https://www.example.com/", ...],   // up to MAX_PAGES
 *   drop_percent?: 30
 * }
 */

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const WEBMASTERS = 'https://www.googleapis.com/webmasters/v3/sites';
const INSPECT = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';
const TIMEOUT_MS = 15_000;
const DAY = 24 * 60 * 60 * 1000;

export const MAX_PAGES = 5;
/** Token, sitemaps, search analytics, and one inspection per page. */
export const REQUESTS = 3 + MAX_PAGES;
export const DEFAULT_DROP_PERCENT = 30;
/** Below these weekly totals a drop is noise, not news. */
const MIN_CLICKS = 20;
const MIN_IMPRESSIONS = 200;
/** Search Analytics data lags a few days. */
const LAG_DAYS = 3;

/** @param {Uint8Array | ArrayBuffer | string} input */
function base64url(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Parses the service account JSON key.
 * @param {unknown} raw
 * @returns {{ client_email: string, private_key: string } | null}
 */
export function parseServiceAccount(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const data = JSON.parse(raw);
    if (typeof data?.client_email === 'string' && typeof data?.private_key === 'string' && data.private_key.includes('PRIVATE KEY')) {
      return { client_email: data.client_email, private_key: data.private_key };
    }
  } catch {}
  return null;
}

/**
 * A signed JWT assertion for the OAuth token exchange (RS256).
 * @param {{ client_email: string, private_key: string }} account
 * @param {number} now
 */
export async function signAssertion(account, now) {
  const pem = account.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }));
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${claims}`));
  return `${header}.${claims}.${base64url(signature)}`;
}

/**
 * @param {string} url
 * @param {RequestInit} init
 * @returns {Promise<{ ok: true, data: any } | { ok: false, error: string, status?: number }>}
 */
async function call(url, init) {
  let response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, error: 'gsc_unavailable' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const error = response.status === 401 || response.status === 403 ? 'gsc_unauthorized' : response.status === 429 ? 'gsc_quota' : 'gsc_unavailable';
    return { ok: false, error, status: response.status };
  }
  try {
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false, error: 'gsc_unreadable' };
  }
}

/** @param {number} ms */
const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * @param {{ secret_name: string, property: string, pages?: string[], drop_percent?: number }} config
 * @param {Record<string, any>} env
 * @param {{ now?: number }} [options]
 */
export async function check(config, env, options = {}) {
  const now = options.now ?? Date.now();
  const account = parseServiceAccount(env[config.secret_name]);
  if (!account) return { status: 'error', metrics: { error: 'missing_secret' }, alerts: [], requests: 0 };

  let requests = 1;
  let assertion;
  try {
    assertion = await signAssertion(account, now);
  } catch {
    return { status: 'error', metrics: { error: 'invalid_key' }, alerts: [], requests: 0 };
  }
  const token = await call(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  });
  if (!token.ok || typeof token.data?.access_token !== 'string') return { status: 'error', metrics: { error: token.ok ? 'gsc_unreadable' : token.error }, alerts: [], requests };
  const auth = { Authorization: `Bearer ${token.data.access_token}`, 'Content-Type': 'application/json' };
  const site = encodeURIComponent(config.property);

  /** @type {{ key: string, code: string, params?: Record<string, string> }[]} */
  const alerts = [];
  const metrics = /** @type {Record<string, any>} */ ({});

  // Sitemaps
  requests++;
  const sitemaps = await call(`${WEBMASTERS}/${site}/sitemaps`, { headers: auth });
  if (!sitemaps.ok) return { status: 'error', metrics: { error: sitemaps.error }, alerts: [], requests };
  metrics.sitemaps = (Array.isArray(sitemaps.data?.sitemap) ? sitemaps.data.sitemap : []).slice(0, 20).map((s) => ({
    path: String(s.path ?? ''),
    errors: Number(s.errors ?? 0),
    warnings: Number(s.warnings ?? 0),
  }));
  for (const s of metrics.sitemaps) {
    if (s.errors > 0) alerts.push({ key: `sitemap_errors:${s.path}`, code: 'sitemap_errors', params: { path: s.path, n: String(s.errors) } });
  }

  // Clicks and impressions: the last 7 days with data against the 7 before.
  requests++;
  const end = now - LAG_DAYS * DAY;
  const analytics = await call(`${WEBMASTERS}/${site}/searchAnalytics/query`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ startDate: isoDate(end - 13 * DAY), endDate: isoDate(end), dimensions: ['date'], rowLimit: 30 }),
  });
  if (!analytics.ok) return { status: 'error', metrics: { error: analytics.error }, alerts: [], requests };
  const split = isoDate(end - 6 * DAY);
  const week = { clicks: 0, impressions: 0 };
  const before = { clicks: 0, impressions: 0 };
  for (const row of Array.isArray(analytics.data?.rows) ? analytics.data.rows : []) {
    const target = String(row.keys?.[0] ?? '') >= split ? week : before;
    target.clicks += Number(row.clicks ?? 0);
    target.impressions += Number(row.impressions ?? 0);
  }
  metrics.clicks = week.clicks;
  metrics.clicks_before = before.clicks;
  metrics.impressions = week.impressions;
  metrics.impressions_before = before.impressions;
  const dropPercent = config.drop_percent ?? DEFAULT_DROP_PERCENT;
  const drop = (cur, prev) => (prev > 0 ? Math.round((1 - cur / prev) * 100) : 0);
  if (before.clicks >= MIN_CLICKS && drop(week.clicks, before.clicks) >= dropPercent) {
    alerts.push({ key: 'clicks_drop', code: 'clicks_drop', params: { percent: String(drop(week.clicks, before.clicks)) } });
  }
  if (before.impressions >= MIN_IMPRESSIONS && drop(week.impressions, before.impressions) >= dropPercent) {
    alerts.push({ key: 'impressions_drop', code: 'impressions_drop', params: { percent: String(drop(week.impressions, before.impressions)) } });
  }

  // Index status of key pages.
  metrics.pages = [];
  for (const page of (config.pages ?? []).slice(0, MAX_PAGES)) {
    requests++;
    const inspect = await call(INSPECT, { method: 'POST', headers: auth, body: JSON.stringify({ inspectionUrl: page, siteUrl: config.property }) });
    if (!inspect.ok) return { status: 'error', metrics: { error: inspect.error }, alerts: [], requests };
    const result = inspect.data?.inspectionResult?.indexStatusResult ?? {};
    const verdict = typeof result.verdict === 'string' ? result.verdict : 'VERDICT_UNSPECIFIED';
    const coverage = typeof result.coverageState === 'string' ? result.coverageState.slice(0, 100) : null;
    metrics.pages.push({ url: page, verdict, coverage });
    if (verdict !== 'PASS') alerts.push({ key: `not_indexed:${page}`, code: 'page_not_indexed', params: { url: page, coverage: coverage ?? verdict } });
  }

  return { status: alerts.length ? 'warn' : 'ok', metrics, alerts, requests };
}
