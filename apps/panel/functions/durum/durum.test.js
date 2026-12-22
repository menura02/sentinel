/**
 * The public status page: the only routes besides the heartbeat endpoint that
 * answer without a login.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setPublicSite } from '../../../../packages/core/public-status.js';
import { createTestD1 } from '../../../../test/d1.js';
import * as status from './api/status.js';
import * as assets from './assets/[[path]].js';
import * as customerAssets from '../status/assets/[[path]].js';

const publicDir = fileURLToPath(new URL('../../public/', import.meta.url));
let db;

beforeEach(() => {
  db = createTestD1();
});

describe('GET /durum/api/status', () => {
  it('answers without a login and may be cached for a minute', async () => {
    const response = await status.onRequestGet(/** @type {any} */ ({ env: { DB: db } }));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect(await response.json()).toEqual({ updated_at: null, stale: false, from: null, sites: [] });
  });

  it('reads the prepared summary and no other table', async () => {
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run();
    await setPublicSite(db, 1, { enabled: true, label: null, position: 0 }, Date.now());
    const prepare = vi.spyOn(db, 'prepare');
    const response = await status.onRequestGet(/** @type {any} */ ({ env: { DB: db } }));
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(['from', 'sites', 'stale', 'updated_at']);
    expect(Object.keys(body.sites[0]).sort()).toEqual(['days', 'name', 'outages', 'status', 'uptime']);
    expect(prepare.mock.calls).toHaveLength(1);
    expect(prepare.mock.calls[0][0].match(/\bFROM\s+(\w+)/g)).toEqual(['FROM public_snapshot']);
  });

  it('hides database errors', async () => {
    const broken = { prepare() { throw new Error('D1_ERROR: internal detail'); } };
    const response = await status.onRequestGet(/** @type {any} */ ({ env: { DB: broken } }));
    expect(response.status).toBe(500);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'internal_error' });
  });
});

describe.each([['/durum/assets', assets], ['/status/assets', customerAssets]])('GET %s', (_name, route) => {
  const get = (path, ok = true) => {
    const fetch = vi.fn(async () => (ok ? new Response('body', { headers: { 'Content-Type': 'text/css' } }) : new Response('', { status: 404 })));
    return route.onRequestGet(/** @type {any} */ ({ request: new Request('https://panel.example/durum/assets/x'), env: { ASSETS: { fetch } }, params: { path: path?.split('/') } }))
      .then((response) => ({ response, fetch }));
  };

  it('serves the shared files', async () => {
    const files = ['styles.css', 'charts.js', 'i18n/tr.json', 'i18n/en.json', ...readdirSync(`${publicDir}fonts`).filter((f) => f.endsWith('.woff2')).map((f) => `fonts/${f}`)];
    for (const file of files) {
      const { response, fetch } = await get(file);
      expect(response.status, file).toBe(200);
      expect(String(fetch.mock.calls[0][0])).toBe(`https://panel.example/${file}`);
    }
  });

  it.each(['index.html', 'app.js', 'api/sites', 'i18n/../app.js', '../api/sites', 'fonts/../index.html', '%2e%2e/api/sites', 'styles.css/x', '', undefined])('refuses %j', async (path) => {
    const { response, fetch } = await get(path);
    expect(response.status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answers 404 for a file that is missing', async () => {
    expect((await get('fonts/none.woff2', false)).response.status).toBe(404);
  });
});

it('has only these two routes, both read-only', () => {
  const files = readdirSync(fileURLToPath(new URL('.', import.meta.url)), { recursive: true }).map(String).filter((f) => f.endsWith('.js') && !f.endsWith('.test.js'));
  expect(files.sort()).toEqual(['api/status.js', 'assets/[[path]].js']);
  for (const module of [status, assets]) expect(Object.keys(module)).toEqual(['onRequestGet']);
});

// Visitors of these pages cannot open the dashboard's own files.
it.each(['durum', 'status'])('/%s loads nothing from outside its own path', (page) => {
  const html = readFileSync(`${publicDir}${page}/index.html`, 'utf8');
  const js = readFileSync(`${publicDir}${page}/${page}.js`, 'utf8');
  const css = readFileSync(`${publicDir}styles.css`, 'utf8');
  const paths = [...html.matchAll(/(?:href|src)="([^"#][^"]*)"/g), ...js.matchAll(/(?:from |fetch\()['`]([^'`]+)['`]/g)].map((m) => m[1]);
  expect(paths.length).toBeGreaterThan(4);
  for (const path of paths) expect(path).toMatch(new RegExp(`^/${page}/`));
  for (const [, url] of css.matchAll(/url\(([^)]+)\)/g)) expect(url).toMatch(/^fonts\//);
});
