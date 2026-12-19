import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyCache } from '../../../../packages/core/access.js';
import { AUD, claims, createSigner, TEAM } from '../../../../test/jwt.js';
import { onRequest as middleware } from './_middleware.js';
import { onRequestPost as testChannel } from './channels/[id]/test.js';
import { onRequestPut as maintenance } from './sites/[id]/maintenance.js';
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
