import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyCache } from '../../../../packages/core/access.js';
import { AUD, claims, createSigner, TEAM } from '../../../../test/jwt.js';
import { onRequest as middleware } from './_middleware.js';
import { onRequestPost as testChannel } from './channels/[id]/test.js';
import { onRequestPut as maintenance } from './sites/[id]/maintenance.js';
import * as sitesRoute from './sites/index.js';
import * as siteRoute from './sites/[id]/index.js';
import * as channelsRoute from './channels/index.js';
import * as channelRoute from './channels/[id]/index.js';
import * as scriptsRoute from './sites/[id]/scripts.js';
import * as scriptFilesRoute from './sites/[id]/script-files.js';
import * as resourcesRoute from './sites/[id]/resources.js';
import * as detailRoute from './sites/[id]/detail.js';
import * as seriesRoute from './sites/[id]/series.js';
import * as dnsRoute from './sites/[id]/dns.js';
import * as certsRoute from './sites/[id]/certs.js';
import * as spamRoute from './settings/spam-keywords.js';
import * as exportRoute from './sites/[id]/export.js';
import * as screenshotRoute from './incidents/[id]/screenshot.js';
import * as integrationsRoute from './integrations/index.js';
import * as integrationRoute from './integrations/[id]/index.js';
import * as heartbeatsRoute from './heartbeats/index.js';
import * as heartbeatRoute from './heartbeats/[id]/index.js';
import * as workerRoute from './worker.js';
import * as alertsRoute from './settings/alerts.js';
import * as secondRoute from './settings/second-location.js';
import * as portsRoute from './ports/index.js';
import * as portRoute from './ports/[id]/index.js';
import * as windowsRoute from './maintenance-windows/index.js';
import * as windowRoute from './maintenance-windows/[id]/index.js';
import { createTestD1 } from '../../../../test/d1.js';

let signer;
let token;

beforeAll(async () => {
  signer = await createSigner();
});

beforeEach(async () => {
  resetKeyCache();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(signer.jwks)));
  token = await signer.sign(claims(Date.now()));
});

function context({ auth = true, id = '1', worker } = {}) {
  const headers = auth ? { 'Cf-Access-Jwt-Assertion': token } : {};
  return {
    request: new Request(`https://panel.example/api/channels/${id}/test`, { method: 'POST', headers }),
    env: { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, WORKER: worker ?? { fetch: vi.fn(async () => Response.json({ ok: true })) } },
    params: { id },
    data: {},
    next: vi.fn(async () => Response.json({ hello: 1 })),
  };
}

describe('api middleware', () => {
  it('rejects requests without a valid Access token', async () => {
    const ctx = context({ auth: false });
    const response = await middleware(ctx);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'unauthorized' });
    expect(ctx.next).not.toHaveBeenCalled();
  });

  it('passes valid requests on and disables caching', async () => {
    const ctx = context();
    const response = await middleware(ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(ctx.data.user).toEqual({ email: 'me@example.com' });
  });
});

describe('POST /api/channels/:id/test', () => {
  it('asks the worker to send a test message', async () => {
    const ctx = context({ id: '7' });
    const response = await testChannel(ctx);
    expect(await response.json()).toEqual({ ok: true });
    expect(ctx.env.WORKER.fetch).toHaveBeenCalledWith('https://sentinel-worker/channels/7/test', { method: 'POST' });
  });

  it('checks the Access token itself', async () => {
    expect((await testChannel(context({ auth: false }))).status).toBe(401);
  });

  it('rejects a non-numeric id', async () => {
    const ctx = context({ id: '1;drop' });
    expect((await testChannel(ctx)).status).toBe(400);
    expect(ctx.env.WORKER.fetch).not.toHaveBeenCalled();
  });

  it('passes on only a safe error code', async () => {
    const worker = { fetch: vi.fn(async () => Response.json({ ok: false, error: 'telegram_http_400', secret: 'x' })) };
    expect(await (await testChannel(context({ worker }))).json()).toEqual({ ok: false, error: 'telegram_http_400' });
    worker.fetch.mockImplementation(async () => Response.json({ ok: false, error: 'chat 12345 <b>' }));
    expect(await (await testChannel(context({ worker }))).json()).toEqual({ ok: false, error: 'unknown_error' });
  });

  it('returns 404 for an unknown channel and 502 when the worker is unreachable', async () => {
    const notFound = { fetch: vi.fn(async () => Response.json({ ok: false, error: 'not_found' }, { status: 404 })) };
    expect((await testChannel(context({ worker: notFound }))).status).toBe(404);
    const broken = { fetch: vi.fn(async () => { throw new Error('down'); }) };
    expect((await testChannel(context({ worker: broken }))).status).toBe(502);
  });
});

