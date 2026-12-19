/**
 * Lookalike domain watch. Variants are created when a site is first seen (and
 * again when its domain changes); each tick looks up a few variants that are
 * due, so every variant is checked about once a week. The first lookup of a
 * variant only records it; a variant that becomes registered later alerts.
 */
import { registeredDomain } from './security/ct.js';
import { isRegistered, variants } from './security/lookalike.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_PER_TICK = 10;

/**
 * Creates the variant list for one site that has none or whose domain changed.
 * @param {D1Database} db
 */
async function prepareVariants(db) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.url, (SELECT l.base FROM lookalikes l WHERE l.site_id = s.id LIMIT 1) AS base
         FROM sites s WHERE s.active = 1 ORDER BY s.id`,
    )
    .all();
  for (const row of results) {
    const domain = registeredDomain(String(row.url));
    if (!domain || row.base === domain) continue;
    const insert = db.prepare('INSERT INTO lookalikes (site_id, base, domain) VALUES (?1, ?2, ?3) ON CONFLICT DO NOTHING');
    await db.batch([
      db.prepare('DELETE FROM lookalikes WHERE site_id = ?1').bind(row.id),
      ...variants(domain).map((v) => insert.bind(row.id, domain, v)),
    ]);
    return; // one site per tick
  }
}

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: import('./alerts/outbox.js').Alert[] }>}
 */
export async function runLookalikeJob(env, now, budget) {
  const limit = Math.min(MAX_PER_TICK, budget);
  if (limit < 1) return { requests: 0, alerts: [] };
  const db = env.DB;
  await prepareVariants(db);

  const { results } = await db
    .prepare(
      `SELECT l.site_id, l.domain, l.status FROM lookalikes l JOIN sites s ON s.id = l.site_id
        WHERE s.active = 1 AND (l.checked_at IS NULL OR l.checked_at <= ?1)
        ORDER BY COALESCE(l.checked_at, 0), l.site_id, l.domain
        LIMIT ?2`,
    )
    .bind(now - WEEK, limit)
    .all();

  let requests = 0;
  /** @type {Map<number, string[]>} */
  const fresh = new Map();
  const statements = [];
  for (const row of results) {
    requests++;
    const registered = await isRegistered(String(row.domain));
    const siteId = Number(row.site_id);
    const key = [siteId, row.domain];
    if (registered === null) {
      statements.push(db.prepare('UPDATE lookalikes SET checked_at = ?3 WHERE site_id = ?1 AND domain = ?2').bind(...key, now - WEEK + 6 * 60 * 60 * 1000));
      continue;
    }
    let status = row.status;
    if (!registered) status = 'free';
    else if (row.status === 'unknown') status = 'registered';
    else if (row.status === 'free') {
      status = 'new';
      fresh.set(siteId, [...(fresh.get(siteId) ?? []), String(row.domain)]);
    }
    statements.push(
      db
        .prepare('UPDATE lookalikes SET status = ?3, checked_at = ?4, registered_at = CASE WHEN ?3 = \'new\' AND registered_at IS NULL THEN ?4 ELSE registered_at END WHERE site_id = ?1 AND domain = ?2')
        .bind(...key, status, now),
    );
  }
  if (statements.length) await db.batch(statements);

  const alerts = [...fresh].map(([siteId, domains]) => ({
    dedupKey: `lookalike:${siteId}:${now}`,
    type: /** @type {const} */ ('lookalike'),
    siteId,
    payload: { domains },
  }));
  return { requests, alerts };
}
