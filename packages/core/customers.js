/**
 * Customers of the status page and what they may see.
 *
 * A customer is identified by the email address that Cloudflare Access puts in
 * its signed JWT. The address itself is never stored: only its SHA-256 hash, to
 * look the customer up, and a masked hint (a***@example.com) for the dashboard.
 */

/** Share flags and their defaults. The site's name and status are always shown. */
export const SHARE_DEFAULTS = Object.freeze({
  uptime: true,
  response: true,
  incidents: true,
  ssl: true,
  domain: true,
  grade: false,
  findings: false,
  report: false,
});
export const SHARE_KEYS = /** @type {(keyof typeof SHARE_DEFAULTS)[]} */ (Object.keys(SHARE_DEFAULTS));

const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
/** Sites one customer can be given, which also bounds the status page's work. */
export const MAX_SITES_PER_CUSTOMER = 20;

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/**
 * Hex SHA-256 of the normalized address.
 * @param {string} email  normalized with normalizeEmail()
 */
export async function hashEmail(email) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * a***@example.com: the first character of the local part and the domain.
 * @param {string} email  normalized
 */
export function maskEmail(email) {
  const at = email.lastIndexOf('@');
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

/**
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: { label: string, email: string, site_ids: number[] } } | { ok: false, errors: Record<string, string> }}
 */
export function validateCustomerInput(body) {
  /** @type {Record<string, string>} */
  const errors = {};
  const label = typeof body.label === 'string' ? body.label.trim() : '';
  if (!label) errors.label = 'required';
  else if (label.length > 100) errors.label = 'too_long';
  const email = normalizeEmail(body.email);
  if (!email) errors.email = 'invalid_email';
  const siteIds = validateSiteIds(body.site_ids ?? []);
  if (!siteIds) errors.site_ids = 'invalid';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { label, email: /** @type {string} */ (email), site_ids: /** @type {number[]} */ (siteIds) } };
}

/**
 * @param {unknown} value
 * @returns {number[] | null}
 */
export function validateSiteIds(value) {
  if (!Array.isArray(value) || value.length > MAX_SITES_PER_CUSTOMER) return null;
  if (!value.every((id) => Number.isInteger(id) && id > 0)) return null;
  return [...new Set(value)];
}

/**
 * @param {Record<string, unknown>} body
 * @returns {{ ok: true, value: Partial<Record<keyof typeof SHARE_DEFAULTS, boolean>> } | { ok: false }}
 */
export function validateShareInput(body) {
  /** @type {Partial<Record<keyof typeof SHARE_DEFAULTS, boolean>>} */
  const value = {};
  for (const [key, v] of Object.entries(body)) {
    if (!SHARE_KEYS.includes(/** @type {any} */ (key)) || typeof v !== 'boolean') return { ok: false };
    value[/** @type {keyof typeof SHARE_DEFAULTS} */ (key)] = v;
  }
  return { ok: true, value };
}

/**
 * @param {D1Database} db
 */
