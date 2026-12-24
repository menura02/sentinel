/**
 * Editable settings. Only keys listed here can be read or changed from the
 * dashboard.
 */
import { DEFAULT_FAIL_CONFIRM, DEFAULT_RECOVER_CONFIRM } from './alerts/confirmation.js';
import { normalizeLanguage } from './alerts/messages.js';
import { DEFAULT_FIRST_MIN, DEFAULT_REPEAT_MIN } from './alerts/reminders.js';
import { DEFAULT_SLOW_CONFIRM, DEFAULT_SLOW_MS, slowThreshold } from './alerts/slow.js';
import { DEFAULT_RETENTION_DAYS, getSettings, intSetting } from './db.js';
import { parseKeywords } from './security/seo-spam.js';

/**
 * @param {D1Database} db
 */
export async function getSpamKeywords(db) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'spam_keywords'").first();
  return parseKeywords(/** @type {any} */ (row?.value));
}

/**
 * @param {unknown} value  phrases, one per line
 * @returns {{ ok: true, value: string[] } | { ok: false, error: string }}
 */
export function validateSpamKeywords(value) {
  if (typeof value !== 'string' || value.length > 10_000) return { ok: false, error: 'invalid_keywords' };
  const lines = value.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 200 || lines.some((l) => l.length > 100)) return { ok: false, error: 'invalid_keywords' };
  return { ok: true, value: parseKeywords(value) };
}

/**
 * @param {D1Database} db
 * @param {string[]} keywords
 */
export async function setSpamKeywords(db, keywords) {
  await db
    .prepare("INSERT INTO settings (key, value) VALUES ('spam_keywords', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
    .bind(keywords.join('\n'))
    .run();
}

/**
 * Settings with a form in the dashboard: the default and the allowed
 * range. A `slow_threshold_ms` of 0 switches the alert off; its
 * maximum stays below the 10 second time limit of a check. Check rows are kept
 * for at least the 30 days that charts and exports cover.
 */
export const ALERT_SETTINGS = /** @type {const} */ ({
  fail_confirm_count: { fallback: DEFAULT_FAIL_CONFIRM, min: 1, max: 10 },
  recover_confirm_count: { fallback: DEFAULT_RECOVER_CONFIRM, min: 1, max: 10 },
  reminder_first_min: { fallback: DEFAULT_FIRST_MIN, min: 5, max: 1440 },
  reminder_repeat_min: { fallback: DEFAULT_REPEAT_MIN, min: 15, max: 10080 },
  slow_threshold_ms: { fallback: DEFAULT_SLOW_MS, min: 0, max: 9500 },
  slow_confirm_count: { fallback: DEFAULT_SLOW_CONFIRM, min: 1, max: 10 },
  checks_retention_days: { fallback: DEFAULT_RETENTION_DAYS, min: 30, max: 365 },
});

/** @param {D1Database} db */
export async function getAlertSettings(db) {
  const settings = await getSettings(db);
  /** @type {Record<string, string | number>} */
  const values = { language: normalizeLanguage(settings.language) };
  for (const [key, { fallback }] of Object.entries(ALERT_SETTINGS)) values[key] = intSetting(settings, key, fallback);
  values.slow_threshold_ms = slowThreshold(settings);
  return values;
}

/**
 * @param {any} body
 * @returns {{ ok: true, value: Record<string, string> } | { ok: false, errors: Record<string, string> } | null}
 *   null when the body holds none of the settings
 */
export function validateAlertSettings(body) {
  if (!body || typeof body !== 'object') return null;
  /** @type {Record<string, string>} */
  const value = {};
  /** @type {Record<string, string>} */
  const errors = {};
  if (Object.hasOwn(body, 'language')) {
    if (body.language === 'tr' || body.language === 'en') value.language = body.language;
    else errors.language = 'invalid';
  }
  for (const [key, { min, max }] of Object.entries(ALERT_SETTINGS)) {
    if (!Object.hasOwn(body, key)) continue;
    const n = body[key];
    if (Number.isInteger(n) && n >= min && n <= max) value[key] = String(n);
    else errors[key] = 'out_of_range';
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return Object.keys(value).length > 0 ? { ok: true, value } : null;
}

/**
 * @param {D1Database} db
 * @param {Record<string, string>} values
 */
export async function setAlertSettings(db, values) {
  const save = db.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  await db.batch(Object.entries(values).map(([key, value]) => save.bind(key, value)));
}
