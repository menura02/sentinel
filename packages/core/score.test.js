import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { cleanScoreInput as clean, HEADER_VALUES } from '../../test/score-input.js';
import { computeScore, gradeDrop } from './security/score.js';
import { check as securityTxt, evaluate } from './security/securitytxt.js';
import { loadScoreInput, runScoreJob } from './score.js';
import { getSite, listSites } from './sites.js';
import { CHECK_IDS, RULES_VERSION } from './security/score-rules.js';
import { renderAlert, scoreIssue } from './alerts/messages.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 5, 10, 12);
const ALL_HEADERS = ['Strict-Transport-Security', 'Content-Security-Policy', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy'];

describe('computeScore', () => {
  it('gives a clean site A with 100 points', () => {
    expect(computeScore(clean())).toMatchObject({ grade: 'A', points: 100, issues: [] });
  });

  it('subtracts 15 per high, 5 per medium and 3 per low issue', () => {
    const score = computeScore(clean({ headers: ['X-Frame-Options'], security_txt: 'missing', cookies: [{ secure: true, httponly: false, samesite: 'Lax' }] }));
    // high: HSTS, CSP (30); medium: 3 headers + cookie (20); low: security.txt (3)
    expect(score.points).toBe(47);
    expect(score.grade).toBe('F');
    expect(score.issues.map((i) => `${i.weight}:${i.code}:${i.detail ?? ''}`)).toEqual([
      'high:header_missing:Strict-Transport-Security',
      'high:header_missing:Content-Security-Policy',
      'medium:header_missing:X-Content-Type-Options',
      'medium:header_missing:Referrer-Policy',
      'medium:header_missing:Permissions-Policy',
      'medium:weak_cookie:1',
      'low:security_txt_missing:',
    ]);
    expect(computeScore(clean({ security_txt: 'expired' })).grade).toBe('A');
    expect(computeScore(clean({ https_redirect_ok: 0 })).grade).toBe('B');
    expect(computeScore(clean({ url: 'http://shop.example/', headers: ALL_HEADERS.slice(1) })).grade).toBe('C');
  });

  it('caps the grade at F on any critical issue', () => {
    expect(computeScore(clean({ findings: [{ kind: 'exposed_file', severity: 'critical', subject: '/.env' }] }))).toMatchObject({ grade: 'F', points: 100 });
    expect(computeScore(clean({ scripts_pending: 2 })).grade).toBe('F');
  });

  it('waits for the first page check', () => {
    expect(computeScore(clean({ headers: null }))).toBeNull();
  });

  it('measures drops in letters', () => {
    expect(gradeDrop('A', 'C')).toBe(2);
    expect(gradeDrop('C', 'A')).toBe(0);
    expect(gradeDrop(null, 'F')).toBe(0);
  });
});

describe('security.txt', () => {
  it('needs a Contact line and an unexpired Expires date', () => {
    expect(evaluate('Contact: mailto:security@shop.example\nExpires: 2027-01-01T00:00:00Z\n', t0)).toBe('ok');
    expect(evaluate('Contact: https://shop.example/security\nExpires: 2026-01-01T00:00:00Z', t0)).toBe('expired');
    expect(evaluate('<!doctype html><p>Contact: us</p>', t0)).toBeNull();
    expect(evaluate('Hello', t0)).toBeNull();
  });

  it('tries the well-known path, then the root', async () => {
    const fetchMock = vi.fn(async (url) =>
      url.endsWith('/.well-known/security.txt') ? new Response('<html>', { status: 200 }) : new Response('Contact: mailto:a@shop.example\n'));
    vi.stubGlobal('fetch', fetchMock);
    expect((await securityTxt({ url: 'https://shop.example/a' }, {}, { now: t0 })).metrics).toEqual({ security_txt: 'ok', requests: 2 });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual(['https://shop.example/.well-known/security.txt', 'https://shop.example/security.txt']);
  });

  it('reports missing on 404 and unknown when the site cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    expect((await securityTxt({ url: 'https://shop.example/' })).metrics.security_txt).toBe('missing');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x'); }));
    expect((await securityTxt({ url: 'https://shop.example/' })).metrics.security_txt).toBeNull();
  });
});

