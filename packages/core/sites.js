/**
 * Site management for the dashboard API: validation and D1 queries.
 */
import { compareVersions } from './security/cms.js';
import { CHECK_INTERVALS } from './db.js';
import { AUTH_SECRET, BODY_METHODS, formatAssertionLines, formatHeaderLines, HTTP_METHODS, MAX_BODY, parseAssertionLines, parseHeaderLines, parseStatusSpec } from './checks/api.js';
import { isPublicUrl } from './net/address.js';
import { displayStatus } from './status.js';
import { windowOpenSql } from './maintenance.js';
import { listingsFromSubjects } from './dnsbl.js';
import { parseReasons } from './search-visibility.js';

const MAX_NAME = 200;
const MAX_URL = 2048;
const MAX_KEYWORD = 200;

/**
 * @typedef {object} SiteInput
 * @property {string} name
 * @property {string} url
 * @property {number} interval_min
 * @property {string | null} keyword
 * @property {string | null} error_keyword
 * @property {boolean} active
 * @property {boolean} maintenance
 * @property {boolean} check_exposed  ask for well-known file paths once a day
 * @property {boolean} check_spam     ask for the homepage as a search engine crawler once a day
 * @property {number[]} channel_ids  channels for this site's alerts; empty means the default channels
 * @property {string} http_method
 * @property {string | null} request_headers   JSON object (the API takes and returns "Name: value" lines)
 * @property {string | null} request_body
 * @property {string | null} auth_secret       name of the secret sent as the Authorization header
 * @property {string | null} expected_status
 * @property {string | null} json_assertions   JSON array (the API takes and returns one assertion per line)
 */

/**
 * Validates a create or update request. With partial, missing fields are allowed.
 * Error codes are stable strings the dashboard translates.
 * @param {Record<string, unknown>} body
 * @param {{ partial?: boolean }} [options]
 * @returns {{ ok: true, value: Partial<SiteInput> } | { ok: false, errors: Record<string, string> }}
 */
export function validateSiteInput(body, options = {}) {
  /** @type {Partial<SiteInput>} */
  const value = {};
  /** @type {Record<string, string>} */
  const errors = {};
  const has = (key) => Object.hasOwn(body, key) && body[key] !== undefined;

  if (has('name')) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) errors.name = 'required';
    else if (name.length > MAX_NAME) errors.name = 'too_long';
    else value.name = name;
  } else if (!options.partial) errors.name = 'required';

  if (has('url')) {
    const url = normalizeUrl(body.url);
    if (!url) errors.url = 'invalid_url';
    else if (!isPublicUrl(url)) errors.url = 'private_address';
    else value.url = url;
  } else if (!options.partial) errors.url = 'required';

  if (has('interval_min')) {
    const n = Number(body.interval_min);
    if (!CHECK_INTERVALS.includes(/** @type {any} */ (n))) errors.interval_min = 'invalid_interval';
    else value.interval_min = n;
  } else if (!options.partial) value.interval_min = 5;

  for (const key of /** @type {const} */ (['keyword', 'error_keyword'])) {
    if (!has(key)) continue;
    if (body[key] === null || body[key] === '') value[key] = null;
    else if (typeof body[key] !== 'string') errors[key] = 'invalid';
    else if (body[key].trim().length > MAX_KEYWORD) errors[key] = 'too_long';
    else value[key] = body[key].trim() || null;
  }

  for (const key of /** @type {const} */ (['active', 'maintenance', 'check_exposed', 'check_spam'])) {
    if (!has(key)) continue;
    if (typeof body[key] !== 'boolean') errors[key] = 'invalid';
    else value[key] = body[key];
  }

  if (has('channel_ids')) {
    const ids = body.channel_ids;
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => Number.isSafeInteger(id) && id > 0)) errors.channel_ids = 'invalid';
    else value.channel_ids = [...new Set(/** @type {number[]} */ (ids))];
  }

  validateApiFields(body, has, value, errors);

  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, value };
}

/**
 * The API check fields. A body is kept only for methods that send one.
 * @param {Record<string, unknown>} body
 * @param {(key: string) => boolean} has
 * @param {Partial<SiteInput>} value
 * @param {Record<string, string>} errors
 */
