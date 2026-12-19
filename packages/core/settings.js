/**
 * Editable settings. Only keys listed here can be read or changed from the
 * dashboard.
 */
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
