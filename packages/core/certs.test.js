import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { listCertBaseline, reviewCertEntry, runCertWatchJob } from './certs.js';
import { check, issuerOrg, parseRows, registeredDomain, subdomainsOf } from './security/ct.js';
import { renderAlert } from './alerts/messages.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 0, 2);
const LE = 'C=US, O=Let\'s Encrypt, CN=R11';
const LE2 = 'C=US, O=Let\'s Encrypt, CN=E6';
const OTHER = 'C=XX, O=Shady CA Ltd, CN=Shady RSA';

const row = (issuer, names) => ({ issuer_name: issuer, name_value: names.join('\n'), not_before: '2026-01-01T00:00:00', not_after: '2026-03-01T00:00:00' });

/** @param {any[] | number | string} answer */
function crt(answer) {
  return vi.fn(async (url) => {
    const u = new URL(url);
    if (u.hostname !== 'crt.sh') throw new Error(`unexpected ${url}`);
    if (typeof answer === 'number') return new Response('busy', { status: answer });
    return new Response(typeof answer === 'string' ? answer : JSON.stringify(answer));
  });
}

describe('ct helpers', () => {
  it('finds the registered domain', () => {
    expect(registeredDomain('https://www.shop.example.com/')).toBe('example.com');
    expect(registeredDomain('https://magaza.ornek.com.tr/')).toBe('ornek.com.tr');
    expect(registeredDomain('https://example.co.uk')).toBe('example.co.uk');
    expect(registeredDomain('https://site.pages.dev/')).toBeNull();
    expect(registeredDomain('https://user.github.io/')).toBeNull();
    expect(registeredDomain('https://192.0.2.1/')).toBeNull();
    expect(registeredDomain('https://com.tr/')).toBeNull();
  });
  it('keeps the issuing organization only', () => {
    expect(issuerOrg(LE)).toBe("Let's Encrypt");
    expect(issuerOrg('C=US, O="DigiCert, Inc.", CN=DigiCert TLS')).toBe('DigiCert');
    expect(issuerOrg('CN=Only Name')).toBe('Only Name');
  });
  it('lists subdomains without wildcards, the apex or other domains', () => {
    expect(subdomainsOf('*.example.com\nexample.com\nWWW.example.com\nevil.com\nfooexample.com\nbad name.example.com', 'example.com')).toEqual(['www.example.com']);
  });
  it('closes a cut-off answer after its last full row', () => {
    expect(parseRows('[{"a":1},{"a":2},{"a"')).toEqual([{ a: 1 }, { a: 2 }]);
    expect(parseRows('<html>')).toBeNull();
    expect(parseRows('')).toEqual([]);
  });
  it('queries all names under the domain and skips http sites', async () => {
    const fetchMock = crt([row(LE, ['www.example.com', 'example.com']), row(LE2, ['*.example.com'])]);
    vi.stubGlobal('fetch', fetchMock);
    const { metrics } = await check({ url: 'https://www.example.com/' });
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get('q')).toBe('%.example.com');
    expect(metrics).toMatchObject({ domain: 'example.com', issuers: ["Let's Encrypt"], subdomains: ['www.example.com'], requests: 1 });
    expect((await check({ url: 'http://www.example.com/' })).metrics.requests).toBe(0);
  });
});

describe('runCertWatchJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  beforeEach(() => {
    db = createTestD1();
  });
  function addSite(url = 'https://www.example.com/') {
    const id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', ?, 0, 0)").run(url).lastInsertRowid);
    db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(id);
    return id;
  }
  const baseline = (id) => db.raw.prepare('SELECT kind, value, status FROM cert_baseline WHERE site_id = ? ORDER BY kind, value').all(id).map((r) => `${r.kind} ${r.value} ${r.status}`);

  it('records the first scan silently, then alerts on a new issuer and new subdomains', async () => {
    const id = addSite();
    vi.stubGlobal('fetch', crt([row(LE, ['www.example.com', 'example.com'])]));
    expect(await runCertWatchJob({ DB: db }, t0, 10)).toEqual({ requests: 1, alerts: [] });
    expect(baseline(id)).toEqual(["issuer Let's Encrypt approved", 'subdomain www.example.com known']);

    vi.stubGlobal('fetch', crt([row(LE2, ['www.example.com']), row(OTHER, ['login.example.com']), row(LE, ['dev.example.com'])]));
    const { alerts } = await runCertWatchJob({ DB: db }, t0 + DAY, 10);
    expect(alerts).toEqual([{
      dedupKey: `unexpected_cert:${id}:${t0 + DAY}`,
      type: 'unexpected_cert',
      siteId: id,
      payload: { domain: 'example.com', issuers: ['Shady CA Ltd'], subdomains: ['dev.example.com', 'login.example.com'], more: 0 },
    }]);
    expect(baseline(id)).toContain('issuer Shady CA Ltd pending');

    // the same answer the next day: nothing new
    expect((await runCertWatchJob({ DB: db }, t0 + 2 * DAY, 10)).alerts).toEqual([]);

    expect(await reviewCertEntry(db, id, 'issuer', 'Shady CA Ltd', 'approve', t0)).toBe(true);
    expect(await reviewCertEntry(db, id, 'subdomain', 'dev.example.com', 'approve', t0)).toBe(false);
    expect(await reviewCertEntry(db, id, 'subdomain', 'dev.example.com', 'remove', t0)).toBe(true);
    const entries = await listCertBaseline(db, id);
    expect(entries.filter((e) => e.kind === 'issuer').map((e) => e.status)).toEqual(['approved', 'approved']);
  });

  it('keeps the baseline on lookup errors and retries after six hours', async () => {
    const id = addSite();
    vi.stubGlobal('fetch', crt(502));
    expect(await runCertWatchJob({ DB: db }, t0, 10)).toEqual({ requests: 1, alerts: [] });
    expect(await runCertWatchJob({ DB: db }, t0 + 36e5, 10)).toEqual({ requests: 0, alerts: [] });
    vi.stubGlobal('fetch', crt('<html>'));
    expect((await runCertWatchJob({ DB: db }, t0 + 7 * 36e5, 10)).requests).toBe(1);
    expect(baseline(id)).toEqual([]);
  });

  it('needs one request of budget', async () => {
    addSite();
    const fetchMock = crt([]);
    vi.stubGlobal('fetch', fetchMock);
    expect(await runCertWatchJob({ DB: db }, t0, 0)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('unexpected_cert message', () => {
  it('lists issuers and subdomains in both languages', () => {
    for (const lang of ['tr', 'en']) {
      const { text } = renderAlert('unexpected_cert', { site_name: 'Shop', domain: 'example.com', issuers: ['Shady CA Ltd'], subdomains: ['login.example.com'], more: 0 }, lang);
      expect(text).toContain('Shady CA Ltd');
      expect(text).toContain('login.example.com');
      expect(text).not.toContain('null');
    }
  });
});