function validateApiFields(body, has, value, errors) {
  if (has('http_method')) {
    const method = typeof body.http_method === 'string' ? body.http_method.trim().toUpperCase() : '';
    if (!HTTP_METHODS.includes(/** @type {any} */ (method))) errors.http_method = 'invalid';
    else value.http_method = method;
  }
  if (has('request_headers')) {
    const parsed = parseHeaderLines(body.request_headers);
    if (!parsed.ok) errors.request_headers = parsed.error;
    else value.request_headers = parsed.value ? JSON.stringify(parsed.value) : null;
  }
  if (has('request_body')) {
    if (body.request_body === null || body.request_body === '') value.request_body = null;
    else if (typeof body.request_body !== 'string') errors.request_body = 'invalid';
    else if (body.request_body.length > MAX_BODY) errors.request_body = 'too_long';
    else value.request_body = body.request_body;
  }
  if (value.request_body && value.http_method && !BODY_METHODS.has(value.http_method)) errors.request_body = 'body_not_allowed';
  if (has('auth_secret')) {
    const name = typeof body.auth_secret === 'string' ? body.auth_secret.trim() : body.auth_secret;
    if (name === null || name === '') value.auth_secret = null;
    else if (typeof name !== 'string' || !AUTH_SECRET.test(name)) errors.auth_secret = 'invalid_check_secret';
    else value.auth_secret = name;
  }
  if (has('expected_status')) {
    const parsed = parseStatusSpec(body.expected_status);
    if (!parsed.ok) errors.expected_status = parsed.error;
    else value.expected_status = parsed.value;
  }
  if (has('json_assertions')) {
    const parsed = parseAssertionLines(body.json_assertions);
    if (!parsed.ok) errors.json_assertions = parsed.error;
    else value.json_assertions = parsed.value ? JSON.stringify(parsed.value) : null;
  }
}

/**
 * Accepts only absolute http:// and https:// URLs with a host and no credentials.
 * @param {unknown} input
 * @returns {string | null}
 */
export function normalizeUrl(input) {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw || raw.length > MAX_URL) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.username || url.password) return null;
  return url.href;
}

/**
 * Lists all sites with their latest state, for the dashboard.
 * @param {D1Database} db
 * @param {number} [now]  epoch ms, for scheduled maintenance windows
 */