describe('PUT /api/sites/:id/maintenance', () => {
  function put(db, { id = '1', body = { enabled: true }, auth = true } = {}) {
    const headers = { 'Content-Type': 'application/json', ...(auth ? { 'Cf-Access-Jwt-Assertion': token } : {}) };
    return maintenance({
      request: new Request(`https://panel.example/api/sites/${id}/maintenance`, { method: 'PUT', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }),
      env: { DB: db, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD },
      params: { id },
      data: {},
    });
  }

  it('turns maintenance on and off', async () => {
    const db = createTestD1();
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    expect(await (await put(db)).json()).toEqual({ ok: true, maintenance: true });
    expect(db.raw.prepare('SELECT maintenance FROM sites').get().maintenance).toBe(1);
    await put(db, { body: { enabled: false } });
    expect(db.raw.prepare('SELECT maintenance FROM sites').get().maintenance).toBe(0);
  });

  it('validates the request', async () => {
    const db = createTestD1();
    expect((await put(db, { auth: false })).status).toBe(401);
    expect((await put(db, { id: 'x' })).status).toBe(400);
    expect((await put(db, { body: 'not json' })).status).toBe(400);
    expect((await put(db, { body: { enabled: 'yes' } })).status).toBe(400);
    expect((await put(db, { id: '42' })).status).toBe(404);
  });
});

