/**
 * Rules every customer status page handler must follow, checked against every
 * route file found on disk.
 */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyCache } from '../../../../../packages/core/access.js';
import { createCustomer } from '../../../../../packages/core/customers.js';
import { createTestD1 } from '../../../../../test/d1.js';
import { AUD, claims, createSigner, TEAM } from '../../../../../test/jwt.js';

const STATUS_AUD = 'status-aud-456';
const root = fileURLToPath(new URL('.', import.meta.url));

/** @param {string} dir */
function routeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') && !entry.name.startsWith('_') ? [path] : [];
  });
}

const routes = await Promise.all(routeFiles(root).map(async (file) => ({ name: relative(root, file), hasId: file.includes('[id]'), module: await import(file) })));

let signer;

beforeAll(async () => {
  signer = await createSigner();
});

beforeEach(() => {
  resetKeyCache();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(signer.jwks)));
});

/** @param {Function} handler @param {{ token?: string | null, id?: string, db?: any, method?: string }} options */
function call(handler, { token = null, id = '1', db, method = 'GET' }) {
  const headers = token ? { 'Cf-Access-Jwt-Assertion': token } : {};
  return handler({
    request: new Request(`https://panel.example/status/api/sites/${id}?tz=0`, { method, headers }),
    env: { DB: db, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, STATUS_ACCESS_AUD: STATUS_AUD },
    params: { id },
    data: {},
  });
}

it('finds the status API routes', () => {
  expect(routes.length).toBeGreaterThanOrEqual(3);
});

it('serves only GET requests', () => {
  for (const route of routes) {
    expect(Object.keys(route.module).filter((k) => k.startsWith('onRequest')), route.name).toEqual(['onRequestGet']);
  }
});

describe.each(routes)('GET $name', (route) => {
  const handler = route.module.onRequestGet;
  let db;
  let customer;

  beforeEach(async () => {
    db = createTestD1();
    await createCustomer(db, { label: 'Firma', email: 'ali@firma.com', site_ids: [] }, Date.now());
    customer = await signer.sign(claims(Date.now(), { aud: [STATUS_AUD], email: 'ali@firma.com' }));
  });

  it('rejects a request without a token', async () => {
    const response = await call(handler, { db });
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rejects a dashboard token', async () => {
    const owner = await signer.sign(claims(Date.now()));
    expect((await call(handler, { token: owner, db })).status).toBe(401);
  });

  it('rejects an expired customer token', async () => {
    const old = Date.now() - 2 * 3600_000;
    const expired = await signer.sign(claims(old, { aud: [STATUS_AUD], email: 'ali@firma.com' }));
    expect((await call(handler, { token: expired, db })).status).toBe(401);
  });

  it('refuses a signed-in person who is not a customer', async () => {
    const stranger = await signer.sign(claims(Date.now(), { aud: [STATUS_AUD], email: 'veli@firma.com' }));
    const response = await call(handler, { token: stranger, db });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'no_access' });
  });

  if (route.hasId) {
    it.each(['abc', '0', '-3', ''])('rejects the id %j', async (id) => {
      expect((await call(handler, { token: customer, id, db })).status).toBe(400);
    });

    it('hides a site that is not shared with the customer', async () => {
      db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Secret', 'https://secret.example', 0, 0)").run();
      const response = await call(handler, { token: customer, id: '1', db });
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain('secret.example');
    });
  }

  it('hides database errors behind a plain 500', async () => {
    const broken = { prepare() { throw new Error('D1_ERROR: internal detail'); } };
    const response = await call(handler, { token: customer, db: broken });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });
});
