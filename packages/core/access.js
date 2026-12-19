/**
 * Verifies the Cloudflare Access JWT sent with every dashboard API request
 * (header Cf-Access-Jwt-Assertion). The API checks it itself, so it stays closed
 * even if the Access application is misconfigured.
 *
 * Checks: RS256 signature against the team's published keys, audience (ACCESS_AUD),
 * issuer (ACCESS_TEAM_DOMAIN), expiry and not-before.
 */

const KEY_CACHE_MS = 60 * 60 * 1000;
/** Tolerated clock difference, in seconds. */
const LEEWAY_S = 60;

/** @type {{ url: string, fetchedAt: number, keys: Map<string, CryptoKey> } | null} */
let cache = null;

/** Clears the key cache (for tests). */
export function resetKeyCache() {
  cache = null;
}

/**
 * @param {Request} request
 * @param {{ ACCESS_TEAM_DOMAIN?: string, ACCESS_AUD?: string }} env
 * @param {number} [now]  epoch ms
 * @param {string} [audience]  the Access application's audience tag; the dashboard's (ACCESS_AUD) by default
 * @returns {Promise<{ ok: true, email: string | null, client_id: string | null } | { ok: false, error: string }>}
 *   client_id: the Client ID of the Access service token that signed in, for API clients
 */
export async function verifyAccess(request, env, now = Date.now(), audience = env.ACCESS_AUD) {
  const team = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const aud = (audience ?? '').trim();
  if (!team || !aud) return { ok: false, error: 'access_not_configured' };

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return { ok: false, error: 'missing_token' };

  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, error: 'malformed_token' };
  let header;
  let payload;
  try {
    header = JSON.parse(decodeText(parts[0]));
    payload = JSON.parse(decodeText(parts[1]));
  } catch {
    return { ok: false, error: 'malformed_token' };
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return { ok: false, error: 'bad_algorithm' };

  const key = await getKey(team, header.kid, now);
  if (!key) return { ok: false, error: 'unknown_key' };
  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      base64UrlDecode(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: 'bad_signature' };

  const nowS = Math.floor(now / 1000);
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(aud)) return { ok: false, error: 'bad_audience' };
  if (payload.iss !== team) return { ok: false, error: 'bad_issuer' };
  if (typeof payload.exp !== 'number' || payload.exp + LEEWAY_S < nowS) return { ok: false, error: 'expired' };
  if (typeof payload.nbf === 'number' && payload.nbf - LEEWAY_S > nowS) return { ok: false, error: 'not_yet_valid' };

  const email = typeof payload.email === 'string' && payload.email ? payload.email : null;
  // Service tokens carry no email; common_name holds the token's Client ID.
  const clientId = !email && typeof payload.common_name === 'string' && payload.common_name ? payload.common_name : null;
  return { ok: true, email, client_id: clientId };
}

/**
 * @param {string | undefined} value  e.g. "https://team.cloudflareaccess.com" or "team.cloudflareaccess.com"
 */
function normalizeTeamDomain(value) {
  const v = (value ?? '').trim().replace(/\/+$/, '');
  if (!v) return null;
  return v.startsWith('https://') ? v : `https://${v}`;
}

/**
 * @param {string} team
 * @param {string} kid
 * @param {number} now
 */
async function getKey(team, kid, now) {
  const url = `${team}/cdn-cgi/access/certs`;
  const fresh = cache && cache.url === url && now - cache.fetchedAt < KEY_CACHE_MS;
  if (!fresh || !cache.keys.has(kid)) {
    // Refetch on a miss too, so a key rotation is picked up at once.
    const keys = await fetchKeys(url);
    if (keys) cache = { url, fetchedAt: now, keys };
  }
  return cache && cache.url === url ? (cache.keys.get(kid) ?? null) : null;
}

/** @param {string} url */
async function fetchKeys(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return null;
    const body = await response.json();
    const keys = new Map();
    for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
      if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      const key = await crypto.subtle.importKey(
        'jwk',
        { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      keys.set(jwk.kid, key);
    }
    return keys;
  } catch {
    return null;
  }
}

/** @param {string} input */
function base64UrlDecode(input) {
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** @param {string} input */
function decodeText(input) {
  return new TextDecoder().decode(base64UrlDecode(input));
}