describe('sites and channels API', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  beforeEach(() => {
    db = createTestD1();
  });

  function call(handler, { method = 'GET', body, params = {}, auth = true, url = 'https://panel.example/api/x' } = {}) {
    const headers = { 'Content-Type': 'application/json', ...(auth ? { 'Cf-Access-Jwt-Assertion': token } : {}) };
    const init = { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
    return handler({ request: new Request(url, init), env: { DB: db, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD }, params, data: {} });
  }

  it('requires a valid Access token on every route', async () => {
    for (const handler of [sitesRoute.onRequestGet, sitesRoute.onRequestPost, siteRoute.onRequestPut, siteRoute.onRequestDelete, channelsRoute.onRequestGet, channelsRoute.onRequestPost, channelRoute.onRequestDelete]) {
      expect((await call(handler, { auth: false, method: 'POST', body: {}, params: { id: '1' } })).status).toBe(401);
    }
  });

  it('adds, lists, edits, pauses and removes a site', async () => {
    const created = await call(sitesRoute.onRequestPost, { method: 'POST', body: { name: 'Shop', url: 'https://shop.example', interval_min: 15 } });
    expect(created.status).toBe(201);
    const { site } = await created.json();
    expect(site).toMatchObject({ name: 'Shop', url: 'https://shop.example/', interval_min: 15, status: 'UNKNOWN', cookies: null, version_leaks: null, https_redirect_ok: null });

    expect((await (await call(sitesRoute.onRequestGet)).json()).sites).toHaveLength(1);

    const edited = await call(siteRoute.onRequestPut, { method: 'PUT', params: { id: String(site.id) }, body: { name: 'Shop 2', active: false } });
    expect((await edited.json()).site).toMatchObject({ name: 'Shop 2', active: false, status: 'PAUSED' });

    expect((await call(siteRoute.onRequestDelete, { method: 'DELETE', params: { id: String(site.id) } })).status).toBe(200);
    expect((await call(siteRoute.onRequestDelete, { method: 'DELETE', params: { id: String(site.id) } })).status).toBe(404);
  });

  it('refuses sites on a private network, by address and by name', async () => {
    const add = (url) => call(sitesRoute.onRequestPost, { method: 'POST', body: { name: 'x', url } });
    for (const url of ['http://127.0.0.1/', 'http://127.1/', 'http://localhost:8080/', 'http://192.168.1.1/', 'http://169.254.169.254/', 'http://[::1]/', 'http://nas.local/']) {
      const response = await add(url);
      expect(response.status, url).toBe(422);
      expect(await response.json(), url).toEqual({ error: 'validation', fields: { url: 'private_address' } });
    }
    const { site } = await (await add('https://shop.example')).json();

    const real = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      const u = new URL(String(url?.url ?? url));
      if (u.hostname !== 'cloudflare-dns.com') return real(url, init);
      return Response.json({ Status: 0, Answer: u.searchParams.get('type') === 'A' ? [{ type: 1, data: '10.0.0.5' }] : [] });
    }));
    expect((await add('https://inside.example')).status).toBe(422);
    const edit = (body) => call(siteRoute.onRequestPut, { method: 'PUT', params: { id: String(site.id) }, body });
    expect(await (await edit({ url: 'https://inside.example' })).json()).toEqual({ error: 'validation', fields: { url: 'private_address' } });
    expect((await edit({ name: 'Renamed' })).status).toBe(200);
    vi.stubGlobal('fetch', real);
  });

  it('lists what the page loads and takes reviews', async () => {
    db.raw.prepare("INSERT INTO sites (id, name, url, created_at, updated_at) VALUES (1, 'a', 'https://a.example', 0, 0)").run();
    db.raw.prepare("INSERT INTO page_resources (site_id, kind, key, host, sample, status, first_seen, last_seen) VALUES (1, 'script', 'a.example/x.js', 'a.example', 'https://a.example/x.js', 'pending', 1, 1)").run();
    const get = async () => (await (await call(resourcesRoute.onRequestGet, { params: { id: '1' } })).json()).resources;
    const post = (body) => call(resourcesRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body });
    expect(await get()).toMatchObject([{ kind: 'script', key: 'a.example/x.js', status: 'pending', changed: false }]);
    const items = [{ kind: 'script', key: 'a.example/x.js' }];
    for (const body of [{}, { action: 'approve' }, { action: 'approve', items: [] }, { action: 'approve', items: [null] }, { action: 'approve', items: [{ kind: 'script' }] }, { action: 'drop', items }, { action: 'approve', items: Array(301).fill(items[0]) }]) {
      expect((await post(body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect(await (await post({ action: 'approve', items })).json()).toEqual({ ok: true, reviewed: 1 });
    expect((await post({ action: 'approve', items })).status).toBe(404);
    expect((await get())[0].status).toBe('approved');
  });

  it('serves the site detail page data', async () => {
    expect((await call(detailRoute.onRequestGet, { auth: false, params: { id: '1' } })).status).toBe(401);
    expect((await call(detailRoute.onRequestGet, { params: { id: '1' } })).status).toBe(404);
    const created = await (await call(sitesRoute.onRequestPost, { method: 'POST', body: { name: 'Shop', url: 'https://shop.example' } })).json();
    const response = await call(detailRoute.onRequestGet, { params: { id: String(created.site.id) } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.site).toMatchObject({ name: 'Shop' });
    expect(body.uptime).toHaveLength(30);
    expect(body).toMatchObject({ response: [], incidents: [], p95_ms: null });
  });

  it('serves longer chart periods, only the ones on offer', async () => {
    const { site } = await (await call(sitesRoute.onRequestPost, { method: 'POST', body: { name: 'Shop', url: 'https://shop.example' } })).json();
    const get = (query, id = String(site.id)) => call(seriesRoute.onRequestGet, { params: { id }, url: `https://panel.example/api/sites/${id}/series?${query}` });
    expect((await call(seriesRoute.onRequestGet, { auth: false, params: { id: '1' } })).status).toBe(401);
    for (const query of ['', 'type=response', 'type=response&days=365', 'type=uptime&days=7', 'type=uptime&days=toString', 'type=other&days=90']) expect((await get(query)).status, query).toBe(400);
    expect((await get('type=response&days=7', '999')).status).toBe(404);
    expect(await (await get('type=response&days=90')).json()).toMatchObject({ days: 90, points: [] });
    expect((await (await get('type=uptime&days=365')).json()).bars).toHaveLength(52);
  });

  it('stores the channels chosen for a site', async () => {
    const a = (await (await call(channelsRoute.onRequestPost, { method: 'POST', body: { type: 'telegram', name: 'Client', secret_name: 'ALERT_TELEGRAM_CLIENT', is_default: false } })).json()).channel;
    const b = (await (await call(channelsRoute.onRequestPost, { method: 'POST', body: { type: 'email', name: 'Ops', secret_name: 'ALERT_EMAIL_OPS' } })).json()).channel;
    expect(a.is_default).toBe(false);
    expect(b.is_default).toBe(true);

    const created = await call(sitesRoute.onRequestPost, { method: 'POST', body: { name: 'Client', url: 'https://client.example', channel_ids: [b.id, a.id, a.id, 999] } });
    const { site } = await created.json();
    expect(site.channel_ids).toEqual([a.id, b.id]);

    const edited = await call(siteRoute.onRequestPut, { method: 'PUT', params: { id: String(site.id) }, body: { channel_ids: [a.id] } });
    expect((await edited.json()).site.channel_ids).toEqual([a.id]);
    expect((await (await call(channelsRoute.onRequestGet)).json()).channels.map((c) => c.site_count)).toEqual([1, 0]);

    const renamed = await call(siteRoute.onRequestPut, { method: 'PUT', params: { id: String(site.id) }, body: { name: 'Client 2' } });
    expect((await renamed.json()).site.channel_ids).toEqual([a.id]);

    const cleared = await call(siteRoute.onRequestPut, { method: 'PUT', params: { id: String(site.id) }, body: { channel_ids: [] } });
    expect((await cleared.json()).site.channel_ids).toEqual([]);

    const bad = await call(sitesRoute.onRequestPost, { method: 'POST', body: { name: 'x', url: 'https://x.example', channel_ids: ['1'] } });
    expect(await bad.json()).toEqual({ error: 'validation', fields: { channel_ids: 'invalid' } });
  });

  it('adds, lists and removes integrations', async () => {
    expect((await call(integrationsRoute.onRequestGet, { auth: false })).status).toBe(401);
    const bad = await call(integrationsRoute.onRequestPost, { method: 'POST', body: { type: 'email_dns', config: { domain: 'https://x' } } });
    expect(await bad.json()).toEqual({ error: 'validation', fields: { domain: 'invalid_domain' } });
    const unknownSite = await call(integrationsRoute.onRequestPost, { method: 'POST', body: { type: 'domain_expiry', site_id: 5, config: { domain: 'a.example' } } });
    expect(await unknownSite.json()).toEqual({ error: 'validation', fields: { site_id: 'invalid' } });
    const created = await call(integrationsRoute.onRequestPost, { method: 'POST', body: { type: 'domain_expiry', config: { domain: 'A.example' } } });
    expect(created.status).toBe(201);
    const { integrations } = await (await call(integrationsRoute.onRequestGet)).json();
    expect(integrations).toEqual([expect.objectContaining({ type: 'domain_expiry', config: { domain: 'a.example' }, status: null, open_alerts: [] })]);
    expect((await call(integrationRoute.onRequestDelete, { method: 'DELETE', params: { id: String(integrations[0].id) } })).status).toBe(200);
  });

  it('rejects invalid sites with field errors', async () => {
    const response = await call(sitesRoute.onRequestPost, { method: 'POST', body: { name: 'x', url: 'javascript:alert(1)' } });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: 'validation', fields: { url: 'invalid_url' } });
    expect((await call(siteRoute.onRequestPut, { method: 'PUT', params: { id: '1' }, body: {} })).status).toBe(400);
    expect((await call(siteRoute.onRequestPut, { method: 'PUT', params: { id: '0' }, body: { name: 'a' } })).status).toBe(400);
  });

  it('creates heartbeats, returns the token once and never lists it', async () => {
    const created = await call(heartbeatsRoute.onRequestPost, { method: 'POST', body: { name: 'Backup', interval_min: 1440, grace_min: 30 } });
    expect(created.status).toBe(201);
    const { heartbeat, token } = await created.json();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(heartbeat).toMatchObject({ name: 'Backup', interval_min: 1440, grace_min: 30, state: 'NEW' });

    const listed = await (await call(heartbeatsRoute.onRequestGet)).text();
    expect(listed).not.toContain(token);
    expect(listed).not.toContain('token_hash');

    expect((await call(heartbeatsRoute.onRequestPost, { method: 'POST', body: { name: '', interval_min: 0 } })).status).toBe(422);
    expect((await call(heartbeatRoute.onRequestDelete, { method: 'DELETE', params: { id: String(heartbeat.id) } })).status).toBe(200);
    expect((await call(heartbeatsRoute.onRequestGet, { auth: false })).status).toBe(401);
  });

  it('lists and reviews script files', async () => {
    const url = 'https://a.example/app.js';
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    db.raw.prepare("INSERT INTO script_files (site_id, url, status, approved_hash, current_hash, first_seen, last_seen, changed_at) VALUES (1, ?, 'changed', ?, ?, 0, 5, 5)").run(url, 'a'.repeat(64), 'b'.repeat(64));
    const post = (body) => call(scriptFilesRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body });
    const list = async () => (await (await call(scriptFilesRoute.onRequestGet, { params: { id: '1' } })).json()).files;
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].scripts_pending).toBe(1);
    expect(await list()).toEqual([{ url, status: 'changed', first_seen: 0, last_seen: 5, changed_at: 5 }]);

    expect((await post({ url, action: 'nuke' })).status).toBe(400);
    expect((await post({ url: '', action: 'approve' })).status).toBe(400);
    expect((await post({ url: 'https://a.example/none.js', action: 'approve' })).status).toBe(404);
    expect((await post({ url, action: 'approve' })).status).toBe(200);
    expect((await list())[0].status).toBe('watched');
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].scripts_pending).toBe(0);
  });

  it('lists and reviews script domains', async () => {
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    db.raw.prepare("INSERT INTO script_baseline (site_id, domain, status, first_seen, last_seen) VALUES (1, 'evil.example', 'pending', 0, 0)").run();
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].scripts_pending).toBe(1);
    expect((await (await call(scriptsRoute.onRequestGet, { params: { id: '1' } })).json()).domains).toHaveLength(1);

    const approve = await call(scriptsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { domain: 'EVIL.example', action: 'approve' } });
    expect(approve.status).toBe(200);
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].scripts_pending).toBe(0);
    expect((await call(scriptsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { domain: 'x', action: 'nuke' } })).status).toBe(400);
    expect((await call(scriptsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { domain: 'x.example', action: 'remove' } })).status).toBe(404);
    expect((await call(scriptsRoute.onRequestGet, { auth: false, params: { id: '1' } })).status).toBe(401);
  });

  it('lists and reviews DNS records', async () => {
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    db.raw.prepare("INSERT INTO dns_baseline VALUES (1, 'NS', 'ns.evil.example', 'pending', 0, 0, NULL)").run();
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].dns_pending).toBe(1);
    db.raw.prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen) VALUES (1, 'exposed_file', '/.env', 'critical', 0, 0)").run();
    db.raw.prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen, resolved_at) VALUES (1, 'exposed_file', '/.git/HEAD', 'critical', 0, 0, 1)").run();
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].exposed_files).toEqual(['/.env']);
    db.raw.prepare(`INSERT INTO scores (site_id, day, grade, points, issues) VALUES (1, '2026-01-01', 'B', 85, '[]'), (1, '2026-01-02', 'F', 100, '[{"weight":"critical","code":"exposed_file","detail":"/.env"}]')`).run();
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].score).toEqual({ grade: 'F', points: 100, day: '2026-01-02', issues: [{ weight: 'critical', code: 'exposed_file', detail: '/.env' }] });
    expect((await (await call(dnsRoute.onRequestGet, { params: { id: '1' } })).json()).records).toHaveLength(1);
    expect((await call(dnsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { type: 'NS', value: 'ns.evil.example', action: 'approve' } })).status).toBe(200);
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].dns_pending).toBe(0);
    expect((await call(dnsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { type: 'TXT', value: 'x', action: 'approve' } })).status).toBe(400);
    expect((await call(dnsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { type: 'A', value: '192.0.2.1', action: 'remove' } })).status).toBe(404);
    expect((await call(dnsRoute.onRequestGet, { auth: false, params: { id: '1' } })).status).toBe(401);
  });

  it('lists and reviews certificate issuers and subdomains', async () => {
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    db.raw.prepare("INSERT INTO cert_baseline (site_id, kind, value, status, first_seen, last_seen, approved_at) VALUES (1, 'issuer', 'Shady CA', 'pending', 0, 0, NULL), (1, 'subdomain', 'x.a.example', 'known', 0, 0, NULL)").run();
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].certs_pending).toBe(1);
    expect((await (await call(certsRoute.onRequestGet, { params: { id: '1' } })).json()).entries).toHaveLength(2);
    expect((await call(certsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { kind: 'subdomain', value: 'x.a.example', action: 'approve' } })).status).toBe(400);
    expect((await call(certsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { kind: 'issuer', value: 'Shady CA', action: 'approve' } })).status).toBe(200);
    expect((await call(certsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { kind: 'subdomain', value: 'x.a.example', action: 'remove' } })).status).toBe(200);
    expect((await call(certsRoute.onRequestPost, { method: 'POST', params: { id: '1' }, body: { kind: 'subdomain', value: 'x.a.example', action: 'remove' } })).status).toBe(404);
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].certs_pending).toBe(0);
    expect((await call(certsRoute.onRequestGet, { auth: false, params: { id: '1' } })).status).toBe(401);
  });

  it('reads and saves the SEO spam keyword list', async () => {
    expect((await (await call(spamRoute.onRequestGet)).json()).keywords).toContain('deneme bonusu');
    const saved = await call(spamRoute.onRequestPut, { method: 'PUT', body: { keywords: 'Casino\n\nbonus' } });
    expect(await saved.json()).toEqual({ keywords: ['casino', 'bonus'] });
    expect((await (await call(spamRoute.onRequestGet)).json()).keywords).toEqual(['casino', 'bonus']);
    expect((await call(spamRoute.onRequestPut, { method: 'PUT', body: { keywords: 5 } })).status).toBe(422);
    expect((await call(spamRoute.onRequestGet, { auth: false })).status).toBe(401);
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    db.raw.prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen) VALUES (1, 'seo_spam', 'cloaking', 'critical', 0, 0)").run();
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].seo_spam).toEqual(['cloaking']);
    db.raw.prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen) VALUES (1, 'takeover', 'app.a.example', 'critical', 0, 0)").run();
    expect((await (await call(sitesRoute.onRequestGet)).json()).sites[0].takeover).toEqual(['app.a.example']);
  });

  it('exports hourly uptime and incidents as CSV', async () => {
    const now = Date.now();
    const hour = Math.floor(now / 3600e3) * 3600e3 - 3600e3;
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    for (const [ts, ok, ms] of [[hour + 1000, 1, 100], [hour + 2000, 0, null], [hour + 3000, 1, 300]]) {
      db.raw.prepare('INSERT INTO checks (site_id, ts, ok, response_ms) VALUES (1, ?, ?, ?)').run(ts, ok, ms);
    }
    db.raw.prepare("INSERT INTO incidents (site_id, kind, cause, opened_at, closed_at) VALUES (1, 'down', '=HYPERLINK(1)', ?, ?)").run(hour, hour + 600_000);
    const url = (q) => `https://panel.example/api/sites/1/export?${q}`;

    const uptime = await call(exportRoute.onRequestGet, { params: { id: '1' }, url: url('type=uptime&days=1') });
    expect(uptime.headers.get('Content-Type')).toBe('text/csv; charset=utf-8');
    expect(uptime.headers.get('Content-Disposition')).toMatch(/^attachment; filename="sentinel-site-1-uptime-\d{4}-\d{2}-\d{2}\.csv"$/);
    expect(await uptime.text()).toBe(`hour_utc,checks,failed,uptime_percent,avg_ms,max_ms\r\n${new Date(hour).toISOString()},3,1,66.66,200,300\r\n`);

    const incidents = await (await call(exportRoute.onRequestGet, { params: { id: '1' }, url: url('type=incidents') })).text();
    expect(incidents).toBe(`kind,cause,opened_utc,closed_utc,duration_min\r\ndown,'=HYPERLINK(1),${new Date(hour).toISOString()},${new Date(hour + 600_000).toISOString()},10\r\n`);

    expect((await call(exportRoute.onRequestGet, { params: { id: '1' }, url: url('type=secrets') })).status).toBe(400);
    expect((await call(exportRoute.onRequestGet, { params: { id: '1' }, url: url('type=uptime&days=31') })).status).toBe(400);
    expect((await call(exportRoute.onRequestGet, { params: { id: '9' }, url: url('type=uptime') })).status).toBe(404);
    expect((await call(exportRoute.onRequestGet, { params: { id: '1' }, auth: false, url: url('type=uptime') })).status).toBe(401);
  });

  it('serves incident screenshots', async () => {
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run();
    db.raw.prepare("INSERT INTO incidents (site_id, kind, opened_at) VALUES (1, 'down', 0)").run();
    db.raw.prepare("INSERT INTO screenshots (incident_id, site_id, taken_at, content_type, image) VALUES (1, 1, 0, 'image/jpeg', ?)").run(new Uint8Array([1, 2, 3]));
    const ok = await call(screenshotRoute.onRequestGet, { params: { id: '1' } });
    expect(ok.headers.get('Content-Type')).toBe('image/jpeg');
    expect([...new Uint8Array(await ok.arrayBuffer())]).toEqual([1, 2, 3]);
    expect((await call(screenshotRoute.onRequestGet, { params: { id: '2' } })).status).toBe(404);
    expect((await call(screenshotRoute.onRequestGet, { params: { id: '1' }, auth: false })).status).toBe(401);
  });

  it('adds, lists and removes channels without exposing secret values', async () => {
    const created = await call(channelsRoute.onRequestPost, { method: 'POST', body: { type: 'telegram', name: 'Ops', secret_name: 'ALERT_TELEGRAM_OPS' } });
    expect(created.status).toBe(201);
    const dup = await call(channelsRoute.onRequestPost, { method: 'POST', body: { type: 'email', name: 'Again', secret_name: 'ALERT_TELEGRAM_OPS' } });
    expect(await dup.json()).toEqual({ error: 'validation', fields: { secret_name: 'duplicate' } });

    const { channels } = await (await call(channelsRoute.onRequestGet)).json();
    expect(channels).toEqual([{ id: 1, type: 'telegram', name: 'Ops', secret_name: 'ALERT_TELEGRAM_OPS', enabled: true, is_default: true, site_count: 0 }]);

    expect((await call(channelRoute.onRequestPut, { method: 'PUT', params: { id: '1' }, body: { is_default: false } })).status).toBe(200);
    expect((await call(channelRoute.onRequestPut, { method: 'PUT', params: { id: '1' }, body: { is_default: 'no' } })).status).toBe(400);
    expect((await call(channelRoute.onRequestPut, { method: 'PUT', params: { id: '9' }, body: { is_default: true } })).status).toBe(404);
    expect((await (await call(channelsRoute.onRequestGet)).json()).channels[0].is_default).toBe(false);

    expect((await call(channelRoute.onRequestDelete, { method: 'DELETE', params: { id: '1' } })).status).toBe(200);
  });
});

