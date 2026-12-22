/**
 * Daily security grade job: checks security.txt, SPF and DMARC for one site per tick, then
 * grades the site from what the other checks stored, saves the day's grade
 * and alerts when it falls by one letter or more.
 */
import { check as securityTxtCheck, REQUESTS } from './security/securitytxt.js';
import { check as emailAuthCheck, evaluateSpf, REQUESTS as EMAIL_REQUESTS } from './security/email-auth.js';
import { RULES_VERSION } from './security/score-rules.js';
import { computeScore, gradeDrop } from './security/score.js';

const DAY = 24 * 60 * 60 * 1000;

/** @param {unknown} json */
function parse(json) {
  try {
    return typeof json === 'string' ? JSON.parse(json) : null;
  } catch {
    return null;
  }
}

/**
 * Collects the stored results the grade is based on.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {number} now
 * @returns {Promise<import('./security/score.js').ScoreInput | null>}
 */
export async function loadScoreInput(db, siteId, now) {
  const [state, counts, findings, emailDns] = await db.batch([
    db.prepare(
      `SELECT s.url, s.check_exposed, s.check_spam, st.headers, st.header_values, st.cookies, st.version_leaks, st.https_redirect_ok, st.security_txt,
              st.last_check_at, st.last_status_code, st.ssl_checked_at, st.ssl_not_after, st.email_auth, st.measured,
              st.scripts_scanned_at, st.resources_scanned_at, st.cms_name, st.cms_version, st.cms_latest
         FROM sites s JOIN site_state st ON st.site_id = s.id WHERE s.id = ?1`,
    ).bind(siteId),
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM script_baseline WHERE site_id = ?1 AND status = 'pending') AS scripts,
              (SELECT COUNT(*) FROM script_files WHERE site_id = ?1 AND status = 'changed') AS files,
              (SELECT COUNT(*) FROM page_resources pr WHERE pr.site_id = ?1 AND pr.status = 'pending'
                  AND NOT (pr.kind IN ('script', 'iframe') AND EXISTS (SELECT 1 FROM script_baseline b WHERE b.site_id = ?1 AND b.status = 'pending' AND b.domain = pr.host))) AS resources,
              (SELECT COUNT(*) FROM cert_baseline WHERE site_id = ?1 AND status = 'pending') AS certs,
              (SELECT COUNT(*) FROM cert_baseline WHERE site_id = ?1 AND kind = 'subdomain') AS subdomains,
              (SELECT COUNT(*) FROM site_libraries WHERE site_id = ?1 AND exact = 1 AND certainty <> 'uncertain') AS libraries,
              (SELECT COUNT(*) FROM site_libraries WHERE site_id = ?1 AND (exact = 0 OR certainty = 'uncertain')) AS libraries_unsure`,
    ).bind(siteId),
    db.prepare('SELECT kind, severity, subject FROM findings WHERE site_id = ?1 AND resolved_at IS NULL ORDER BY kind, subject').bind(siteId),
    db.prepare("SELECT metrics FROM integrations WHERE site_id = ?1 AND type = 'email_dns' AND enabled = 1 AND status IN ('ok', 'warn') ORDER BY id LIMIT 1").bind(siteId),
  ]);
  const st = state.results[0];
  if (!st) return null;
  const n = /** @type {Record<string, unknown>} */ (counts.results[0]);
  const dns = emailDns.results[0] ? parse(emailDns.results[0].metrics) : null;
  const number = (/** @type {unknown} */ v) => (v == null ? null : Number(v));
  return {
    url: String(st.url),
    now,
    headers: parse(st.headers),
    header_values: parse(st.header_values),
    cookies: parse(st.cookies),
    version_leaks: parse(st.version_leaks),
    https_redirect_ok: number(st.https_redirect_ok),
    checked: st.last_check_at != null,
    status_code: number(st.last_status_code),
    ssl_checked: st.ssl_checked_at != null,
    ssl_not_after: number(st.ssl_not_after),
    email_auth: parse(st.email_auth),
    email_integration: dns && {
      spf: evaluateSpf(typeof dns.spf === 'string' ? [dns.spf] : []).result,
      dmarc: dns.dmarc_policy ?? (dns.dmarc ? 'none' : 'missing'),
    },
    measured: parse(st.measured),
    switched_off: [st.check_exposed === 0 && 'exposed', st.check_spam === 0 && 'spam'].filter((k) => k !== false),
    scripts_scanned: st.scripts_scanned_at != null,
    resources_scanned: st.resources_scanned_at != null,
    subdomains: Number(n.subdomains),
    libraries: Number(n.libraries),
    libraries_unsure: Number(n.libraries_unsure),
    scripts_pending: Number(n.scripts),
    scripts_changed: Number(n.files),
    resources_pending: Number(n.resources),
    certs_pending: Number(n.certs),
    findings: /** @type {any} */ (findings.results),
    cms_name: /** @type {any} */ (st.cms_name ?? null),
    cms_version: /** @type {any} */ (st.cms_version ?? null),
    cms_latest: /** @type {any} */ (st.cms_latest ?? null),
    security_txt: /** @type {any} */ (st.security_txt ?? null),
  };
}

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runScoreJob(env, now, budget) {
  if (budget < REQUESTS + EMAIL_REQUESTS) return { requests: 0, alerts: [] };
  const db = env.DB;
  const site = await db
    .prepare(
      `SELECT s.id, s.url FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1 AND s.private_dns = 0 AND st.headers IS NOT NULL AND (st.score_checked_at IS NULL OR st.score_checked_at <= ?1)
        ORDER BY COALESCE(st.score_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const [{ metrics }, { metrics: email }] = await Promise.all([securityTxtCheck(site, env, { now }), emailAuthCheck(site)]);
  const requests = metrics.requests + email.requests;
  // Stored only when both records could be looked up; until then the last answer counts.
  const emailAuth = email.spf && email.dmarc ? JSON.stringify({ domain: email.domain, spf: email.spf, dmarc: email.dmarc, checked_at: now }) : null;
  await db
    .prepare('UPDATE site_state SET security_txt = COALESCE(?2, security_txt), email_auth = COALESCE(?4, email_auth), score_checked_at = ?3 WHERE site_id = ?1')
    .bind(site.id, metrics.security_txt, now, emailAuth)
    .run();

  const input = await loadScoreInput(db, Number(site.id), now);
  const score = input && computeScore(input);
  if (!score) return { requests, alerts: [] };

  const day = new Date(now).toISOString().slice(0, 10);
  const previous = await db.prepare('SELECT grade, rules_version FROM scores WHERE site_id = ?1 AND day < ?2 ORDER BY day DESC LIMIT 1').bind(site.id, day).first();
  await db
    .prepare(
      `INSERT INTO scores (site_id, day, grade, points, issues, checks, rules_version) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT (site_id, day) DO UPDATE SET grade = excluded.grade, points = excluded.points, issues = excluded.issues,
         checks = excluded.checks, rules_version = excluded.rules_version`,
    )
    .bind(site.id, day, score.grade, score.points, JSON.stringify(score.issues), JSON.stringify(score.checks), RULES_VERSION)
    .run();

  // A grade given by other rules says nothing about a change on the site.
  const from = previous && Number(previous.rules_version) === RULES_VERSION ? String(previous.grade) : null;
  const alerts = gradeDrop(from, score.grade) > 0
    ? [{
        dedupKey: `score_dropped:${site.id}:${day}`,
        type: /** @type {const} */ ('score_dropped'),
        siteId: site.id,
        payload: { from, to: score.grade, points: score.points, issues: score.issues.filter((i) => i.weight === 'critical' || i.weight === 'high').slice(0, 8) },
      }]
    : [];
  return { requests, alerts };
}
