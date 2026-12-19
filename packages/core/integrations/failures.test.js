/**
 * How each integration behaves when its third-party API fails: it reports a
 * short error code, sends no alert and never throws.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { check as brevo } from './brevo.js';
import { check as domainExpiry, THRESHOLDS } from './domain-expiry.js';
import { check as gsc, parseServiceAccount } from './gsc.js';

const DAY = 864e5;

describe('brevo failures', () => {
  const config = { secret_name: 'BREVO_API_KEY' };
  const env = { BREVO_API_KEY: 'xkeysib-1' };

  it('needs the secret', async () => {
    expect(await brevo(config, {})).toEqual({ status: 'error', metrics: { error: 'missing_secret' }, alerts: [], requests: 0 });
    expect((await brevo(config, { BREVO_API_KEY: '' })).metrics.error).toBe('missing_secret');
  });

  it.each([
    ['a network error', () => { throw new TypeError('fetch failed'); }, 'brevo_unavailable'],
    ['401', () => new Response('no', { status: 401 }), 'brevo_unauthorized'],
    ['403', () => new Response('no', { status: 403 }), 'brevo_unauthorized'],
    ['500', () => new Response('oops', { status: 500 }), 'brevo_unavailable'],
    ['a body that is not JSON', () => new Response('<html>'), 'brevo_unreadable'],
  ])('reports %s on the account call', async (_, answer, error) => {
    const fetch = vi.fn(async () => answer());
    vi.stubGlobal('fetch', fetch);
    expect(await brevo(config, env)).toEqual({ status: 'error', metrics: { error }, alerts: [], requests: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('reports a failed domain list after a good account call', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/account') ? Response.json({ plan: [] }) : new Response('', { status: 502 }))));
    expect(await brevo(config, env)).toEqual({ status: 'error', metrics: { error: 'brevo_unavailable' }, alerts: [], requests: 2 });
  });

  it('ignores SMS credits and odd plan entries', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/account')
      ? Response.json({ plan: [{ type: 'sms', credits: 1 }, null, { type: 'free', credits: 'many' }] })
      : Response.json({ domains: [] }))));
    const result = await brevo(config, env);
    expect(result).toMatchObject({ status: 'ok', metrics: { credits: null }, alerts: [] });
  });

  it('warns when the watched sender domain is missing', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).endsWith('/account')
      ? Response.json({ plan: [{ type: 'free', credits: 5000 }] })
      : Response.json({ domains: [{ domain_name: 'other.example', verified: true, authenticated: true }, { domain_name: 42 }] }))));
    const result = await brevo({ ...config, domain: 'shop.example' }, env);
    expect(result.status).toBe('warn');
    expect(result.alerts).toEqual([{ key: 'domain_missing', code: 'brevo_domain_missing', params: { domain: 'shop.example' } }]);
  });

  it('sends the key only to Brevo', async () => {
    const fetch = vi.fn(async (url) => (String(url).endsWith('/account') ? Response.json({}) : Response.json({})));
    vi.stubGlobal('fetch', fetch);
    await brevo(config, env);
    for (const [url, init] of fetch.mock.calls) {
      expect(new URL(url).hostname).toBe('api.brevo.com');
      expect(init.headers['api-key']).toBe('xkeysib-1');
    }
  });
});

describe('domain expiry failures', () => {
  const now = Date.UTC(2026, 11, 1);
  const rdap = (date) => Response.json({ events: [{ eventAction: 'registration', eventDate: '2000-01-01T00:00:00Z' }, { eventAction: 'Expiration', eventDate: date }] });

  it.each([
    ['a network error', () => { throw new TypeError('fetch failed'); }, 'rdap_unavailable'],
    ['404', () => new Response('', { status: 404 }), 'rdap_not_found'],
    ['503', () => new Response('', { status: 503 }), 'rdap_unavailable'],
    ['a body that is not JSON', () => new Response('<html>'), 'rdap_unreadable'],
    ['no expiration event', () => Response.json({ events: [{ eventAction: 'registration', eventDate: '2000-01-01' }] }), 'no_expiry_date'],
    ['an unreadable date', () => Response.json({ events: [{ eventAction: 'expiration', eventDate: 'soon' }] }), 'no_expiry_date'],
  ])('reports %s', async (_, answer, error) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()));
    expect(await domainExpiry({ domain: 'shop.example' }, {}, { now })).toEqual({ status: 'error', metrics: { error }, alerts: [], requests: 2 });
  });

  it('asks rdap.org for the escaped domain', async () => {
    const fetch = vi.fn(async () => rdap('2030-01-01T00:00:00Z'));
    vi.stubGlobal('fetch', fetch);
    await domainExpiry({ domain: 'xn--shp-sna.example' }, {}, { now });
    expect(fetch.mock.calls[0][0]).toBe('https://rdap.org/domain/xn--shp-sna.example');
  });

  it('alerts at the lowest threshold crossed', async () => {
    const cases = [
      [400, null],
      [31, null],
      [30, 30],
      [8, 30],
      [7, 7],
      [2, 7],
      [1, 1],
      [-5, 1],
    ];
    for (const [days, threshold] of cases) {
      vi.stubGlobal('fetch', vi.fn(async () => rdap(new Date(now + days * DAY + 1000).toISOString())));
      const result = await domainExpiry({ domain: 'shop.example' }, {}, { now });
      expect(result.metrics.days_left, `${days} days`).toBe(days);
      expect(result.alerts.map((a) => a.key), `${days} days`).toEqual(threshold === null ? [] : [`domain_expiring:${threshold}`]);
    }
    expect(THRESHOLDS).toEqual([30, 7, 1]);
  });
});

describe('search console failures', () => {
  let secret;
  const config = { secret_name: 'GSC_SERVICE_ACCOUNT', property: 'sc-domain:shop.example' };

  beforeAll(async () => {
    const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
    const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', keys.privateKey)).toString('base64');
    secret = JSON.stringify({ client_email: 'sentinel@project.iam.gserviceaccount.com', private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----\n` });
  });

  it('accepts only a service account key', () => {
    expect(parseServiceAccount(undefined)).toBeNull();
    expect(parseServiceAccount('not json')).toBeNull();
    expect(parseServiceAccount('{"client_email":"a@b","private_key":"abc"}')).toBeNull();
    expect(parseServiceAccount(secret)).toMatchObject({ client_email: 'sentinel@project.iam.gserviceaccount.com' });
  });

  it('needs the secret and a usable key', async () => {
    expect((await gsc(config, {})).metrics.error).toBe('missing_secret');
    const broken = JSON.stringify({ client_email: 'a@b', private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----' });
    expect(await gsc(config, { GSC_SERVICE_ACCOUNT: broken })).toEqual({ status: 'error', metrics: { error: 'invalid_key' }, alerts: [], requests: 0 });
  });

  it.each([
    ['a network error', () => { throw new TypeError('fetch failed'); }, 'gsc_unavailable'],
    ['401', () => new Response('', { status: 401 }), 'gsc_unauthorized'],
    ['429', () => new Response('', { status: 429 }), 'gsc_quota'],
    ['a body that is not JSON', () => new Response('<html>'), 'gsc_unreadable'],
    ['a token response without a token', () => Response.json({ error: 'invalid_grant' }), 'gsc_unreadable'],
  ])('reports %s from the token exchange', async (_, answer, error) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()));
    expect(await gsc(config, { GSC_SERVICE_ACCOUNT: secret })).toEqual({ status: 'error', metrics: { error }, alerts: [], requests: 1 });
  });

  it('stops at the first failed API call', async () => {
    const fetch = vi.fn(async (url) => {
      if (String(url).startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 't' });
      if (String(url).endsWith('/sitemaps')) return Response.json({ sitemap: [] });
      return new Response('', { status: 403 });
    });
    vi.stubGlobal('fetch', fetch);
    expect(await gsc({ ...config, pages: ['https://shop.example/'] }, { GSC_SERVICE_ACCOUNT: secret })).toEqual({ status: 'error', metrics: { error: 'gsc_unauthorized' }, alerts: [], requests: 3 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('reports a failed sitemap list', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => (String(url).startsWith('https://oauth2.') ? Response.json({ access_token: 't' }) : new Response('', { status: 500 }))));
    expect(await gsc(config, { GSC_SERVICE_ACCOUNT: secret })).toEqual({ status: 'error', metrics: { error: 'gsc_unavailable' }, alerts: [], requests: 2 });
  });
});
