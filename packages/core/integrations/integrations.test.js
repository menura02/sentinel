import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { renderAlert } from '../alerts/messages.js';
import { normalizeDomain, txtValues } from './doh.js';
import { check as domainCheck, expiryDate } from './domain-expiry.js';
import { check as emailCheck } from './email-dns.js';
import { createIntegration, listIntegrations, runIntegrationsJob, validateIntegrationInput } from './index.js';

const DAY = 864e5;
const now = Date.UTC(2026, 5, 1);

/** Fake DoH: records keyed by "name TYPE" → array of TXT strings, or a status number. */
function doh(records) {
  return vi.fn(async (url) => {
    const u = new URL(url);
    if (u.hostname !== 'cloudflare-dns.com') throw new Error(`unexpected ${url}`);
    const entry = records[`${u.searchParams.get('name')} ${u.searchParams.get('type')}`];
    if (typeof entry === 'number') return Response.json({ Status: entry });
    return Response.json({ Status: entry ? 0 : 3, Answer: (entry ?? []).map((v) => ({ type: 16, data: `"${v}"` })) });
  });
}

describe('doh helpers', () => {
  it('joins split TXT strings and unescapes quotes', () => {
    expect(txtValues([{ type: 16, data: '"v=spf1 include:_spf.example" " -all"' }, { type: 5, data: 'x.' }, { type: 16, data: '"a\\"b"' }])).toEqual(['v=spf1 include:_spf.example -all', 'a"b']);
  });
  it('accepts bare domain names only', () => {
    expect(normalizeDomain(' Example.COM. ')).toBe('example.com');
    expect(normalizeDomain('https://example.com')).toBeNull();
    expect(normalizeDomain('localhost')).toBeNull();
    expect(normalizeDomain('a..b.com')).toBeNull();
  });
});

describe('email DNS', () => {
  it('passes a domain with SPF, an enforcing DMARC policy and DKIM keys', async () => {
    vi.stubGlobal('fetch', doh({
      'example.com TXT': ['google-site-verification=x', 'v=spf1 include:_spf.google.com ~all'],
      '_dmarc.example.com TXT': ['v=DMARC1; p=quarantine; rua=mailto:d@example.com'],
      'google._domainkey.example.com TXT': ['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'],
    }));
    const r = await emailCheck({ domain: 'example.com', dkim_selectors: ['google'] });
    expect(r).toEqual({
      status: 'ok',
      metrics: { spf: 'v=spf1 include:_spf.google.com ~all', dmarc_policy: 'quarantine', dmarc: true, dkim: { google: true } },
      alerts: [],
      requests: 3,
    });
  });

  it('flags missing, duplicate and permissive records', async () => {
    vi.stubGlobal('fetch', doh({ 'a.example TXT': ['v=spf1 +all'], '_dmarc.a.example TXT': ['v=DMARC1; p=none'] }));
    expect((await emailCheck({ domain: 'a.example', dkim_selectors: ['s1'] })).alerts.map((a) => a.key)).toEqual(['spf_permissive', 'dmarc_none', 'dkim_missing:s1']);
    vi.stubGlobal('fetch', doh({ 'b.example TXT': ['v=spf1 -all', 'v=spf1 ~all'] }));
    expect((await emailCheck({ domain: 'b.example' })).alerts.map((a) => a.key)).toEqual(['spf_multiple', 'dmarc_missing']);
    vi.stubGlobal('fetch', doh({}));
    const none = await emailCheck({ domain: 'c.example' });
    expect(none.status).toBe('warn');
    expect(none.alerts.map((a) => a.key)).toEqual(['spf_missing', 'dmarc_missing']);
  });

  it('reports an error, not an alert, when DNS lookups fail', async () => {
    vi.stubGlobal('fetch', doh({ 'd.example TXT': 2 }));
    expect(await emailCheck({ domain: 'd.example' })).toEqual({ status: 'error', metrics: { error: 'dns_error' }, alerts: [], requests: 1 });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x'); }));
    expect((await emailCheck({ domain: 'd.example' })).metrics.error).toBe('dns_unavailable');
  });
});

