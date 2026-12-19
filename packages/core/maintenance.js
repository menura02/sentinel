/**
 * Scheduled maintenance windows.
 *
 * A window belongs to one site, or to every site when site_id is null. While a
 * window is open the site is still checked and incidents are still recorded,
 * but its alerts are held back at send time, exactly as in manual maintenance
 * mode. A window runs once, or repeats every day or every week; the repeat is
 * a fixed period counted from the first start.
 */

export const DAY = 24 * 60 * 60 * 1000;
export const REPEATS = /** @type {const} */ ({ none: 0, daily: DAY, weekly: 7 * DAY });
const MAX_ONCE = 30 * DAY;

/**
 * An SQL expression that is 1 when a maintenance window covering the site is
 * open at the given time. `site` is the alias of the sites table and `now` the
 * bound parameter holding the time, such as `?1`.
 * @param {string} site
 * @param {string} now
 */
export function windowOpenSql(site, now) {
  return `EXISTS (SELECT 1 FROM maintenance_windows mw
                   WHERE (mw.site_id = ${site}.id OR mw.site_id IS NULL)
                     AND ${now} >= mw.starts_at
                     AND CASE WHEN mw.repeat_ms = 0 THEN ${now} < mw.ends_at
                              ELSE (${now} - mw.starts_at) % mw.repeat_ms < mw.ends_at - mw.starts_at END)`;
}

/**
 * The occurrence of a window that is open at `now`, or the next one to open,
 * or null when a one-off window has ended.
 * @param {{ starts_at: number, ends_at: number, repeat_ms: number }} w
 * @param {number} now
 * @returns {{ start: number, end: number, open: boolean } | null}
 */
export function currentOccurrence(w, now) {
  const length = w.ends_at - w.starts_at;
  if (now < w.starts_at) return { start: w.starts_at, end: w.ends_at, open: false };
  if (!w.repeat_ms) return now < w.ends_at ? { start: w.starts_at, end: w.ends_at, open: true } : null;
  const start = w.starts_at + Math.floor((now - w.starts_at) / w.repeat_ms) * w.repeat_ms;
  if (now < start + length) return { start, end: start + length, open: true };
  return { start: start + w.repeat_ms, end: start + w.repeat_ms + length, open: false };
}

/**
 * @param {Record<string, unknown>} body
 * @param {number} now
 * @returns {{ ok: true, value: { site_id: number | null, starts_at: number, ends_at: number, repeat_ms: number, note: string | null } }
 *   | { ok: false, errors: Record<string, string> }}
 */
export function validateWindowInput(body, now) {
  /** @type {Record<string, string>} */
  const errors = {};
  const siteId = body.site_id == null ? null : Number(body.site_id);
  if (siteId !== null && !(Number.isInteger(siteId) && siteId > 0)) errors.site_id = 'invalid';

  const startsAt = Number(body.starts_at);
  const endsAt = Number(body.ends_at);
  if (!Number.isSafeInteger(startsAt) || startsAt <= 0) errors.starts_at = 'required';
  if (!Number.isSafeInteger(endsAt) || endsAt <= 0) errors.ends_at = 'required';

  const repeat = body.repeat ?? 'none';
  const repeatMs = typeof repeat === 'string' && Object.hasOwn(REPEATS, repeat) ? REPEATS[/** @type {keyof typeof REPEATS} */ (repeat)] : null;
  if (repeatMs === null) errors.repeat = 'invalid';

  if (!errors.starts_at && !errors.ends_at) {
    const length = endsAt - startsAt;
    if (length <= 0) errors.ends_at = 'before_start';
    else if (repeatMs && length >= repeatMs) errors.ends_at = repeatMs === DAY ? 'too_long_daily' : 'too_long_weekly';
    else if (!repeatMs && length > MAX_ONCE) errors.ends_at = 'too_long';
    else if (!repeatMs && endsAt <= now) errors.ends_at = 'in_past';
  }

  let note = null;
  if (body.note != null) {
    if (typeof body.note !== 'string') errors.note = 'invalid';
    else if (body.note.trim().length > 200) errors.note = 'too_long';
    else note = body.note.trim() || null;
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { site_id: siteId, starts_at: startsAt, ends_at: endsAt, repeat_ms: /** @type {number} */ (repeatMs), note } };
}

/**
 * @param {Record<string, any>} row
 * @param {number} now
 */
function toApi(row, now) {
  const occurrence = currentOccurrence(row, now);
  return {
    id: row.id,
    site_id: row.site_id ?? null,
    site_name: row.site_name ?? null,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    repeat: row.repeat_ms === DAY ? 'daily' : row.repeat_ms === 7 * DAY ? 'weekly' : 'none',
    note: row.note ?? null,
    open: occurrence?.open ?? false,
    next_start: occurrence?.start ?? null,
    next_end: occurrence?.end ?? null,
    ended: occurrence === null,
  };
}

/**
 * All windows, open ones first, then by their next start.
 * @param {D1Database} db
 * @param {number} now
 */
export async function listWindows(db, now) {
  const { results } = await db
    .prepare(
      `SELECT w.*, s.name AS site_name FROM maintenance_windows w
         LEFT JOIN sites s ON s.id = w.site_id
        ORDER BY w.starts_at, w.id`,
    )
    .all();
  const order = (w) => (w.ended ? 2 : w.open ? 0 : 1);
  return results.map((r) => toApi(r, now)).sort((a, b) => order(a) - order(b) || (a.next_start ?? 0) - (b.next_start ?? 0) || a.id - b.id);
}

/**
 * @param {D1Database} db
 * @param {{ site_id: number | null, starts_at: number, ends_at: number, repeat_ms: number, note: string | null }} input
 * @param {number} now
 * @returns {Promise<ReturnType<typeof toApi> | null>}  null when the site does not exist
 */
export async function createWindow(db, input, now) {
  if (input.site_id !== null && !(await db.prepare('SELECT 1 FROM sites WHERE id = ?1').bind(input.site_id).first())) return null;
  const row = await db
    .prepare(
      `INSERT INTO maintenance_windows (site_id, starts_at, ends_at, repeat_ms, note, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id`,
    )
    .bind(input.site_id, input.starts_at, input.ends_at, input.repeat_ms, input.note, now)
    .first();
  const created = await db
    .prepare('SELECT w.*, s.name AS site_name FROM maintenance_windows w LEFT JOIN sites s ON s.id = w.site_id WHERE w.id = ?1')
    .bind(row?.id)
    .first();
  return toApi(/** @type {Record<string, any>} */ (created), now);
}

/**
 * @param {D1Database} db
 * @param {number} id
 */
export async function deleteWindow(db, id) {
  const result = await db.prepare('DELETE FROM maintenance_windows WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}

/**
 * Removes one-off windows that ended more than `keepDays` days ago.
 * @param {D1Database} db
 * @param {number} now
 * @param {number} [keepDays]
 */
export async function pruneWindows(db, now, keepDays = 30) {
  const result = await db.prepare('DELETE FROM maintenance_windows WHERE repeat_ms = 0 AND ends_at < ?1').bind(now - keepDays * DAY).run();
  return result.meta.changes;
}
