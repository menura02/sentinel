/**
 * Team roles for the dashboard API.
 *
 * Everyone Cloudflare Access lets in is an admin until the PANEL_ADMINS secret
 * is set. Once it is, only the identities it lists are admins and everyone
 * else is a viewer, who may read but not change anything. PANEL_ADMINS lists
 * email addresses and Access service token Client IDs, separated by commas,
 * spaces or new lines. It is a secret because it holds email addresses, and
 * no API response repeats it or a caller's email.
 */

/** @typedef {'admin' | 'viewer'} Role */

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * @param {unknown} value
 * @returns {Set<string> | null}  null when no admin list is set
 */
export function parseAdmins(value) {
  if (typeof value !== 'string') return null;
  const entries = value.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  return entries.length ? new Set(entries) : null;
}

/**
 * @param {{ email: string | null, client_id: string | null }} identity  from verifyAccess
 * @param {Record<string, any>} env
 * @returns {{ role: Role, kind: 'user' | 'service' }}
 */
export function roleFor(identity, env) {
  const kind = identity.email ? 'user' : 'service';
  const admins = parseAdmins(env.PANEL_ADMINS);
  if (!admins) return { role: 'admin', kind };
  const id = (identity.email ?? identity.client_id ?? '').toLowerCase();
  return { role: id && admins.has(id) ? 'admin' : 'viewer', kind };
}

/**
 * Whether a role may make a request with this method.
 * @param {Role} role
 * @param {string} method
 */
export function allowed(role, method) {
  return role === 'admin' || READ_METHODS.has(method.toUpperCase());
}