describe('runScoreJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let id;
  beforeEach(() => {
    db = createTestD1();
    id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
    db.raw.prepare("INSERT INTO site_state (site_id, headers, cookies, version_leaks, https_redirect_ok, updated_at) VALUES (?, ?, '[]', '[]', 1, 0)").run(id, JSON.stringify(ALL_HEADERS));
    db.raw.prepare('UPDATE site_state SET header_values = ?').run(JSON.stringify(HEADER_VALUES));
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      if (!String(url).startsWith('https://cloudflare-dns.com/')) return new Response('Contact: mailto:a@shop.example\n');
      const data = String(url).includes('_dmarc') ? '"v=DMARC1; p=reject"' : '"v=spf1 -all"';
      return Response.json({ Status: 0, Answer: [{ type: 16, data }] });
    }));
  });
  const scores = () => db.raw.prepare('SELECT day, grade, points FROM scores WHERE site_id = ? ORDER BY day').all(id).map((r) => `${r.day} ${r.grade} ${r.points}`);

  it('grades once a day and alerts when the grade falls', async () => {
    expect(await runScoreJob({ DB: db }, t0, 10)).toEqual({ requests: 3, alerts: [] });
    expect(scores()).toEqual(['2026-06-10 A 100']);
    expect(await runScoreJob({ DB: db }, t0 + 3600e3, 10)).toEqual({ requests: 0, alerts: [] });

    db.raw.prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen) VALUES (?, 'exposed_file', '/.env', 'critical', 0, 0)").run(id);
    const { alerts } = await runScoreJob({ DB: db }, t0 + DAY, 10);
    expect(alerts).toEqual([{
      dedupKey: `score_dropped:${id}:2026-06-11`,
      type: 'score_dropped',
      siteId: id,
      payload: { from: 'A', to: 'F', points: 100, issues: [{ weight: 'critical', code: 'exposed_file', detail: '/.env' }] },
    }]);
    expect(scores()).toEqual(['2026-06-10 A 100', '2026-06-11 F 100']);

    db.raw.prepare('UPDATE findings SET resolved_at = 1').run();
    expect((await runScoreJob({ DB: db }, t0 + 2 * DAY, 10)).alerts).toEqual([]);
    expect(scores().at(-1)).toBe('2026-06-12 A 100');
  });

  it('skips sites whose page has not been checked and waits for budget', async () => {
    db.raw.prepare('UPDATE site_state SET headers = NULL').run();
    expect(await runScoreJob({ DB: db }, t0, 10)).toEqual({ requests: 0, alerts: [] });
    db.raw.prepare("UPDATE site_state SET headers = '[]'").run();
    expect(await runScoreJob({ DB: db }, t0, 7)).toEqual({ requests: 0, alerts: [] });
  });

  it('reads pending reviews, findings and the DMARC policy', async () => {
    db.raw.prepare("INSERT INTO script_baseline (site_id, domain, status, first_seen, last_seen) VALUES (?, 'x.example', 'pending', 0, 0)").run(id);
    db.raw.prepare("INSERT INTO cert_baseline (site_id, kind, value, status, first_seen, last_seen, approved_at) VALUES (?, 'issuer', 'Shady', 'pending', 0, 0, NULL)").run(id);
    db.raw.prepare("INSERT INTO integrations (type, site_id, config, enabled, status, metrics, created_at) VALUES ('email_dns', ?, '{}', 1, 'warn', '{\"dmarc_policy\":\"none\"}', 0)").run(id);
    const input = await loadScoreInput(db, id, t0);
    expect(input).toMatchObject({ scripts_pending: 1, certs_pending: 1, email_integration: { spf: 'missing', dmarc: 'none' }, https_redirect_ok: 1 });
  });

  it('counts pending page resources, but not those of a script domain already waiting', async () => {
    db.raw.prepare("INSERT INTO script_baseline (site_id, domain, status, first_seen, last_seen) VALUES (?, 'x.example', 'pending', 0, 0)").run(id);
    const add = db.raw.prepare("INSERT INTO page_resources (site_id, kind, key, host, status, first_seen, last_seen) VALUES (?, ?, ?, ?, 'pending', 0, 0)");
    add.run(id, 'script', 'x.example/a.js', 'x.example');
    add.run(id, 'form', 'pay.example', 'pay.example');
    expect(await loadScoreInput(db, id, t0)).toMatchObject({ scripts_pending: 1, resources_pending: 1 });
  });

  it('stores every item and shows it on the site, but not in the list', async () => {
    await runScoreJob({ DB: db }, t0, 10);
    const site = /** @type {any} */ (await getSite(db, id));
    expect(site.score.checks.map((c) => c.id)).toEqual(CHECK_IDS);
    expect(site.score.checks.find((c) => c.id === 'spf')).toEqual({ id: 'spf', result: 'pass', weight: 'medium', lost: 0 });
    expect((await listSites(db))[0].score).not.toHaveProperty('checks');
  });

  it('does not report a drop that comes from new rules', async () => {
    db.raw.prepare("INSERT INTO scores (site_id, day, grade, points, issues) VALUES (?, '2026-06-09', 'A', 100, '[]')").run(id);
    db.raw.prepare("UPDATE site_state SET headers = '[]'").run();
    expect((await runScoreJob({ DB: db }, t0, 10)).alerts).toEqual([]);
    expect(scores().at(-1)).toMatch(/^2026-06-10 F/);
    expect(db.raw.prepare("SELECT rules_version AS v FROM scores WHERE day = '2026-06-10'").get().v).toBe(RULES_VERSION);
  });

  it('keeps the last SPF and DMARC result when DNS does not answer', async () => {
    await runScoreJob({ DB: db }, t0, 10);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('x'); }));
    await runScoreJob({ DB: db }, t0 + DAY, 10);
    expect((await loadScoreInput(db, id, t0 + DAY))?.email_auth).toEqual({ domain: 'shop.example', spf: 'ok', dmarc: 'reject', checked_at: t0 });
  });
});

describe('score_dropped message', () => {
  it('lists the main issues in both languages', () => {
    const payload = { site_name: 'Shop', from: 'A', to: 'F', points: 100, issues: [{ weight: 'critical', code: 'exposed_file', detail: '/.env' }] };
    expect(renderAlert('score_dropped', payload, 'en').text).toContain('Publicly reachable file: /.env');
    expect(renderAlert('score_dropped', payload, 'tr').text).toContain('A → F');
    expect(scoreIssue('en', { code: 'unknown_code' })).toBe('unknown_code');
  });
});