describe('GET /api/worker', () => {
  it('needs an Access token and returns the worker health', async () => {
    const db = createTestD1();
    db.raw.prepare("INSERT INTO settings (key, value) VALUES ('worker_last_tick_at', ?)").run(String(Date.now() - 60_000));
    const ctx = context();
    ctx.env.DB = db;
    const response = await workerRoute.onRequestGet(ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ stale: false, last_error: null });
    const denied = await workerRoute.onRequestGet({ ...context({ auth: false }), env: { ...ctx.env } });
    expect(denied.status).toBe(401);
  });
});

describe('port monitors API', () => {
  it('creates, lists, pauses and deletes a monitor behind Access', async () => {
    const db = createTestD1();
    const ctx = (method, body, id) => {
      const c = context({ id: String(id ?? 1) });
      c.env.DB = db;
      c.request = new Request('https://panel.example/api/ports', {
        method,
        headers: { 'Cf-Access-Jwt-Assertion': token, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return c;
    };
    const bad = await portsRoute.onRequestPost(ctx('POST', { name: 'Mail', host: '10.0.0.1', port: 25 }));
    expect(bad.status).toBe(422);
    expect((await bad.json()).fields).toEqual({ host: 'invalid_host', port: 'port_25' });
    const created = await portsRoute.onRequestPost(ctx('POST', { name: 'Mail', host: 'mail.example.com', port: 993, tls: true }));
    expect(created.status).toBe(201);
    const { port } = await created.json();
    expect(port).toMatchObject({ name: 'Mail', host: 'mail.example.com', port: 993, tls: true, state: 'UNKNOWN' });
    expect((await (await portsRoute.onRequestGet(ctx('GET'))).json()).ports).toHaveLength(1);
    expect((await portRoute.onRequestPatch(ctx('PATCH', { active: false }, port.id))).status).toBe(200);
    expect((await (await portsRoute.onRequestGet(ctx('GET'))).json()).ports[0].state).toBe('PAUSED');
    expect((await portRoute.onRequestDelete(ctx('DELETE', undefined, port.id))).status).toBe(200);
    expect((await portRoute.onRequestDelete(ctx('DELETE', undefined, port.id))).status).toBe(404);
    const denied = await portsRoute.onRequestGet({ ...context({ auth: false }), env: { ...context().env, DB: db } });
    expect(denied.status).toBe(401);
  });
});

describe('maintenance windows API', () => {
  it('creates, lists and deletes a window behind Access', async () => {
    const db = createTestD1();
    const site = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example', 0, 0)").run().lastInsertRowid);
    const ctx = (method, body, id) => {
      const c = context({ id: String(id ?? 1) });
      c.env.DB = db;
      c.request = new Request('https://panel.example/api/maintenance-windows', {
        method,
        headers: { 'Cf-Access-Jwt-Assertion': token, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return c;
    };
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const bad = await windowsRoute.onRequestPost(ctx('POST', { site_id: site, starts_at: now + hour, ends_at: now, repeat: 'hourly' }));
    expect(bad.status).toBe(422);
    expect((await bad.json()).fields).toEqual({ ends_at: 'before_start', repeat: 'invalid' });
    const missing = await windowsRoute.onRequestPost(ctx('POST', { site_id: 999, starts_at: now, ends_at: now + hour }));
    expect((await missing.json()).fields).toEqual({ site_id: 'not_found' });

    const created = await windowsRoute.onRequestPost(ctx('POST', { site_id: site, starts_at: now - hour, ends_at: now + hour, repeat: 'weekly', note: 'Updates' }));
    expect(created.status).toBe(201);
    const { window } = await created.json();
    expect(window).toMatchObject({ site_id: site, site_name: 'Shop', repeat: 'weekly', note: 'Updates', open: true });
    expect((await (await windowsRoute.onRequestGet(ctx('GET'))).json()).windows).toHaveLength(1);
    expect((await sitesRoute.onRequestGet(ctx('GET'))).status).toBe(200);
    expect((await (await sitesRoute.onRequestGet(ctx('GET'))).json()).sites[0]).toMatchObject({ maintenance_window: true, status: 'MAINTENANCE' });
    expect((await windowRoute.onRequestDelete(ctx('DELETE', undefined, window.id))).status).toBe(200);
    expect((await windowRoute.onRequestDelete(ctx('DELETE', undefined, window.id))).status).toBe(404);
    const denied = await windowsRoute.onRequestGet({ ...context({ auth: false }), env: { ...context().env, DB: db } });
    expect(denied.status).toBe(401);
  });
});

describe('second-location setting', () => {
  it('is off by default and can be turned on', async () => {
    const db = createTestD1();
    const ctx = (method, body) => {
      const c = context();
      c.env.DB = db;
      c.request = new Request('https://panel.example/api/settings/second-location', {
        method,
        headers: { 'Cf-Access-Jwt-Assertion': token, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return c;
    };
    expect(await (await secondRoute.onRequestGet(ctx('GET'))).json()).toEqual({ enabled: false });
    expect((await secondRoute.onRequestPut(ctx('PUT', { enabled: 'yes' }))).status).toBe(400);
    expect((await secondRoute.onRequestPut(ctx('PUT', { enabled: true }))).status).toBe(200);
    expect(await (await secondRoute.onRequestGet(ctx('GET'))).json()).toEqual({ enabled: true });
  });
});

describe('alert settings', () => {
  const setup = () => {
    const db = createTestD1();
    return {
      db,
      ctx: (method, body) => {
        const c = context();
        c.env.DB = db;
        c.request = new Request('https://panel.example/api/settings/alerts', {
          method,
          headers: { 'Cf-Access-Jwt-Assertion': token, 'Content-Type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return c;
      },
    };
  };
  const defaults = { language: 'tr', fail_confirm_count: 2, recover_confirm_count: 2, reminder_first_min: 30, reminder_repeat_min: 120, slow_threshold_ms: 1500, slow_confirm_count: 3, checks_retention_days: 30 };

  it('returns the values in use, also when a row is missing or broken', async () => {
    const { db, ctx } = setup();
    expect(await (await alertsRoute.onRequestGet(ctx('GET'))).json()).toEqual({ settings: defaults });
    db.raw.prepare("UPDATE settings SET value = 'x' WHERE key LIKE '%_count'").run();
    db.raw.prepare("DELETE FROM settings WHERE key = 'language'").run();
    expect(await (await alertsRoute.onRequestGet(ctx('GET'))).json()).toEqual({ settings: defaults });
  });

  it('saves what was sent and nothing else', async () => {
    const { db, ctx } = setup();
    const response = await alertsRoute.onRequestPut(ctx('PUT', { language: 'en', slow_threshold_ms: 0, reminder_first_min: 10, checks_retention_days: 365, spam_keywords: 'x', second_location: '1' }));
    expect(await response.json()).toEqual({ settings: { ...defaults, language: 'en', slow_threshold_ms: 0, reminder_first_min: 10, checks_retention_days: 365 } });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'second_location'").get().n).toBe(0);
  });

  it('refuses values out of range and changes nothing', async () => {
    const { ctx } = setup();
    const response = await alertsRoute.onRequestPut(ctx('PUT', { language: 'de', fail_confirm_count: 0, recover_confirm_count: 11, reminder_first_min: '30', reminder_repeat_min: null, slow_threshold_ms: 9501, slow_confirm_count: 1.5, checks_retention_days: 29 }));
    expect(response.status).toBe(422);
    const out = 'out_of_range';
    expect((await response.json()).fields).toEqual({ language: 'invalid', fail_confirm_count: out, recover_confirm_count: out, reminder_first_min: out, reminder_repeat_min: out, slow_threshold_ms: out, slow_confirm_count: out, checks_retention_days: out });
    expect((await alertsRoute.onRequestPut(ctx('PUT', { other: 1 }))).status).toBe(400);
    expect(await (await alertsRoute.onRequestGet(ctx('GET'))).json()).toEqual({ settings: defaults });
  });
});
