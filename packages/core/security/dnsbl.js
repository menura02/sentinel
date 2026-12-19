/**
 * DNS blocklist (DNSBL) check: looks up the site's IPv4 addresses, and with a
 * Spamhaus key its domain, in public blocklists over DNS-over-HTTPS.
 *
 * A blocklisted IP or domain means mail from the server is likely rejected and
 * often that the server or site was abused to send spam or host malware.
 *
 * Lists queried without setup: SpamCop, PSBL and Mailspike. Spamhaus refuses
 * queries that arrive through public resolvers such as Cloudflare's, so ZEN
 * (IPs) and DBL (domains) are queried only with a free Data Query Service key
 * in the SPAMHAUS_DQS_KEY secret. The key goes only into the DNS query name;
 * findings name the list, never the key.
 *
 * Only a listing code counts as listed: 127.0.0.2-254 (IP lists) or
 * 127.0.1.2-254 (Spamhaus DBL). Other answers (Spamhaus error codes such as
 * 127.255.255.254 or 127.0.1.255, or a resolver that rewrites NXDOMAIN) are
 * treated as a failed lookup, so they neither open nor resolve a finding.
 */
import { resolve, RR } from '../integrations/doh.js';

/** @typedef {{ id: string, name: string, zone: string, type: 'ip' | 'domain' }} Blocklist */

/** @type {Blocklist[]} */
export const PUBLIC_LISTS = [
  { id: 'spamcop', name: 'SpamCop', zone: 'bl.spamcop.net', type: 'ip' },
  { id: 'psbl', name: 'PSBL', zone: 'psbl.surriel.com', type: 'ip' },
  { id: 'mailspike', name: 'Mailspike', zone: 'bl.mailspike.net', type: 'ip' },
];

export const LIST_NAMES = /** @type {Record<string, string>} */ ({
  ...Object.fromEntries(PUBLIC_LISTS.map((l) => [l.id, l.name])),
  spamhaus_zen: 'Spamhaus ZEN',
  spamhaus_dbl: 'Spamhaus DBL',
});

const MAX_IPS = 2;
const DQS_KEY = /^[a-z0-9]{16,64}$/;

/** One address lookup, then each IP in at most four lists, then the domain in one. */
export const REQUESTS = 1 + MAX_IPS * 4 + 1;

/**
 * The lists to query, with Spamhaus added when a valid DQS key is set.
 * @param {Record<string, any>} env
 * @returns {Blocklist[]}
 */
export function listsFor(env) {
  const key = typeof env?.SPAMHAUS_DQS_KEY === 'string' ? env.SPAMHAUS_DQS_KEY.trim().toLowerCase() : '';
  if (!DQS_KEY.test(key)) return PUBLIC_LISTS;
  return [
    ...PUBLIC_LISTS,
    { id: 'spamhaus_zen', name: LIST_NAMES.spamhaus_zen, zone: `${key}.zen.dq.spamhaus.net`, type: 'ip' },
    { id: 'spamhaus_dbl', name: LIST_NAMES.spamhaus_dbl, zone: `${key}.dbl.dq.spamhaus.net`, type: 'domain' },
  ];
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * A public IPv4 address, or null for anything else (private, loopback, reserved).
 * @param {string} value
 */
export function publicIPv4(value) {
  const m = value.match(IPV4);
  if (!m) return null;
  const [a, b] = m.slice(1).map(Number);
  if (m.slice(1).some((n) => Number(n) > 255)) return null;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return null;
  if ((a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return null;
  return m.slice(1).map(Number).join('.');
}

/**
 * The query name for an IP or domain in a list.
 * @param {string} target
 * @param {Blocklist} list
 */
export function queryName(target, list) {
  return list.type === 'ip' ? `${target.split('.').reverse().join('.')}.${list.zone}` : `${target}.${list.zone}`;
}

/**
 * @param {{ answers: { type: number, data: string }[], nxdomain: boolean }} result
 * @returns {'listed' | 'clean' | 'unknown'}
 */
export function interpret(result) {
  if (result.nxdomain) return 'clean';
  const a = result.answers.filter((x) => x.type === RR.A).map((x) => x.data);
  if (a.length === 0) return 'clean';
  const listed = a.some((ip) => {
    const m = ip.match(/^127\.0\.([01])\.(\d{1,3})$/);
    return m !== null && Number(m[2]) >= 2 && Number(m[2]) <= 254;
  });
  return listed ? 'listed' : 'unknown';
}

/**
 * @param {{ url: string }} site
 * @param {Record<string, any>} env
 * @returns {Promise<{ ok: boolean, metrics: { checked: boolean, requests: number, ips: string[], clean: string[] },
 *   findings: { kind: 'dnsbl', subject: string, severity: 'high', target: string, list: string }[] }>}
 */
export async function check(site, env) {
  const host = new URL(site.url).hostname.toLowerCase().replace(/\.$/, '');
  const lists = listsFor(env);
  let requests = 0;

  /** @type {string[]} */
  let ips;
  const literal = publicIPv4(host);
  if (literal || IPV4.test(host)) {
    ips = literal ? [literal] : [];
  } else if (host.includes(':') || host.startsWith('[')) {
    ips = [];
  } else {
    requests++;
    const lookup = await resolve(host, 'A');
    if (!lookup.ok) return { ok: true, metrics: { checked: false, requests, ips: [], clean: [] }, findings: [] };
    ips = [...new Set(lookup.answers.filter((x) => x.type === RR.A).map((x) => publicIPv4(x.data)).filter((x) => x !== null))].sort().slice(0, MAX_IPS);
  }
  const domain = IPV4.test(host) || host.includes(':') ? null : host.replace(/^www\./, '');

  /** @type {{ target: string, list: Blocklist }[]} */
  const queries = [
    ...ips.flatMap((ip) => lists.filter((l) => l.type === 'ip').map((list) => ({ target: ip, list }))),
    ...(domain ? lists.filter((l) => l.type === 'domain').map((list) => ({ target: domain, list })) : []),
  ];
  const results = await Promise.all(
    queries.map(async (q) => {
      const r = await resolve(queryName(q.target, q.list), 'A');
      return { ...q, state: r.ok ? interpret(r) : 'unknown' };
    }),
  );
  requests += queries.length;

  const subject = (r) => `${r.target} ${r.list.id}`;
  const findings = results
    .filter((r) => r.state === 'listed')
    .map((r) => ({ kind: /** @type {const} */ ('dnsbl'), subject: subject(r), severity: /** @type {const} */ ('high'), target: r.target, list: r.list.id }));
  const clean = results.filter((r) => r.state === 'clean').map(subject);
  return { ok: findings.length === 0, metrics: { checked: true, requests, ips, clean }, findings };
}