export async function listCustomers(db) {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.label, c.email_hint, c.created_at,
              (SELECT json_group_array(sc.site_id) FROM site_customers sc WHERE sc.customer_id = c.id) AS site_ids
         FROM customers c ORDER BY c.label COLLATE NOCASE, c.id`,
    )
    .all();
  return results.map(toApiCustomer);
}

/** @param {Record<string, any>} r */
function toApiCustomer(r) {
  let siteIds = [];
  try {
    siteIds = JSON.parse(r.site_ids ?? '[]');
  } catch {
    siteIds = [];
  }
  return { id: r.id, label: r.label, email_hint: r.email_hint, site_ids: siteIds.sort((a, b) => a - b) };
}

/**
 * @param {D1Database} db
 * @param {{ label: string, email: string, site_ids: number[] }} input
 * @param {number} now
 * @returns {Promise<{ ok: true, customer: object } | { ok: false, error: 'duplicate' | 'unknown_site' }>}
 */
export async function createCustomer(db, input, now) {
  const hash = await hashEmail(input.email);
  if (await db.prepare('SELECT id FROM customers WHERE email_hash = ?1').bind(hash).first()) return { ok: false, error: 'duplicate' };
  if (!(await sitesExist(db, input.site_ids))) return { ok: false, error: 'unknown_site' };
  const row = await db
    .prepare('INSERT INTO customers (label, email_hash, email_hint, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING id')
    .bind(input.label, hash, maskEmail(input.email), now)
    .first();
  const id = Number(row?.id);
  await replaceSites(db, id, input.site_ids);
  return { ok: true, customer: { id, label: input.label, email_hint: maskEmail(input.email), site_ids: [...input.site_ids].sort((a, b) => a - b) } };
}

/**
 * Replaces the sites a customer can see.
 * @param {D1Database} db
 * @param {number} id
 * @param {number[]} siteIds  validated
 * @returns {Promise<'ok' | 'not_found' | 'unknown_site'>}
 */
export async function setCustomerSites(db, id, siteIds) {
  if (!(await db.prepare('SELECT id FROM customers WHERE id = ?1').bind(id).first())) return 'not_found';
  if (!(await sitesExist(db, siteIds))) return 'unknown_site';
  await replaceSites(db, id, siteIds);
  return 'ok';
}

/**
 * @param {D1Database} db
 * @param {number} id
 * @param {number[]} siteIds
 */
async function replaceSites(db, id, siteIds) {
  await db.batch([
    db.prepare('DELETE FROM site_customers WHERE customer_id = ?1').bind(id),
    ...siteIds.map((siteId) => db.prepare('INSERT INTO site_customers (customer_id, site_id) VALUES (?1, ?2)').bind(id, siteId)),
  ]);
}

/**
 * @param {D1Database} db
 * @param {number[]} siteIds
 */
async function sitesExist(db, siteIds) {
  if (siteIds.length === 0) return true;
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM sites WHERE id IN (${siteIds.map((_, i) => `?${i + 1}`).join(', ')})`)
    .bind(...siteIds)
    .first();
  return Number(row?.n) === siteIds.length;
}

/**
 * @param {D1Database} db
 * @param {number} id
 */
export async function deleteCustomer(db, id) {
  const result = await db.prepare('DELETE FROM customers WHERE id = ?1').bind(id).run();
  return result.meta.changes > 0;
}

/**
 * @param {D1Database} db
 * @param {number} siteId
 * @returns {Promise<Record<keyof typeof SHARE_DEFAULTS, boolean>>}
 */
export async function getShare(db, siteId) {
  const row = await db.prepare('SELECT * FROM site_share WHERE site_id = ?1').bind(siteId).first();
  return shareFromRow(row);
}

/**
 * @param {Record<string, any> | null | undefined} row  a site_share row, or columns prefixed share_
 * @param {string} [prefix]
 */
export function shareFromRow(row, prefix = '') {
  /** @type {Record<string, boolean>} */
  const share = {};
  for (const key of SHARE_KEYS) {
    const v = row?.[prefix + key];
    share[key] = v == null ? SHARE_DEFAULTS[key] : Number(v) === 1;
  }
  return /** @type {Record<keyof typeof SHARE_DEFAULTS, boolean>} */ (share);
}

/**
 * Updates some share flags of a site; the others keep their value.
 * @param {D1Database} db
 * @param {number} siteId
 * @param {Partial<Record<keyof typeof SHARE_DEFAULTS, boolean>>} changes  validated
 * @returns {Promise<Record<keyof typeof SHARE_DEFAULTS, boolean> | null>}  null when the site does not exist
 */
export async function setShare(db, siteId, changes) {
  if (!(await db.prepare('SELECT id FROM sites WHERE id = ?1').bind(siteId).first())) return null;
  const share = { ...(await getShare(db, siteId)), ...changes };
  await db
    .prepare(
      `INSERT INTO site_share (site_id, ${SHARE_KEYS.join(', ')}) VALUES (?1, ${SHARE_KEYS.map((_, i) => `?${i + 2}`).join(', ')})
       ON CONFLICT (site_id) DO UPDATE SET ${SHARE_KEYS.map((k) => `${k} = excluded.${k}`).join(', ')}`,
    )
    .bind(siteId, ...SHARE_KEYS.map((k) => (share[k] ? 1 : 0)))
    .run();
  return share;
}

/**
 * The customer behind a verified Access email, or null.
 * @param {D1Database} db
 * @param {string | null} email
 * @returns {Promise<{ id: number, label: string } | null>}
 */
export async function findCustomer(db, email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;
  const row = await db.prepare('SELECT id, label FROM customers WHERE email_hash = ?1').bind(await hashEmail(normalized)).first();
  return row ? { id: Number(row.id), label: String(row.label) } : null;
}
