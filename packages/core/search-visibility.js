/**
 * Daily search visibility job: one site per tick. The first check only records
 * the state, because a staging site may be hidden on purpose; after that, a
 * new reason alerts once, and once more when it is gone.
 */
import { closeIncident, openIncident, resolvedAlert } from './alerts/security-incidents.js';
import { check as searchCheck, REASONS, REQUESTS } from './checks/search-visibility.js';

const DAY = 24 * 60 * 60 * 1000;

/**
 * The stored reasons, or null when the site was never checked.
 * @param {unknown} json
 * @returns {string[] | null}
 */
export function parseReasons(json) {
  try {
    const list = typeof json === 'string' ? JSON.parse(json) : null;
    return Array.isArray(list) ? REASONS.filter((r) => list.includes(r)) : null;
  } catch {
    return null;
  }
}

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runSearchVisibilityJob(env, now, budget) {
  if (budget < REQUESTS) return { requests: 0, alerts: [] };
  const site = await env.DB
    .prepare(
      `SELECT s.id, s.url, st.search_blocked FROM sites s JOIN site_state st ON st.site_id = s.id
        WHERE s.active = 1 AND s.private_dns = 0 AND (st.search_checked_at IS NULL OR st.search_checked_at <= ?1)
        ORDER BY COALESCE(st.search_checked_at, 0), s.id
        LIMIT 1`,
    )
    .bind(now - DAY)
    .first();
  if (!site) return { requests: 0, alerts: [] };

  const { metrics } = await searchCheck(/** @type {{ url: string }} */ (site), env);
  const previous = parseReasons(site.search_blocked);
  const known = REASONS.some((r) => metrics.reasons[r] !== null);
  // What could not be read this time keeps its last known state.
  const current = REASONS.filter((r) => metrics.reasons[r] ?? previous?.includes(r));
  const fresh = previous === null ? [] : current.filter((r) => !previous.includes(r));
  const gone = (previous ?? []).filter((r) => !current.includes(/** @type {any} */ (r)));
  const siteId = Number(site.id);
  const [, ...closed] = await env.DB.batch([
    env.DB.prepare('UPDATE site_state SET search_checked_at = ?2, search_blocked = COALESCE(?3, search_blocked) WHERE site_id = ?1')
      .bind(siteId, now, known ? JSON.stringify(current) : null),
    ...gone.map((r) => closeIncident(env.DB, siteId, 'search_blocked', r, now)),
    ...fresh.map((r) => openIncident(env.DB, siteId, 'search_blocked', r, now)),
  ]);

  const alerts = fresh.length
    ? [{ dedupKey: `search_blocked:${siteId}:${now}`, type: /** @type {const} */ ('search_blocked'), siteId, payload: /** @type {any} */ ({ reasons: fresh }) }]
    : [];
  // A reason that was there from the first check never opened an incident, so its end is not reported.
  const resolved = gone.filter((_, i) => closed[i].results.length > 0).map((subject) => ({ kind: 'search_blocked', subject }));
  return { requests: metrics.requests, alerts: [...alerts, ...resolvedAlert(siteId, resolved, `search_blocked:${now}`)] };
}
