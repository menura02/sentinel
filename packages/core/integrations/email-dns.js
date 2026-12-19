/**
 * Email DNS integration: SPF, DMARC and (for the selectors you list) DKIM
 * records, read over DNS-over-HTTPS. No credential.
 *
 * config: { domain: "example.com", dkim_selectors?: ["google", "mail"] }
 */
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
  const spf = txtValues(spfLookup.answers).filter((v) => /^v=spf1(\s|$)/i.test(v));
  if (spf.length === 0) alerts.push({ key: 'spf_missing', code: 'spf_missing' });
  else if (spf.length > 1) alerts.push({ key: 'spf_multiple', code: 'spf_multiple' });
  else if (/(^|\s)\+?all(\s|$)/i.test(spf[0])) alerts.push({ key: 'spf_permissive', code: 'spf_permissive' });

  requests++;
  const dmarcLookup = await resolve(`_dmarc.${domain}`, 'TXT');
  if (!dmarcLookup.ok) return { status: 'error', metrics: { error: dmarcLookup.error }, alerts: [], requests };
  const dmarc = txtValues(dmarcLookup.answers).find((v) => /^v=DMARC1(\s*;|$)/i.test(v)) ?? null;
  const policy = dmarc ? (dmarc.match(/(?:^|;)\s*p\s*=\s*(none|quarantine|reject)/i)?.[1]?.toLowerCase() ?? null) : null;
  if (!dmarc) alerts.push({ key: 'dmarc_missing', code: 'dmarc_missing' });
  else if (policy === 'none' || policy === null) alerts.push({ key: 'dmarc_none', code: 'dmarc_none' });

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
    metrics: { spf: spf[0] ?? null, dmarc_policy: policy, dmarc: dmarc !== null, dkim },
    alerts,
    requests,
  };
}
