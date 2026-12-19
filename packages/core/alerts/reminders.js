/**
 * "Still down" reminders.
 *
 * While a down incident stays open, a reminder is due `reminder_first_min`
 * minutes after the incident opened (default 30), then every
 * `reminder_repeat_min` minutes (default 120). A missed alert at night is then
 * caught by the next one. Paused sites get no reminders.
 */

export const DEFAULT_FIRST_MIN = 30;
export const DEFAULT_REPEAT_MIN = 120;

/**
 * @typedef {object} Reminder
 * @property {number} incidentId
 * @property {number} siteId
 * @property {number} openedAt       epoch ms when the incident opened
 * @property {number} reminderCount  1 for the first reminder, 2 for the second, …
 */

/**
 * Finds the open down incidents whose reminder is due and marks them as reminded,
 * in one statement, so a reminder is claimed exactly once even if two ticks overlap.
 * Intervals come from settings; missing or invalid values fall back to the defaults.
 * @param {D1Database} db
 * @param {number} now  epoch ms
 * @returns {Promise<Reminder[]>}
 */
export async function claimDueReminders(db, now) {
  const { results } = await db
    .prepare(
      `WITH cfg AS (
         SELECT
           COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_first_min'  AND CAST(value AS INTEGER) > 0), ?2) AS first_min,
           COALESCE((SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'reminder_repeat_min' AND CAST(value AS INTEGER) > 0), ?3) AS repeat_min
       )
       UPDATE incidents
          SET last_reminder_at = ?1,
              reminder_count   = reminder_count + 1
        WHERE kind = 'down'
          AND closed_at IS NULL
          AND site_id IN (SELECT id FROM sites WHERE active = 1)
          AND (
                (last_reminder_at IS NULL AND opened_at        <= ?1 - (SELECT first_min  FROM cfg) * 60000)
             OR (last_reminder_at IS NOT NULL AND last_reminder_at <= ?1 - (SELECT repeat_min FROM cfg) * 60000)
          )
       RETURNING id, site_id, opened_at, reminder_count`,
    )
    .bind(now, DEFAULT_FIRST_MIN, DEFAULT_REPEAT_MIN)
    .all();
  return results.map((r) => ({
    incidentId: Number(r.id),
    siteId: Number(r.site_id),
    openedAt: Number(r.opened_at),
    reminderCount: Number(r.reminder_count),
  }));
}
