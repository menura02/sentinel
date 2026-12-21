/**
 * Subdomain takeover check: resolves the subdomain over DNS-over-HTTPS and
 * follows its CNAME chain. When a CNAME points at a hosted service from the
 * fingerprint list, the subdomain is at risk if the service shows its "does
 * not exist" answer, or, for services matched by NXDOMAIN, if the CNAME target
 * no longer resolves. Only the service name and CNAME target are returned.
 */
import { requestsOf, safeFetch } from '../net/safe-fetch.js';
import { readText, USER_AGENT } from '../checks/page.js';
import { resolve, RR } from '../integrations/doh.js';
import { SERVICES } from './takeover-fingerprints.js';

const MAX_REDIRECTS = 2;
/** One DNS lookup, then at most one page with its redirects. */
export const REQUESTS = 2 + MAX_REDIRECTS;
const TIMEOUT_MS = 8_000;
const MAX_BYTES = 64 * 1024;

/**
 * @param {string[]} cnames  CNAME targets, in chain order
 */
export function matchService(cnames) {
  for (const target of cnames) {
    for (const s of SERVICES) {
      if (s.cname.some((suffix) => target === suffix || target.endsWith(`.${suffix}`))) return { ...s, target };
    }
  }
  return null;
}

/**
 * @param {string} subdomain
 * @param {object} [_env]
 * @returns {Promise<{ ok: boolean, metrics: { checked: boolean, cname: string | null, service: string | null, requests: number }, findings: { kind: 'takeover', subject: string, severity: 'critical', service: string, cname: string }[] }>}
 */
export async function check(subdomain, _env) {
  const lookup = await resolve(subdomain, 'A');
  if (!lookup.ok) return { ok: true, metrics: { checked: false, cname: null, service: null, requests: 1 }, findings: [] };
  const cnames = lookup.answers.filter((a) => a.type === RR.CNAME).map((a) => a.data.toLowerCase().replace(/\.$/, ''));
  const match = matchService(cnames);
  const clean = { ok: true, metrics: { checked: true, cname: cnames.at(-1) ?? null, service: match?.service ?? null, requests: 1 }, findings: [] };
  if (!match) return clean;

  const risky = () => ({
    ok: false,
    metrics: { ...clean.metrics },
    findings: [{ kind: /** @type {const} */ ('takeover'), subject: subdomain, severity: /** @type {const} */ ('critical'), service: match.service, cname: match.target }],
  });

  if (match.fingerprint === 'NXDOMAIN') {
    // The A lookup follows the chain: NXDOMAIN with a CNAME means the target is gone.
    return lookup.nxdomain ? risky() : clean;
  }
  let response;
  let requests;
  try {
    ({ response, requests } = await safeFetch(`http://${subdomain}/`, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) }, { maxRedirects: MAX_REDIRECTS }));
  } catch (err) {
    return { ...clean, metrics: { ...clean.metrics, checked: false, requests: 1 + requestsOf(err) } };
  }
  const withRequests = (/** @type {any} */ r) => ({ ...r, metrics: { ...r.metrics, requests: 1 + requests } });
  const status = match.fingerprint.match(/^HTTP_STATUS=(\d{3})$/);
  if (status) {
    await response.body?.cancel().catch(() => {});
    return withRequests(response.status === Number(status[1]) ? risky() : clean);
  }
  let body = '';
  try {
    body = await readText(response, MAX_BYTES);
  } catch {
    return withRequests({ ...clean, metrics: { ...clean.metrics, checked: false } });
  }
  let pattern;
  try {
    pattern = new RegExp(match.fingerprint, 'i');
  } catch {
    return withRequests(clean);
  }
  return withRequests(pattern.test(body) ? risky() : clean);
}
