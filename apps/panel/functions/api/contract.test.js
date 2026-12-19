/**
 * Rules every dashboard API handler must follow, checked against every route
 * file found on disk so a new route is covered without editing this file.
 */
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyCache } from '../../../../packages/core/access.js';
import { AUD, claims, createSigner, TEAM } from '../../../../test/jwt.js';
import { createTestD1 } from '../../../../test/d1.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const METHODS = { onRequestGet: 'GET', onRequestPost: 'POST', onRequestPut: 'PUT', onRequestPatch: 'PATCH', onRequestDelete: 'DELETE' };

/** @param {string} dir */
function routeFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(path);
    return entry.name.endsWith('.js') && !entry.name.endsWith('.test.js') && !entry.name.startsWith('_') ? [path] : [];
  });
}

const routes = await Promise.all(
  routeFiles(root).map(async (file) => ({ name: relative(root, file), hasId: file.includes('[id]'), module: await import(file) })),
);
const handlers = routes.flatMap((route) =>
  Object.entries(route.module)
    .filter(([name]) => name in METHODS)
    .map(([name, handler]) => ({ label: `${METHODS[name]} ${route.name}`, method: METHODS[name], hasId: route.hasId, handler })),
);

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

/**
 * @param {{ method: string, handler: Function }} h
 * @param {{ auth?: string | null, id?: string, body?: string, db?: any, env?: Record<string, unknown> }} [options]
 */
function call(h, { auth = token, id = '1', body, db = createTestD1(), env = {} } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(auth ? { 'Cf-Access-Jwt-Assertion': auth } : {}) };
  const init = { method: h.method, headers, ...(h.method === 'GET' || h.method === 'DELETE' ? {} : { body: body ?? '{}' }) };
  const worker = { fetch: vi.fn(async () => Response.json({ ok: false, error: 'not_found' }, { status: 404 })) };
  return h.handler({
    request: new Request(`https://panel.example/api/x/${id}`, init),
    env: { DB: db, WORKER: worker, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ...env },
    params: { id },
    data: {},
  });
}

/** @param {Response} response */
async function expectJson(response) {
  expect(response.headers.get('Content-Type')).toMatch(/^application\/json/);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  return response.json();
}

it('finds the API routes', () => {
  expect(handlers.length).toBeGreaterThan(30);
});

describe.each(handlers)('$label', (h) => {
  it('rejects a request without an Access token', async () => {
    const response = await call(h, { auth: null });
    expect(response.status).toBe(401);
    expect(await expectJson(response)).toEqual({ error: 'unauthorized' });
  });

  it('rejects a forged Access token', async () => {
    const [head, body] = token.split('.');
    const response = await call(h, { auth: `${head}.${body}.AAAA` });
    expect(response.status).toBe(401);
  });

  it('rejects a token for another Access application', async () => {
    const other = await signer.sign(claims(Date.now(), { aud: ['status-aud'] }));
    expect((await call(h, { auth: other })).status).toBe(401);
  });

  if (h.method !== 'GET') {
    it('refuses changes from a read-only team member', async () => {
      const response = await call(h, { env: { PANEL_ADMINS: 'someone-else@example.com' } });
      expect(response.status).toBe(403);
      expect(await expectJson(response)).toEqual({ error: 'read_only' });
    });
  } else {
    it('lets a read-only team member read', async () => {
      const response = await call(h, { env: { PANEL_ADMINS: 'someone-else@example.com' } });
      expect(response.status).not.toBe(403);
    });
  }

  if (h.hasId) {
    it.each(['abc', '0', '-1', '1.5', '1;DROP TABLE sites', '99999999999', ''])('rejects the id %j', async (id) => {
      const response = await call(h, { id });
      expect(response.status).toBe(400);
      expect(await expectJson(response)).toEqual({ error: 'bad_request' });
    });

    it('answers 404 or a validation error for an unknown id, never 500', async () => {
      const response = await call(h, { id: '424242' });
      // Lists that belong to a site (DNS records, certificates, scripts) are just empty.
      expect(h.method === 'GET' ? [200, 400, 404] : [400, 404, 422]).toContain(response.status);
      await expectJson(response);
    });
  }

  if (h.method === 'POST' || h.method === 'PUT' || h.method === 'PATCH') {
    it.each(['not json', '[1,2]', 'null', '"text"', '{"a":'])('rejects the body %j', async (body) => {
      const response = await call(h, { body });
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      await expectJson(response);
    });
  }

  it('hides database errors behind a plain 500', async () => {
    const broken = {
      prepare() {
        throw new Error('D1_ERROR: no such table: secret_internal_name');
      },
      batch() {
        throw new Error('D1_ERROR: batch failed');
      },
    };
    const response = await call(h, { db: broken, body: '{"name":"x","url":"https://x.example","active":true,"enabled":true}' });
    if (response.status === 500) {
      expect(await expectJson(response)).toEqual({ error: 'internal_error' });
    } else {
      // Validation can stop the request before the database is touched.
      expect(response.status).toBeLessThan(500);
      expect(JSON.stringify(await response.json())).not.toContain('D1_ERROR');
    }
  });
});
