/**
 * Screenshot on failure through Cloudflare Browser Run (Browser Rendering)
 * quick actions. Turned on by two worker secrets, CF_ACCOUNT_ID and
 * CF_BROWSER_TOKEN (an API token with the Browser Run edit permission).
 *
 * The free plan allows 10 browser minutes a day and one quick action every
 * 10 seconds, so the job takes at most one screenshot per tick, only for
 * "down" incidents opened in the last 15 minutes, and at most DAILY_LIMIT a
 * day. Images are JPEGs of the first screen, kept for 30 days.
 */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
export const DAILY_LIMIT = 40;
const RECENT_MS = 15 * MINUTE;
const RETENTION_MS = 30 * DAY;
const MAX_BYTES = 1_500_000;

/**
 * @param {string} accountId
 * @param {string} token
 * @param {string} url
 * @returns {Promise<{ ok: true, contentType: string, image: ArrayBuffer } | { ok: false, error: string }>}
 */
export async function takeScreenshot(accountId, token, url) {
  let response;
  try {
    response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/browser-rendering/screenshot`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        viewport: { width: 1280, height: 800 },
        screenshotOptions: { type: 'jpeg', quality: 60 },
        gotoOptions: { waitUntil: 'load', timeout: 20_000 },
      }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    return { ok: false, error: 'screenshot_unavailable' };
  }
  const type = response.headers.get('Content-Type') ?? '';
  if (!response.ok || !type.startsWith('image/')) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: response.status === 401 || response.status === 403 ? 'screenshot_unauthorized' : response.status === 429 ? 'screenshot_limited' : 'screenshot_failed' };
  }
  const image = await response.arrayBuffer();
  if (image.byteLength === 0 || image.byteLength > MAX_BYTES) return { ok: false, error: 'screenshot_too_large' };
  return { ok: true, contentType: type.split(';')[0], image };
}

/**
 * @param {Record<string, any> & { DB: D1Database }} env
 * @param {number} now
 * @param {number} budget
 * @returns {Promise<{ requests: number, alerts: [] }>}
 */
export async function runScreenshotJob(env, now, budget) {
  if (budget < 1 || typeof env.CF_ACCOUNT_ID !== 'string' || typeof env.CF_BROWSER_TOKEN !== 'string' || !env.CF_ACCOUNT_ID || !env.CF_BROWSER_TOKEN) {
    return { requests: 0, alerts: [] };
  }
  const db = env.DB;
  const dayStart = Math.floor(now / DAY) * DAY;
  const [due, today] = await db.batch([
    db.prepare(
      `SELECT i.id, i.site_id, s.url FROM incidents i JOIN sites s ON s.id = i.site_id
        WHERE i.kind = 'down' AND i.closed_at IS NULL AND i.opened_at >= ?1
          AND s.private_dns = 0 AND COALESCE(i.cause, '') NOT IN ('private_address', 'blocked_address')
          AND NOT EXISTS (SELECT 1 FROM screenshots x WHERE x.incident_id = i.id)
        ORDER BY i.opened_at DESC LIMIT 1`,
    ).bind(now - RECENT_MS),
    db.prepare('SELECT COUNT(*) AS n FROM screenshots WHERE taken_at >= ?1').bind(dayStart),
  ]);
  const incident = due.results[0];
  if (!incident || Number(today.results[0]?.n ?? 0) >= DAILY_LIMIT) {
    await db.prepare('DELETE FROM screenshots WHERE taken_at < ?1').bind(now - RETENTION_MS).run();
    return { requests: 0, alerts: [] };
  }

  const shot = await takeScreenshot(env.CF_ACCOUNT_ID, env.CF_BROWSER_TOKEN, String(incident.url));
  await db
    .prepare('INSERT INTO screenshots (incident_id, site_id, taken_at, content_type, image, error) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT DO NOTHING')
    .bind(incident.id, incident.site_id, now, shot.ok ? shot.contentType : null, shot.ok ? shot.image : null, shot.ok ? null : shot.error)
    .run();
  return { requests: 1, alerts: [] };
}

/**
 * @param {D1Database} db
 * @param {number} incidentId
 * @returns {Promise<{ contentType: string, image: ArrayBuffer } | null>}
 */
export async function getScreenshot(db, incidentId) {
  const row = await db.prepare('SELECT content_type, image FROM screenshots WHERE incident_id = ?1 AND image IS NOT NULL').bind(incidentId).first();
  if (!row) return null;
  const image = row.image instanceof ArrayBuffer ? row.image : new Uint8Array(/** @type {any} */ (row.image)).buffer;
  return { contentType: String(row.content_type ?? 'image/jpeg'), image };
}
