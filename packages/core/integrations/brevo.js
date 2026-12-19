/**
 * Brevo integration: remaining email credits, and whether sender domains are
 * verified and authenticated. Reads the account with a dedicated API key kept
 * in a Wrangler secret; config holds only that secret's NAME.
 *
 * config: { secret_name: "BREVO_API_KEY", domain?: "example.com", min_credits?: 1000 }
 *   domain: watch only this sender domain (default: every sender domain)
 */

const API = 'https://api.brevo.com/v3';
export const REQUESTS = 2;
export const DEFAULT_MIN_CREDITS = 1000;
const TIMEOUT_MS = 10_000;

/**
 * @param {string} path
 * @param {string} key
 * @returns {Promise<{ ok: true, data: any } | { ok: false, error: string }>}
 */
async function get(path, key) {
  let response;
  try {
    response = await fetch(`${API}${path}`, { headers: { 'api-key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, error: 'brevo_unavailable' };
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: 'brevo_unauthorized' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, error: 'brevo_unavailable' };
  }
  try {
    return { ok: true, data: await response.json() };
  } catch {
    return { ok: false, error: 'brevo_unreadable' };
  }
}

/**
 * @param {{ secret_name: string, domain?: string, min_credits?: number }} config
 * @param {Record<string, any>} env
 */
export async function check(config, env) {
  const key = env[config.secret_name];
  if (typeof key !== 'string' || !key) return { status: 'error', metrics: { error: 'missing_secret' }, alerts: [], requests: 0 };

  const account = await get('/account', key);
  if (!account.ok) return { status: 'error', metrics: { error: account.error }, alerts: [], requests: 1 };
  const domains = await get('/senders/domains', key);
  if (!domains.ok) return { status: 'error', metrics: { error: domains.error }, alerts: [], requests: 2 };

  /** @type {{ key: string, code: string, params?: Record<string, string> }[]} */
  const alerts = [];
  const plans = Array.isArray(account.data?.plan) ? account.data.plan : [];
  // Email credits: every plan line except SMS.
  const emailPlans = plans.filter((p) => p && p.type !== 'sms' && typeof p.credits === 'number');
  const credits = emailPlans.length ? emailPlans.reduce((a, p) => a + p.credits, 0) : null;
  const min = config.min_credits ?? DEFAULT_MIN_CREDITS;
  if (credits !== null && credits < min) alerts.push({ key: 'credits_low', code: 'credits_low', params: { credits: String(Math.floor(credits)) } });

  const list = (Array.isArray(domains.data?.domains) ? domains.data.domains : [])
    .filter((d) => d && typeof d.domain_name === 'string')
    .filter((d) => !config.domain || d.domain_name.toLowerCase() === config.domain);
  if (config.domain && list.length === 0) alerts.push({ key: 'domain_missing', code: 'brevo_domain_missing', params: { domain: config.domain } });
  for (const d of list) {
    const name = d.domain_name.toLowerCase();
    if (d.verified !== true) alerts.push({ key: `unverified:${name}`, code: 'brevo_unverified', params: { domain: name } });
    else if (d.authenticated !== true) alerts.push({ key: `unauthenticated:${name}`, code: 'brevo_unauthenticated', params: { domain: name } });
  }

  return {
    status: alerts.length ? 'warn' : 'ok',
    metrics: {
      credits,
      min_credits: min,
      domains: list.map((d) => ({ domain: d.domain_name.toLowerCase(), verified: d.verified === true, authenticated: d.authenticated === true })),
    },
    alerts,
    requests: 2,
  };
}
