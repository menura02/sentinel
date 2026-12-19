import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { check, countBreaches } from './hibp.js';
import { createIntegration, runIntegrationsJob, validateIntegrationInput } from './index.js';
import { renderAlert } from '../alerts/messages.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 7, 1);
const env = { HIBP_API_KEY: 'k-123' };
const config = { secret_name: 'HIBP_API_KEY', domain: 'shop.example' };

/** @param {{ latest?: string | number, domain?: object | number }} answers */
function hibp(answers) {
  return vi.fn(async (url, init) => {
    const u = new URL(url);
    if (u.hostname !== 'haveibeenpwned.com') throw new Error(`unexpected ${url}`);
    expect(init.headers['User-Agent']).toMatch(/Sentinel/);
    if (u.pathname === '/api/v3/latestBreach') {
      expect(init.headers['hibp-api-key']).toBeUndefined();
      return typeof answers.latest === 'number' ? new Response('', { status: answers.latest }) : Response.json({ Name: answers.latest, AddedDate: '2026-07-30T00:00:00Z' });
    }
    if (u.pathname === '/api/v3/breachedDomain/shop.example') {
      expect(init.headers['hibp-api-key']).toBe('k-123');
      return typeof answers.domain === 'number' ? new Response('', { status: answers.domain }) : Response.json(answers.domain);
    }
    throw new Error(`unexpected ${url}`);
  });
}

describe('countBreaches', () => {
  it('counts addresses per breach without keeping aliases', () => {
    const counts = countBreaches({ alice: ['Adobe'], bob: ['Adobe', 'Gawker'], bad: 'x', '<x>': ['<script>'] });
    expect(counts).toEqual({ Adobe: 2, Gawker: 1 });
  });
});

describe('hibp check', () => {
  it('searches the domain on the first run and reports each breach', async () => {
    vi.stubGlobal('fetch', hibp({ latest: 'NewSite', domain: { alice: ['Adobe'], bob: ['Adobe', 'Gawker'] } }));
    const result = await check(config, env);
    expect(result).toEqual({
      status: 'warn',
      metrics: { latest_breach: 'NewSite', breaches: { Adobe: 2, Gawker: 1 }, addresses: 3 },
      alerts: [
        { key: 'breach:Adobe', code: 'hibp_breach', params: { breach: 'Adobe', count: '2' } },
        { key: 'breach:Gawker', code: 'hibp_breach', params: { breach: 'Gawker', count: '1' } },
      ],
      requests: 2,
    });
    expect(JSON.stringify(result)).not.toContain('alice');
  });

  it('skips the paid search while no new breach has been added', async () => {
    const fetchMock = hibp({ latest: 'NewSite', domain: 500 });
    vi.stubGlobal('fetch', fetchMock);
    const result = await check(config, env, { previous: { latest_breach: 'NewSite', breaches: { Adobe: 2 } } });
    expect(result.requests).toBe(1);
    expect(result.alerts).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps API errors', async () => {
    for (const [status, error] of [[401, 'hibp_unauthorized'], [403, 'hibp_unverified'], [429, 'hibp_unavailable']]) {
      vi.stubGlobal('fetch', hibp({ latest: 'X', domain: status }));
      expect((await check(config, env)).metrics).toEqual({ error });
    }
    vi.stubGlobal('fetch', hibp({ latest: 'X', domain: 404 }));
    expect(await check(config, env)).toMatchObject({ status: 'ok', metrics: { breaches: {}, addresses: 0 } });
    vi.stubGlobal('fetch', hibp({ latest: 503 }));
    expect((await check(config, env)).metrics).toEqual({ error: 'hibp_unavailable' });
    expect((await check(config, {})).metrics).toEqual({ error: 'missing_secret' });
  });
});

describe('hibp through the integration runner', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  beforeEach(() => {
    db = createTestD1();
  });

  it('validates the secret name and the domain', () => {
    expect(validateIntegrationInput({ type: 'hibp', config: { secret_name: 'hibp_api_key', domain: 'Shop.example' } })).toEqual({ ok: true, value: { type: 'hibp', site_id: null, config: { domain: 'shop.example', secret_name: 'HIBP_API_KEY' } } });
    expect(validateIntegrationInput({ type: 'hibp', config: { secret_name: 'ALERT_X', domain: '' } })).toEqual({ ok: false, errors: { domain: 'invalid_domain', secret_name: 'invalid_integration_secret' } });
  });

  it('alerts once per breach and only on new ones later', async () => {
    const input = validateIntegrationInput({ type: 'hibp', config });
    await createIntegration(db, /** @type {any} */ (input).value, t0);
    vi.stubGlobal('fetch', hibp({ latest: 'A', domain: { alice: ['Adobe'] } }));
    const first = await runIntegrationsJob({ DB: db, ...env }, t0, 10);
    expect(first.alerts.map((a) => a.payload.params.breach)).toEqual(['Adobe']);

    vi.stubGlobal('fetch', hibp({ latest: 'A', domain: 500 }));
    expect(await runIntegrationsJob({ DB: db, ...env }, t0 + DAY, 10)).toEqual({ requests: 1, alerts: [] });

    vi.stubGlobal('fetch', hibp({ latest: 'B', domain: { alice: ['Adobe', 'NewLeak'], bob: ['NewLeak'] } }));
    const third = await runIntegrationsJob({ DB: db, ...env }, t0 + 2 * DAY, 10);
    expect(third.alerts.map((a) => a.payload.params)).toEqual([{ breach: 'NewLeak', count: '2' }]);
  });
});

describe('hibp_breach message', () => {
  it('names the breach in both languages', () => {
    const payload = { integration: 'hibp', label: 'shop.example', code: 'hibp_breach', params: { breach: 'NewLeak', count: '2' } };
    expect(renderAlert('integration', payload, 'en').text).toContain('2 email addresses on the domain appear in the "NewLeak" data breach');
    expect(renderAlert('integration', payload, 'tr').text).toContain('"NewLeak" veri sızıntısında');
  });
});
