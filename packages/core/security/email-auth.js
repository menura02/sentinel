/**
 * SPF and DMARC of a site's registered domain, read over DNS-over-HTTPS.
 * The security grade uses it for every site; the email DNS integration shares
 * the evaluation.
 */
import { resolve, txtValues } from '../integrations/doh.js';
import { registeredDomain } from './ct.js';

/** Most requests one check can make. */
export const REQUESTS = 2;

/** @typedef {'ok' | 'missing' | 'multiple' | 'permissive'} SpfResult */
/** @typedef {'reject' | 'quarantine' | 'none' | 'missing'} DmarcResult */

/**
 * @param {string[]} txt  TXT values of the domain
 * @returns {{ result: SpfResult, record: string | null }}
 */
export function evaluateSpf(txt) {
  const records = txt.filter((v) => /^v=spf1(\s|$)/i.test(v));
  const record = records[0] ?? null;
  if (record === null) return { result: 'missing', record };
  if (records.length > 1) return { result: 'multiple', record };
  return { result: /(^|\s)\+?all(\s|$)/i.test(record) ? 'permissive' : 'ok', record };
}

/**
 * @param {string[]} txt  TXT values of _dmarc.<domain>
 * @returns {{ result: DmarcResult, policy: string | null }}  policy is null when there is none or it cannot be read
 */
export function evaluateDmarc(txt) {
  const record = txt.find((v) => /^v=DMARC1(\s*;|$)/i.test(v));
  if (!record) return { result: 'missing', policy: null };
  const policy = record.match(/(?:^|;)\s*p\s*=\s*(none|quarantine|reject)/i)?.[1]?.toLowerCase() ?? null;
  return { result: policy === 'reject' || policy === 'quarantine' ? policy : 'none', policy };
}

/**
 * @param {{ url: string }} site
 * @returns {Promise<{ ok: boolean, metrics: { domain: string | null, spf: SpfResult | null, dmarc: DmarcResult | null, requests: number }, findings: [] }>}
 *   domain is null for shared hosts and IP addresses; spf and dmarc are null when DNS did not answer
 */
export async function check(site) {
  const domain = registeredDomain(site.url);
  if (!domain) return { ok: true, metrics: { domain, spf: null, dmarc: null, requests: 0 }, findings: [] };
  const [spf, dmarc] = await Promise.all([resolve(domain, 'TXT'), resolve(`_dmarc.${domain}`, 'TXT')]);
  const metrics = {
    domain,
    spf: spf.ok ? evaluateSpf(txtValues(spf.answers)).result : null,
    dmarc: dmarc.ok ? evaluateDmarc(txtValues(dmarc.answers)).result : null,
    requests: REQUESTS,
  };
  const weak = (metrics.spf !== null && metrics.spf !== 'ok') || metrics.dmarc === 'none' || metrics.dmarc === 'missing';
  return { ok: !weak, metrics, findings: [] };
}