export async function listSites(db, now = Date.now()) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.name, s.url, s.interval_min, s.keyword, s.error_keyword, s.maintenance, s.active,
              s.http_method, s.request_headers, s.request_body, s.auth_secret, s.expected_status, s.json_assertions,
              s.check_exposed, s.check_spam,
              s.created_at, s.updated_at,
              st.status AS health, st.last_check_at, st.last_status_code, st.last_response_ms, st.last_error,
              st.keyword_ok, st.headers, st.cookies, st.version_leaks, st.https_redirect_ok,
              st.ssl_not_after, st.ssl_issuer, st.ssl_error,
              st.links_checked, st.broken_links, st.cms_name, st.cms_version, st.cms_latest, st.search_blocked,
              (SELECT COUNT(*) FROM script_baseline b WHERE b.site_id = s.id AND b.status = 'pending')
                + (SELECT COUNT(*) FROM script_files sf WHERE sf.site_id = s.id AND sf.status = 'changed')
                + (SELECT COUNT(*) FROM page_resources pr WHERE pr.site_id = s.id AND pr.status = 'pending'
                      AND NOT (pr.kind IN ('script', 'iframe') AND EXISTS (SELECT 1 FROM script_baseline b2 WHERE b2.site_id = s.id AND b2.status = 'pending' AND b2.domain = pr.host))) AS scripts_pending,
              (SELECT json_group_array(sc.channel_id) FROM site_channels sc WHERE sc.site_id = s.id) AS channel_ids,
              (SELECT COUNT(*) FROM dns_baseline d WHERE d.site_id = s.id AND d.status = 'pending') AS dns_pending,
              (SELECT COUNT(*) FROM cert_baseline c WHERE c.site_id = s.id AND c.status = 'pending') AS certs_pending,
              (SELECT json_object('grade', sc.grade, 'points', sc.points, 'day', sc.day, 'issues', json(sc.issues))
                 FROM scores sc WHERE sc.site_id = s.id ORDER BY sc.day DESC LIMIT 1) AS score,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'exposed_file' AND f.resolved_at IS NULL) AS exposed_files,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'seo_spam' AND f.resolved_at IS NULL) AS seo_spam,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'takeover' AND f.resolved_at IS NULL) AS takeover,
              (SELECT COUNT(*) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'vulnerable_library' AND f.resolved_at IS NULL) AS vulnerable_libraries,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'dnsbl' AND f.resolved_at IS NULL) AS dnsbl,
              (SELECT json_group_array(l.domain) FROM lookalikes l
                WHERE l.site_id = s.id AND l.status = 'new') AS lookalikes,
              EXISTS (SELECT 1 FROM public_sites p WHERE p.site_id = s.id) AS on_public_page,
              ${windowOpenSql('s', '?NOW')} AS window_open
         FROM sites s
         LEFT JOIN site_state st ON st.site_id = s.id
        ORDER BY s.name COLLATE NOCASE, s.id`.replaceAll('?NOW', '?1'),
    )
    .bind(now)
    .all();
  return results.map(toApiSite);
}

/**
 * @param {D1Database} db
 * @param {number} id
 * @param {number} [now]  epoch ms, for scheduled maintenance windows
 */
export async function getSite(db, id, now = Date.now()) {
  const row = await db
    .prepare(
      `SELECT s.id, s.name, s.url, s.interval_min, s.keyword, s.error_keyword, s.maintenance, s.active,
              s.http_method, s.request_headers, s.request_body, s.auth_secret, s.expected_status, s.json_assertions,
              s.check_exposed, s.check_spam,
              s.created_at, s.updated_at,
              st.status AS health, st.last_check_at, st.last_status_code, st.last_response_ms, st.last_error,
              st.keyword_ok, st.headers, st.cookies, st.version_leaks, st.https_redirect_ok,
              st.ssl_not_after, st.ssl_issuer, st.ssl_error,
              st.links_checked, st.broken_links, st.cms_name, st.cms_version, st.cms_latest, st.search_blocked,
              (SELECT COUNT(*) FROM script_baseline b WHERE b.site_id = s.id AND b.status = 'pending')
                + (SELECT COUNT(*) FROM script_files sf WHERE sf.site_id = s.id AND sf.status = 'changed')
                + (SELECT COUNT(*) FROM page_resources pr WHERE pr.site_id = s.id AND pr.status = 'pending'
                      AND NOT (pr.kind IN ('script', 'iframe') AND EXISTS (SELECT 1 FROM script_baseline b2 WHERE b2.site_id = s.id AND b2.status = 'pending' AND b2.domain = pr.host))) AS scripts_pending,
              (SELECT json_group_array(sc.channel_id) FROM site_channels sc WHERE sc.site_id = s.id) AS channel_ids,
              (SELECT COUNT(*) FROM dns_baseline d WHERE d.site_id = s.id AND d.status = 'pending') AS dns_pending,
              (SELECT COUNT(*) FROM cert_baseline c WHERE c.site_id = s.id AND c.status = 'pending') AS certs_pending,
              (SELECT json_object('grade', sc.grade, 'points', sc.points, 'day', sc.day, 'issues', json(sc.issues), 'checks', json(sc.checks))
                 FROM scores sc WHERE sc.site_id = s.id ORDER BY sc.day DESC LIMIT 1) AS score,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'exposed_file' AND f.resolved_at IS NULL) AS exposed_files,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'seo_spam' AND f.resolved_at IS NULL) AS seo_spam,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'takeover' AND f.resolved_at IS NULL) AS takeover,
              (SELECT COUNT(*) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'vulnerable_library' AND f.resolved_at IS NULL) AS vulnerable_libraries,
              (SELECT json_group_array(f.subject) FROM findings f
                WHERE f.site_id = s.id AND f.kind = 'dnsbl' AND f.resolved_at IS NULL) AS dnsbl,
              (SELECT json_group_array(l.domain) FROM lookalikes l
                WHERE l.site_id = s.id AND l.status = 'new') AS lookalikes,
              EXISTS (SELECT 1 FROM public_sites p WHERE p.site_id = s.id) AS on_public_page,
              ${windowOpenSql('s', '?NOW')} AS window_open
         FROM sites s
         LEFT JOIN site_state st ON st.site_id = s.id
        WHERE s.id = ?1`.replaceAll('?NOW', '?2'),
    )
    .bind(id, now)
    .first();
  return row ? toApiSite(row) : null;
}

/**
 * @param {D1Database} db
 * @param {Partial<SiteInput>} input  validated, complete input
 * @param {number} now
 */
export async function createSite(db, input, now) {
  const row = await db
    .prepare(
      `INSERT INTO sites (name, url, interval_min, keyword, error_keyword, maintenance, active, created_at, updated_at,
                          http_method, request_headers, request_body, auth_secret, expected_status, json_assertions,
                          check_exposed, check_spam)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
       RETURNING id`,
    )
    .bind(
      input.name,
      input.url,
      input.interval_min ?? 5,
      input.keyword ?? null,
      input.error_keyword ?? null,
      input.maintenance ? 1 : 0,
      input.active === false ? 0 : 1,
      now,
      input.http_method ?? 'GET',
      input.request_headers ?? null,
      input.request_body ?? null,
      input.auth_secret ?? null,
      input.expected_status ?? null,
      input.json_assertions ?? null,
      input.check_exposed === false ? 0 : 1,
      input.check_spam === false ? 0 : 1,
    )
    .first();
  if (input.channel_ids) await setSiteChannels(db, Number(row.id), input.channel_ids);
  return getSite(db, Number(row.id));
}

/**
 * Updates the given fields. Changing the URL or the interval makes the site due
 * at once, so the new setting is checked on the next tick.
 * @param {D1Database} db
 * @param {number} id
 * @param {Partial<SiteInput>} input  validated input
 * @param {number} now
 */
export async function updateSite(db, id, input, now) {
  const columns = ['name', 'url', 'interval_min', 'keyword', 'error_keyword', 'maintenance', 'active',
    'http_method', 'request_headers', 'request_body', 'auth_secret', 'expected_status', 'json_assertions', 'check_exposed', 'check_spam'];
  const sets = [];
  const params = [id, now];
  for (const column of columns) {
    if (!(column in input)) continue;
    let v = input[column];
    if (typeof v === 'boolean') v = v ? 1 : 0;
    params.push(v);
    sets.push(`${column} = ?${params.length}`);
  }
  // The API has just looked the new address up; the daily DNS check keeps watching it.
  if ('url' in input) sets.push('private_dns = 0');
  const result = await db.prepare(`UPDATE sites SET ${[...sets, 'updated_at = ?2'].join(', ')} WHERE id = ?1`).bind(...params).run();
  if (result.meta.changes === 0) return null;
  if (input.channel_ids) await setSiteChannels(db, id, input.channel_ids);
  // A body only makes sense for methods that send one.
  if ('http_method' in input && !BODY_METHODS.has(String(input.http_method))) {
    await db.prepare('UPDATE sites SET request_body = NULL WHERE id = ?1').bind(id).run();
  }
  await switchChecks(db, id, input, now);
  if ('url' in input || 'interval_min' in input || input.active === true) {
    await db.prepare('UPDATE site_state SET next_check_at = NULL WHERE site_id = ?1').bind(id).run();
  }
  return getSite(db, id);
}

/**
 * After a daily check is switched off, its open findings are closed without an
 * alert: nothing would ever report their end. Its last run is
 * forgotten, so it is due as soon as it is switched on again.
 * @param {D1Database} db
 * @param {number} id
 * @param {Partial<SiteInput>} input
 * @param {number} now
 */
async function switchChecks(db, id, input, now) {
  const statements = [];
  for (const [key, kind, column] of /** @type {const} */ ([['check_exposed', 'exposed_file', 'exposed_checked_at'], ['check_spam', 'seo_spam', 'spam_checked_at']])) {
    if (input[key] === false) {
      statements.push(
        db.prepare('UPDATE findings SET resolved_at = ?3 WHERE site_id = ?1 AND kind = ?2 AND resolved_at IS NULL').bind(id, kind, now),
        db.prepare('UPDATE security_incidents SET closed_at = MAX(?3, opened_at), clear_since = NULL WHERE site_id = ?1 AND kind = ?2 AND closed_at IS NULL').bind(id, kind, now),
        db.prepare(`UPDATE site_state SET ${column} = NULL WHERE site_id = ?1`).bind(id),
      );
    }
  }
  if (statements.length > 0) await db.batch(statements);
}

/**
 * Replaces a site's channel list. Ids of channels that do not exist are ignored.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number[]} channelIds
 */
async function setSiteChannels(db, siteId, channelIds) {
  await db.batch([
    db.prepare('DELETE FROM site_channels WHERE site_id = ?1').bind(siteId),
    db
      .prepare(
        `INSERT INTO site_channels (site_id, channel_id)
         SELECT ?1, c.id FROM channels c WHERE c.id IN (SELECT value FROM json_each(?2))`,
      )
      .bind(siteId, JSON.stringify(channelIds)),
  ]);
}

/**
 * Deletes a site; its checks, state and incidents go with it (ON DELETE CASCADE).
 * @param {D1Database} db
 * @param {number} id
 * @returns {Promise<boolean>}
 */
export async function deleteSite(db, id) {
  const result = await db.prepare('DELETE FROM sites WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}

/**
 * Shapes a row for the API. Only site data and check results; nothing secret.
 * @param {Record<string, any>} row
 */
function toApiSite(row) {
  const parse = (json) => {
    try {
      return json ? JSON.parse(json) : null;
    } catch {
      return null;
    }
  };
  const headers = parse(row.headers);
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    interval_min: row.interval_min,
    keyword: row.keyword,
    error_keyword: row.error_keyword,
    http_method: row.http_method ?? 'GET',
    request_headers: formatHeaderLines(parse(row.request_headers)),
    request_body: row.request_body ?? null,
    auth_secret: row.auth_secret ?? null,
    expected_status: row.expected_status ?? null,
    json_assertions: formatAssertionLines(parse(row.json_assertions)),
    maintenance: row.maintenance === 1,
    maintenance_window: row.window_open === 1,
    active: row.active === 1,
    check_exposed: row.check_exposed === 1,
    check_spam: row.check_spam === 1,
    status: displayStatus({ active: row.active, maintenance: row.maintenance === 1 || row.window_open === 1 }, row.health),
    last_check_at: row.last_check_at ?? null,
    last_status_code: row.last_status_code ?? null,
    last_response_ms: row.last_response_ms ?? null,
    last_error: row.last_error ?? null,
    keyword_ok: row.keyword_ok == null ? null : row.keyword_ok === 1,
    headers,
    scripts_pending: Number(row.scripts_pending ?? 0),
    dns_pending: Number(row.dns_pending ?? 0),
    certs_pending: Number(row.certs_pending ?? 0),
    score: parse(row.score) ?? null,
    exposed_files: (parse(row.exposed_files) ?? []).sort(),
    seo_spam: (parse(row.seo_spam) ?? []).sort(),
    search_blocked: parseReasons(row.search_blocked) ?? [],
    takeover: (parse(row.takeover) ?? []).sort(),
    vulnerable_libraries: Number(row.vulnerable_libraries ?? 0),
    on_public_page: row.on_public_page === 1,
    dnsbl: listingsFromSubjects(parse(row.dnsbl) ?? []),
    lookalikes: (parse(row.lookalikes) ?? []).sort(),
    cms: row.cms_name
      ? {
          name: row.cms_name,
          version: row.cms_version,
          latest: row.cms_latest,
          outdated: Boolean(row.cms_version && row.cms_latest && compareVersions(String(row.cms_version), String(row.cms_latest)) < 0),
        }
      : null,
    cookies: parse(row.cookies),
    version_leaks: parse(row.version_leaks),
    https_redirect_ok: row.https_redirect_ok == null ? null : row.https_redirect_ok === 1,
    ssl_not_after: row.ssl_not_after ?? null,
    ssl_issuer: row.ssl_issuer ?? null,
    ssl_error: row.ssl_error ?? null,
    links_checked: row.links_checked ?? null,
    broken_links: parse(row.broken_links),
    channel_ids: (parse(row.channel_ids) ?? []).sort((a, b) => a - b),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