describe('domain expiry', () => {
  const rdap = (expires, status = 200) => vi.fn(async (url) => {
    expect(String(url)).toBe('https://rdap.org/domain/example.com');
    return status === 200 ? Response.json({ events: [{ eventAction: 'registration', eventDate: '2010-01-01T00:00:00Z' }, { eventAction: 'expiration', eventDate: new Date(expires).toISOString() }] }) : new Response('', { status });
  });

  it('reads the expiration event', () => {
    expect(expiryDate({ events: [{ eventAction: 'expiration', eventDate: '2027-01-02T03:04:05Z' }] })).toBe(Date.UTC(2027, 0, 2, 3, 4, 5));
    expect(expiryDate({})).toBeNull();
  });

  it('alerts at 30, 7 and 1 days with a different key each time', async () => {
    vi.stubGlobal('fetch', rdap(now + 200 * DAY));
    expect(await domainCheck({ domain: 'example.com' }, {}, { now })).toEqual({ status: 'ok', metrics: { expires_at: now + 200 * DAY, days_left: 200 }, alerts: [], requests: 2 });
    vi.stubGlobal('fetch', rdap(now + 20 * DAY));
    expect((await domainCheck({ domain: 'example.com' }, {}, { now })).alerts).toEqual([{ key: 'domain_expiring:30', code: 'domain_expiring', params: { days: '20' } }]);
    vi.stubGlobal('fetch', rdap(now + 5 * DAY));
    expect((await domainCheck({ domain: 'example.com' }, {}, { now })).alerts[0].key).toBe('domain_expiring:7');
    vi.stubGlobal('fetch', rdap(now - DAY));
    expect((await domainCheck({ domain: 'example.com' }, {}, { now })).alerts[0].key).toBe('domain_expiring:1');
  });

  it('reports registries without RDAP as errors', async () => {
    vi.stubGlobal('fetch', rdap(0, 404));
    expect((await domainCheck({ domain: 'example.com' }, {}, { now })).metrics.error).toBe('rdap_not_found');
  });
});

