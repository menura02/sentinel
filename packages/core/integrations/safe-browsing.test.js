import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { check } from './safe-browsing.js';
import { createIntegration, runIntegrationsJob, validateIntegrationInput } from './index.js';
import { renderAlert } from '../alerts/messages.js';
import { computeScore } from '../security/score.js';
import { loadScoreInput } from '../score.js';

const t0 = Date.UTC(2026, 9, 1);
const config = { secret_name: 'GOOGLE_SB', api: 'safebrowsing' };

/** @type {ReturnType<typeof createTestD1>} */
let db;
let env;
beforeEach(() => {
  db = createTestD1();
  for (const [name, url, active] of [['Shop', 'https://shop.example/', 1], ['Blog', 'https://blog.example/x', 1], ['Old', 'https://old.example/', 0]]) {
    db.raw.prepare('INSERT INTO sites (name, url, active, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run(name, url, active);
  }
  env = { DB: db, GOOGLE_SB: 'key-1' };
});
const openUnsafe = () => db.raw.prepare("SELECT site_id FROM findings WHERE kind = 'unsafe' AND resolved_at IS NULL").all().map((r) => r.site_id);

describe('safe browsing v5', () => {
  it('checks every active site in one request and flags matches by host', async () => {
    const fetchMock = vi.fn(async (url) => {
      const u = new URL(url);
      expect(u.origin + u.pathname).toBe('https://safebrowsing.googleapis.com/v5/urls:search');
      expect(u.searchParams.get('key')).toBe('key-1');
      expect(u.searchParams.getAll('urls')).toEqual(['https://shop.example/', 'https://blog.example/x']);
      return Response.json({ threats: [{ url: 'blog.example/', threatTypes: ['SOCIAL_ENGINEERING'] }, { url: 'https://blog.example/x', threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING'] }], cacheDuration: '300s' });
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await check(config, env, { now: t0 });
    expect(result).toEqual({
      status: 'warn',
      metrics: { api: 'safebrowsing', checked: 2, flagged: [{ site_id: 2, site: 'Blog', threats: ['MALWARE', 'SOCIAL_ENGINEERING'] }] },
      alerts: [{ key: 'unsafe:2', code: 'flagged_unsafe', params: { site: 'Blog', threats: 'MALWARE, SOCIAL_ENGINEERING' } }],
      requests: 1,
    });
    expect(JSON.stringify(result)).not.toContain('key-1');
    expect(openUnsafe()).toEqual([2]);

    // the flag caps the grade
    db.raw.prepare("INSERT INTO site_state (site_id, headers, updated_at) VALUES (2, '[]', 0)").run();
    expect(computeScore(await loadScoreInput(db, 2)).issues[0]).toEqual({ weight: 'critical', code: 'flagged_unsafe', detail: 'google' });

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ cacheDuration: '300s' })));
    expect((await check(config, env, { now: t0 + 1 })).status).toBe('ok');
    expect(openUnsafe()).toEqual([]);
  });

  it('keeps findings when the API fails and reports a bad key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    expect((await check(config, env)).metrics).toEqual({ error: 'safebrowsing_unauthorized' });
    expect((await check(config, { DB: db })).metrics).toEqual({ error: 'missing_secret' });
  });
});

describe('web risk', () => {
  it('asks once per site and limits itself to one site when one is set', async () => {
    const fetchMock = vi.fn(async (url) => {
      const u = new URL(url);
      expect(u.origin + u.pathname).toBe('https://webrisk.googleapis.com/v1/uris:search');
      expect(u.searchParams.getAll('threatTypes')).toEqual(['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE']);
      return Response.json(u.searchParams.get('uri') === 'https://shop.example/' ? { threat: { threatTypes: ['MALWARE'], expireTime: 'x' } } : {});
    });
    vi.stubGlobal('fetch', fetchMock);
    const all = await check({ ...config, api: 'webrisk' }, env);
    expect(all.requests).toBe(2);
    expect(all.metrics.flagged).toEqual([{ site_id: 1, site: 'Shop', threats: ['MALWARE'] }]);
    const one = await check({ ...config, api: 'webrisk' }, env, { site_id: 2 });
    expect(one).toMatchObject({ status: 'ok', requests: 1 });
  });
});

describe('through the integration runner', () => {
  it('validates input and alerts once per flagged site', async () => {
    expect(validateIntegrationInput({ type: 'safe_browsing', config: { secret_name: 'google_sb' } })).toEqual({ ok: true, value: { type: 'safe_browsing', site_id: null, config: { secret_name: 'GOOGLE_SB', api: 'safebrowsing' } } });
    expect(validateIntegrationInput({ type: 'safe_browsing', config: { secret_name: 'ALERT_X', api: 'other' } })).toEqual({ ok: false, errors: { secret_name: 'invalid_integration_secret', api: 'invalid' } });
    const input = validateIntegrationInput({ type: 'safe_browsing', config: { secret_name: 'GOOGLE_SB' } });
    await createIntegration(db, /** @type {any} */ (input).value, t0);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ threats: [{ url: 'https://shop.example/', threatTypes: ['MALWARE'] }] })));
    const { alerts } = await runIntegrationsJob(env, t0, 20);
    expect(alerts.map((a) => a.payload)).toEqual([{ integration: 'safe_browsing', label: 'Google', code: 'flagged_unsafe', params: { site: 'Shop', threats: 'MALWARE' } }]);
    const text = renderAlert('integration', alerts[0].payload, 'tr').text;
    expect(text).toContain('"Shop" sitesini güvenli değil olarak işaretledi (MALWARE)');
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
    expect((await runIntegrationsJob(env, t0 + 864e5, 20)).alerts).toMatchObject([{ type: 'resolved', siteId: 1, payload: { items: [{ kind: 'unsafe' }] } }]);
  });
});
