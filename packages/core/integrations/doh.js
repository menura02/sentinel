/**
 * DNS lookups over HTTPS (Cloudflare's JSON API), for integrations that read
 * DNS records. One lookup is one outbound request.
 */

const ENDPOINT = 'https://cloudflare-dns.com/dns-query';
const TIMEOUT_MS = 8_000;
export const RR = { A: 1, NS: 2, CNAME: 5, MX: 15, TXT: 16, AAAA: 28 };

/**
 * @param {string} name
 * @param {keyof typeof RR} type
 * @returns {Promise<{ ok: true, answers: { type: number, data: string }[], nxdomain: boolean } | { ok: false, error: string }>}
 */
export async function resolve(name, type) {
  const url = `${ENDPOINT}?name=${encodeURIComponent(name)}&type=${type}`;
  let response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, error: 'dns_unavailable' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: 'dns_unavailable' };
  }
  let data;
  try {
    data = await response.json();
  } catch {
    return { ok: false, error: 'dns_unreadable' };
  }
  // RCODE 0 = NOERROR, 3 = NXDOMAIN; anything else is a resolver failure.
  if (data.Status !== 0 && data.Status !== 3) return { ok: false, error: 'dns_error' };
  const answers = Array.isArray(data.Answer) ? data.Answer.filter((a) => a && typeof a.data === 'string').map((a) => ({ type: Number(a.type), data: a.data })) : [];
  return { ok: true, answers, nxdomain: data.Status === 3 };
}

/**
 * TXT strings of the given name, with the quoting of DNS JSON answers removed
 * and split strings joined.
 * @param {{ type: number, data: string }[]} answers
 */
export function txtValues(answers) {
  return answers
    .filter((a) => a.type === RR.TXT)
    .map((a) => {
      const parts = a.data.match(/"((?:[^"\\]|\\.)*)"/g);
      return parts ? parts.map((p) => p.slice(1, -1).replace(/\\(.)/g, '$1')).join('') : a.data;
    });
}

/**
 * Accepts a bare domain name such as example.com (no scheme, path or port).
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeDomain(value) {
  if (typeof value !== 'string') return null;
  const d = value.trim().toLowerCase().replace(/\.$/, '');
  if (d.length > 253 || !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(d)) return null;
  return d;
}