describe('integration runner', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  beforeEach(() => {
    db = createTestD1();
  });

  it('validates input', () => {
    expect(validateIntegrationInput({ type: 'email_dns', config: { domain: 'Example.com', dkim_selectors: 'google, mail' } })).toEqual({
      ok: true,
      value: { type: 'email_dns', site_id: null, config: { domain: 'example.com', dkim_selectors: ['google', 'mail'] } },
    });
    expect(validateIntegrationInput({ type: 'nope' })).toEqual({ ok: false, errors: { type: 'invalid' } });
    expect(validateIntegrationInput({ type: 'domain_expiry', config: { domain: 'x' }, site_id: 'a' })).toEqual({ ok: false, errors: { site_id: 'invalid', domain: 'invalid_domain' } });
    expect(validateIntegrationInput({ type: 'email_dns', config: { domain: 'a.com', dkim_selectors: ['bad selector'] } }).ok).toBe(false);
  });

  it('runs one due integration a day and alerts only when a problem first appears', async () => {
    const { integration } = /** @type {any} */ (await createIntegration(db, { type: 'email_dns', site_id: null, config: { domain: 'a.example' } }, 0));
    vi.stubGlobal('fetch', doh({ 'a.example TXT': ['v=spf1 -all'] }));

    const first = await runIntegrationsJob({ DB: db }, now, 20);
    expect(first.requests).toBe(2);
    expect(first.alerts).toEqual([{
      dedupKey: `integration:${integration.id}:dmarc_missing:${now}`,
      type: 'integration',
      siteId: null,
      payload: { integration: 'email_dns', label: 'a.example', code: 'dmarc_missing', params: {} },
    }]);
    expect((await runIntegrationsJob({ DB: db }, now + DAY - 1, 20)).requests).toBe(0);
    expect((await runIntegrationsJob({ DB: db }, now + DAY, 20)).alerts).toEqual([]);

    // A DNS outage keeps the open alert, so it is not sent again after the outage.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })));
    await runIntegrationsJob({ DB: db }, now + 2 * DAY, 20);
    expect((await listIntegrations(db))[0]).toMatchObject({ status: 'error', open_alerts: ['dmarc_missing'] });
    vi.stubGlobal('fetch', doh({ 'a.example TXT': ['v=spf1 -all'] }));
    expect((await runIntegrationsJob({ DB: db }, now + 3 * DAY, 20)).alerts).toEqual([]);

    // Fixed, then broken again: alerts again.
    vi.stubGlobal('fetch', doh({ 'a.example TXT': ['v=spf1 -all'], '_dmarc.a.example TXT': ['v=DMARC1; p=reject'] }));
    await runIntegrationsJob({ DB: db }, now + 4 * DAY, 20);
    expect((await listIntegrations(db))[0]).toMatchObject({ status: 'ok', open_alerts: [] });
    vi.stubGlobal('fetch', doh({ 'a.example TXT': ['v=spf1 -all'] }));
    expect((await runIntegrationsJob({ DB: db }, now + 5 * DAY, 20)).alerts).toHaveLength(1);
  });

  it('waits when the budget is too small', async () => {
    await createIntegration(db, { type: 'email_dns', site_id: null, config: { domain: 'a.example' } }, 0);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runIntegrationsJob({ DB: db }, now, 3)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders integration alerts', () => {
    const msg = renderAlert('integration', { site_name: '', site_url: '', integration: 'domain_expiry', label: 'example.com', code: 'domain_expiring', params: { days: '5' } }, 'tr');
    expect(msg).toEqual({ subject: '[Sentinel] Entegrasyon uyarısı: example.com', text: '🟠 ALAN ADI: example.com\nAlan adının kaydı 5 gün içinde sona eriyor.' });
    expect(renderAlert('integration', { integration: 'email_dns', label: 'a.example', code: 'dkim_missing', params: { selector: 's1' } }, 'en').text).toBe('🟠 EMAIL DNS: a.example\nNo DKIM key found (selector: s1).');
  });
});

