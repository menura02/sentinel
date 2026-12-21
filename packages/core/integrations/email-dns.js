/**
 * Email DNS integration: SPF, DMARC and (for the selectors you list) DKIM
 * records, read over DNS-over-HTTPS. No credential.
 *
 * config: { domain: "example.com", dkim_selectors?: ["google", "mail"] }
 */
import { evaluateDmarc, evaluateSpf } from '../security/email-auth.js';
import { resolve, txtValues } from './doh.js';

export const MAX_SELECTORS = 5;
/** Most requests one run can make. */
export const REQUESTS = 2 + MAX_SELECTORS;

/**
 * @param {{ domain: string, dkim_selectors?: string[] }} config
 * @param {object} [_env]
 * @returns {Promise<{ status: 'ok' | 'warn' | 'error', metrics: Record<string, any>, alerts: { key: string, code: string, params?: Record<string, string> }[], requests: number }>}
 */
export async function check(config, _env) {
  const domain = config.domain;
  const selectors = (config.dkim_selectors ?? []).slice(0, MAX_SELECTORS);
  let requests = 0;
  /** @type {{ key: string, code: string, params?: Record<string, string> }[]} */
  const alerts = [];

  requests++;
  const spfLookup = await resolve(domain, 'TXT');
  if (!spfLookup.ok) return { status: 'error', metrics: { error: spfLookup.error }, alerts: [], requests };
  const spf = evaluateSpf(txtValues(spfLookup.answers));
  if (spf.result !== 'ok') alerts.push({ key: `spf_${spf.result}`, code: `spf_${spf.result}` });

  requests++;
  const dmarcLookup = await resolve(`_dmarc.${domain}`, 'TXT');
  if (!dmarcLookup.ok) return { status: 'error', metrics: { error: dmarcLookup.error }, alerts: [], requests };
  const dmarc = evaluateDmarc(txtValues(dmarcLookup.answers));
  if (dmarc.result === 'missing' || dmarc.result === 'none') alerts.push({ key: `dmarc_${dmarc.result}`, code: `dmarc_${dmarc.result}` });

  /** @type {Record<string, boolean>} */
  const dkim = {};
  for (const selector of selectors) {
    requests++;
    const lookup = await resolve(`${selector}._domainkey.${domain}`, 'TXT');
    if (!lookup.ok) return { status: 'error', metrics: { error: lookup.error }, alerts: [], requests };
    // A CNAME to the mail provider's key counts too: DoH follows it and returns the TXT.
    const found = txtValues(lookup.answers).some((v) => /(^|;)\s*p\s*=\s*[A-Za-z0-9+/=]{20,}/.test(v) || /^v=DKIM1/i.test(v));
    dkim[selector] = found;
    if (!found) alerts.push({ key: `dkim_missing:${selector}`, code: 'dkim_missing', params: { selector } });
  }

  return {
    status: alerts.length ? 'warn' : 'ok',
    metrics: { spf: spf.record, dmarc_policy: dmarc.policy, dmarc: dmarc.result !== 'missing', dkim },
    alerts,
    requests,
  };
}
