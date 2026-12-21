/**
 * Daily security grade job: checks security.txt for one site per tick, then
 * grades the site from what the other checks stored, saves the day's grade
 * and alerts when it falls by one letter or more.
 */
import { check as securityTxtCheck, REQUESTS } from './security/securitytxt.js';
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
 * @returns {Promise<import('./security/score.js').ScoreInput | null>}
 */
export async function loadScoreInput(db, siteId) {
  const [state, scripts, certs, findings, emailDns, scriptFiles] = await db.batch([
    db.prepare(
      `SELECT s.url, st.headers, st.cookies, st.version_leaks, st.https_redirect_ok, st.security_txt
         FROM sites s JOIN site_state st ON st.site_id = s.id WHERE s.id = ?1`,
    ).bind(siteId),
    db.prepare("SELECT COUNT(*) AS n FROM script_baseline WHERE site_id = ?1 AND status = 'pending'").bind(siteId),
    db.prepare("SELECT COUNT(*) AS n FROM cert_baseline WHERE site_id = ?1 AND status = 'pending'").bind(siteId),
    db.prepare('SELECT kind, severity, subject FROM findings WHERE site_id = ?1 AND resolved_at IS NULL ORDER BY kind, subject').bind(siteId),
    db.prepare("SELECT metrics FROM integrations WHERE site_id = ?1 AND type = 'email_dns' AND enabled = 1 AND status IN ('ok', 'warn') ORDER BY id LIMIT 1").bind(siteId),
    db.prepare("SELECT COUNT(*) AS n FROM script_files WHERE site_id = ?1 AND status = 'changed'").bind(siteId),
  ]);
  const st = state.results[0];
  if (!st) return null;
  const dns = emailDns.results[0] ? parse(emailDns.results[0].metrics) : null;
  return {
    url: String(st.url),
    headers: parse(st.headers),
    cookies: parse(st.cookies),
    version_leaks: parse(st.version_leaks),
    https_redirect_ok: st.https_redirect_ok == null ? null : Number(st.https_redirect_ok),
    scripts_pending: Number(scripts.results[0]?.n ?? 0),
    scripts_changed: Number(scriptFiles.results[0]?.n ?? 0),
    certs_pending: Number(certs.results[0]?.n ?? 0),
    findings: /** @type {any} */ (findings.results),
    dmarc_policy: dns ? (dns.dmarc_policy ?? null) : undefined,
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
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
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

  const { metrics } = await securityTxtCheck(site, env, { now });
  await db
    .prepare('UPDATE site_state SET security_txt = COALESCE(?2, security_txt), score_checked_at = ?3 WHERE site_id = ?1')
    .bind(site.id, metrics.security_txt, now)
    .run();

  const input = await loadScoreInput(db, site.id);
  const score = input && computeScore(input);
  if (!score) return { requests: metrics.requests, alerts: [] };

  const day = new Date(now).toISOString().slice(0, 10);
  const previous = await db.prepare('SELECT grade FROM scores WHERE site_id = ?1 AND day < ?2 ORDER BY day DESC LIMIT 1').bind(site.id, day).first();
  await db
    .prepare(
      `INSERT INTO scores (site_id, day, grade, points, issues) VALUES (?1, ?2, ?3, ?4, ?5)
       ON CONFLICT (site_id, day) DO UPDATE SET grade = excluded.grade, points = excluded.points, issues = excluded.issues`,
    )
    .bind(site.id, day, score.grade, score.points, JSON.stringify(score.issues))
    .run();

  const from = previous ? String(previous.grade) : null;
  const alerts = gradeDrop(from, score.grade) > 0
    ? [{
        dedupKey: `score_dropped:${site.id}:${day}`,
        type: /** @type {const} */ ('score_dropped'),
        siteId: site.id,
        payload: { from, to: score.grade, points: score.points, issues: score.issues.filter((i) => i.weight === 'critical' || i.weight === 'high').slice(0, 8) },
      }]
    : [];
  return { requests: metrics.requests, alerts };
}