describe('brevo', () => {
  const env = { BREVO_API_KEY: 'xkeysib-secret' };
  const brevoApi = (account, domains, status = 200) => vi.fn(async (url, init) => {
    expect(init.headers['api-key']).toBe('xkeysib-secret');
    if (status !== 200) return new Response('{}', { status });
    if (url === 'https://api.brevo.com/v3/account') return Response.json(account);
    if (url === 'https://api.brevo.com/v3/senders/domains') return Response.json(domains);
    throw new Error(url);
  });
  const account = (credits) => ({ email: 'x', plan: [{ type: 'free', credits, creditsType: 'sendLimit' }, { type: 'sms', credits: 5, creditsType: 'sendLimit' }] });
  const domains = { domains: [
    { domain_name: 'Shop.example', verified: true, authenticated: true },
    { domain_name: 'news.example', verified: true, authenticated: false },
    { domain_name: 'new.example', verified: false, authenticated: false },
  ], count: 3 };

  it('reports credits and sender domains', async () => {
    const { check } = await import('./brevo.js');
    vi.stubGlobal('fetch', brevoApi(account(5000), domains));
    const r = await check({ secret_name: 'BREVO_API_KEY' }, env);
    expect(r.status).toBe('warn');
    expect(r.metrics.credits).toBe(5000);
    expect(r.alerts.map((a) => a.key)).toEqual(['unauthenticated:news.example', 'unverified:new.example']);
    expect(r.requests).toBe(2);
  });

  it('watches one domain and low credits', async () => {
    const { check } = await import('./brevo.js');
    vi.stubGlobal('fetch', brevoApi(account(120), domains));
    expect((await check({ secret_name: 'BREVO_API_KEY', domain: 'shop.example', min_credits: 500 }, env)).alerts).toEqual([
      { key: 'credits_low', code: 'credits_low', params: { credits: '120' } },
    ]);
    expect((await check({ secret_name: 'BREVO_API_KEY', domain: 'other.example' }, env)).alerts.map((a) => a.key)).toEqual(['credits_low', 'domain_missing']);
  });

  it('reports a missing secret or a rejected key as an error, never leaking the key', async () => {
    const { check } = await import('./brevo.js');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await check({ secret_name: 'BREVO_OTHER' }, env)).toEqual({ status: 'error', metrics: { error: 'missing_secret' }, alerts: [], requests: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', brevoApi(null, null, 401));
    const r = await check({ secret_name: 'BREVO_API_KEY' }, env);
    expect(r.metrics.error).toBe('brevo_unauthorized');
    expect(JSON.stringify(r)).not.toContain('xkeysib');
  });

  it('validates the secret name prefix', () => {
    expect(validateIntegrationInput({ type: 'brevo', config: { secret_name: 'brevo_api_key', min_credits: '500' } })).toEqual({ ok: true, value: { type: 'brevo', site_id: null, config: { secret_name: 'BREVO_API_KEY', min_credits: 500 } } });
    expect(validateIntegrationInput({ type: 'brevo', config: { secret_name: 'TELEGRAM_BOT_TOKEN' } })).toEqual({ ok: false, errors: { secret_name: 'invalid_integration_secret' } });
  });
});

describe('google search console', () => {
  /** @type {CryptoKeyPair} */
  let keys;
  let env;
  const property = 'sc-domain:example.com';

  async function serviceAccount() {
    keys = /** @type {CryptoKeyPair} */ (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']));
    const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');
    const pem = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
    return JSON.stringify({ type: 'service_account', client_email: 'sentinel@proj.iam.gserviceaccount.com', private_key: pem });
  }

  /** Mock Google APIs; `rows` are search analytics rows, `pages` maps URL → verdict. */
  function google({ rows = [], sitemaps = [], pages = {}, tokenStatus = 200 } = {}) {
    return vi.fn(async (url, init) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        if (tokenStatus !== 200) return new Response('{}', { status: tokenStatus });
        const assertion = new URLSearchParams(init.body).get('assertion');
        const [h, c, sig] = assertion.split('.');
        const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', keys.publicKey, Buffer.from(sig, 'base64url'), new TextEncoder().encode(`${h}.${c}`));
        const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
        expect(valid).toBe(true);
        expect(claims).toMatchObject({ iss: 'sentinel@proj.iam.gserviceaccount.com', scope: 'https://www.googleapis.com/auth/webmasters.readonly', aud: 'https://oauth2.googleapis.com/token' });
        return Response.json({ access_token: 'ya29.token', expires_in: 3600 });
      }
      expect(init.headers.Authorization).toBe('Bearer ya29.token');
      if (url === 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/sitemaps') return Response.json({ sitemap: sitemaps });
      if (url === 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query') return Response.json({ rows });
      if (url === 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect') {
        const body = JSON.parse(init.body);
        expect(body.siteUrl).toBe(property);
        const verdict = pages[body.inspectionUrl] ?? 'PASS';
        return Response.json({ inspectionResult: { indexStatusResult: { verdict, coverageState: verdict === 'PASS' ? 'Submitted and indexed' : 'Crawled - currently not indexed' } } });
      }
      throw new Error(`unexpected ${url}`);
    });
  }

  /** Daily rows for the 14 days the check asks for, ending LAG days before now. */
  const daily = (before, after) => Array.from({ length: 14 }, (_, i) => {
    const day = new Date(now - 3 * DAY - (13 - i) * DAY).toISOString().slice(0, 10);
    return { keys: [day], ...(i < 7 ? before : after) };
  });

  beforeEach(async () => {
    env = { GSC_SERVICE_ACCOUNT: await serviceAccount() };
  });

  it('signs in as the service account and reports a healthy property', async () => {
    const { check } = await import('./gsc.js');
    const fetchMock = google({ rows: daily({ clicks: 10, impressions: 100 }, { clicks: 11, impressions: 105 }), sitemaps: [{ path: 'https://example.com/sitemap.xml', errors: '0', warnings: '1' }] });
    vi.stubGlobal('fetch', fetchMock);
    const r = await check({ secret_name: 'GSC_SERVICE_ACCOUNT', property, pages: ['https://example.com/'] }, env, { now });
    expect(r).toEqual({
      status: 'ok',
      metrics: {
        sitemaps: [{ path: 'https://example.com/sitemap.xml', errors: 0, warnings: 1 }],
        clicks: 77, clicks_before: 70, impressions: 735, impressions_before: 700,
        pages: [{ url: 'https://example.com/', verdict: 'PASS', coverage: 'Submitted and indexed' }],
      },
      alerts: [],
      requests: 4,
    });
    const query = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(query).toMatchObject({ startDate: '2026-05-16', endDate: '2026-05-29', dimensions: ['date'] });
  });

  it('alerts on sitemap errors, traffic drops and pages missing from the index', async () => {
    const { check } = await import('./gsc.js');
    vi.stubGlobal('fetch', google({
      rows: daily({ clicks: 10, impressions: 100 }, { clicks: 5, impressions: 90 }),
      sitemaps: [{ path: 'https://example.com/sitemap.xml', errors: '3' }],
      pages: { 'https://example.com/pricing': 'NEUTRAL' },
    }));
    const r = await check({ secret_name: 'GSC_SERVICE_ACCOUNT', property, pages: ['https://example.com/', 'https://example.com/pricing'] }, env, { now });
    expect(r.alerts).toEqual([
      { key: 'sitemap_errors:https://example.com/sitemap.xml', code: 'sitemap_errors', params: { path: 'https://example.com/sitemap.xml', n: '3' } },
      { key: 'clicks_drop', code: 'clicks_drop', params: { percent: '50' } },
      { key: 'not_indexed:https://example.com/pricing', code: 'page_not_indexed', params: { url: 'https://example.com/pricing', coverage: 'Crawled - currently not indexed' } },
    ]);
  });

  it('ignores drops on tiny traffic', async () => {
    const { check } = await import('./gsc.js');
    vi.stubGlobal('fetch', google({ rows: daily({ clicks: 2, impressions: 20 }, { clicks: 0, impressions: 0 }) }));
    expect((await check({ secret_name: 'GSC_SERVICE_ACCOUNT', property }, env, { now })).alerts).toEqual([]);
  });

  it('reports a missing secret or a refused token as an error', async () => {
    const { check } = await import('./gsc.js');
    expect((await check({ secret_name: 'GSC_NOPE', property }, env, { now })).metrics.error).toBe('missing_secret');
    vi.stubGlobal('fetch', google({ tokenStatus: 400 }));
    const r = await check({ secret_name: 'GSC_SERVICE_ACCOUNT', property }, env, { now });
    expect(r).toEqual({ status: 'error', metrics: { error: 'gsc_unavailable' }, alerts: [], requests: 1 });
  });

  it('validates its config', () => {
    expect(validateIntegrationInput({ type: 'gsc', config: { secret_name: 'gsc_service_account', property: 'sc-domain:Example.com', pages: 'https://example.com/ https://example.com/a', drop_percent: 40 } })).toEqual({
      ok: true,
      value: { type: 'gsc', site_id: null, config: { secret_name: 'GSC_SERVICE_ACCOUNT', property: 'sc-domain:example.com', pages: ['https://example.com/', 'https://example.com/a'], drop_percent: 40 } },
    });
    expect(validateIntegrationInput({ type: 'gsc', config: { secret_name: 'GSC_X', property: 'https://example.com/blog' } }).ok).toBe(false);
    expect(validateIntegrationInput({ type: 'gsc', config: { secret_name: 'GSC_X', property: 'https://example.com/', pages: 'javascript:alert(1)' } })).toEqual({ ok: false, errors: { pages: 'invalid_pages' } });
    expect(validateIntegrationInput({ type: 'gsc', config: { secret_name: 'BREVO_X', property: 'sc-domain:example.com' } })).toEqual({ ok: false, errors: { secret_name: 'invalid_integration_secret' } });
  });
});
