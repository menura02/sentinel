import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { check, PATHS } from './exposed-files.js';
import { runExposedFilesJob } from '../daily.js';
import { renderAlert } from '../alerts/messages.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 0, 2);
const SECRET = 'DB_PASSWORD=hunter2';

/** @param {Record<string, string | Uint8Array | number | Error>} files  path → body, status or error; others 404 */
function site(files) {
  return vi.fn(async (url, init) => {
    const u = new URL(url);
    expect(init.redirect).toBe('manual');
    const entry = files[u.pathname];
    if (entry instanceof Error) throw entry;
    if (typeof entry === 'number') return new Response('', { status: entry, headers: entry === 301 ? { location: '/' } : {} });
    if (entry === undefined) return new Response('<!doctype html><title>Not found</title>', { status: 404 });
    return new Response(entry, { status: 200 });
  });
}

const html200 = '<!doctype html><html><body>Welcome. [core] DB_PASSWORD=x ref: refs/heads/main</body></html>';

describe('exposed file check', () => {
  it('matches each file by its signature', async () => {
    vi.stubGlobal('fetch', site({
      '/.git/HEAD': 'ref: refs/heads/main\n',
      '/.git/config': '[core]\n\trepositoryformatversion = 0\n',
      '/.env': `APP_ENV=production\n${SECRET}\n`,
      '/wp-content/debug.log': '[01-Jan-2026 10:00:00 UTC] PHP Warning:  Undefined variable',
      '/.DS_Store': new Uint8Array([0, 0, 0, 1, 0x42, 0x75, 0x64, 0x31, 0, 0, 0x10]),
      '/phpinfo.php': '<!DOCTYPE html><html><head><title>PHP 8.3.1 - phpinfo()</title>',
      '/backup.zip': new Uint8Array([0x50, 0x4b, 3, 4, 20, 0]),
      '/db.sql': '-- MySQL dump 10.13  Distrib 8.0.36\n',
      '/dump.sql': 'CREATE TABLE users (id int);',
    }));
    const result = await check({ url: 'https://shop.example/blog/' });
    expect(result.metrics.exposed).toEqual(['/.git/HEAD', '/.git/config', '/.env', '/wp-content/debug.log', '/.DS_Store', '/phpinfo.php', '/backup.zip', '/db.sql', '/dump.sql']);
    expect(result.metrics.clean).toEqual(['/info.php', '/backup.sql']);
    expect(result.metrics.requests).toBe(PATHS.length);
    expect(result.ok).toBe(false);
    // the content never leaves the check
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('ignores soft 404 pages, redirects and errors', async () => {
    const files = Object.fromEntries(PATHS.map((p) => [p.path, html200]));
    files['/.env'] = 301;
    files['/.git/HEAD'] = new TypeError('fetch failed');
    vi.stubGlobal('fetch', site(files));
    const { metrics } = await check({ url: 'https://shop.example/' });
    expect(metrics.exposed).toEqual([]);
    expect(metrics.clean).not.toContain('/.git/HEAD');
    expect(metrics.clean).toContain('/.env');
  });

  it('requests the site origin with a small range', async () => {
    const fetchMock = site({});
    vi.stubGlobal('fetch', fetchMock);
    await check({ url: 'https://shop.example:8443/a/b?c' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://shop.example:8443/.git/HEAD');
    expect(fetchMock.mock.calls[0][1].headers.Range).toBe('bytes=0-1023');
  });
});

describe('runExposedFilesJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  beforeEach(() => {
    db = createTestD1();
  });
  function addSite(active = 1) {
    const id = Number(db.raw.prepare("INSERT INTO sites (name, url, active, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', ?, 0, 0)").run(active).lastInsertRowid);
    db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(id);
    return id;
  }
  const open = (id) => db.raw.prepare('SELECT subject, first_seen FROM findings WHERE site_id = ? AND resolved_at IS NULL ORDER BY subject').all(id).map((r) => ({ ...r }));

  it('alerts once per exposure, resolves when blocked and alerts again when it returns', async () => {
    const id = addSite();
    vi.stubGlobal('fetch', site({ '/.env': `${SECRET}\n` }));
    expect(await runExposedFilesJob({ DB: db }, t0, 20)).toEqual({
      requests: PATHS.length,
      alerts: [{ dedupKey: `exposed_file:${id}:${t0}`, type: 'exposed_file', siteId: id, payload: { paths: ['/.env'] } }],
    });
    expect(open(id)).toEqual([{ subject: '/.env', first_seen: t0 }]);
    expect(JSON.stringify(db.raw.prepare('SELECT * FROM findings').all())).not.toContain('hunter2');

    // still exposed the next day: no new alert, same first_seen
    expect((await runExposedFilesJob({ DB: db }, t0 + DAY, 20)).alerts).toEqual([]);
    expect(open(id)).toEqual([{ subject: '/.env', first_seen: t0 }]);

    // unreachable: state kept
    vi.stubGlobal('fetch', site({ '/.env': new TypeError('x') }));
    await runExposedFilesJob({ DB: db }, t0 + 2 * DAY, 20);
    expect(open(id)).toHaveLength(1);

    // blocked: resolved
    vi.stubGlobal('fetch', site({ '/.env': 403 }));
    await runExposedFilesJob({ DB: db }, t0 + 3 * DAY, 20);
    expect(open(id)).toEqual([]);

    // back again: reopened and reported
    vi.stubGlobal('fetch', site({ '/.env': `${SECRET}\n` }));
    expect((await runExposedFilesJob({ DB: db }, t0 + 4 * DAY, 20)).alerts).toHaveLength(1);
    expect(open(id)).toEqual([{ subject: '/.env', first_seen: t0 + 4 * DAY }]);
  });

  it('runs at most daily per site, needs its full budget and skips paused sites', async () => {
    addSite(0);
    const fetchMock = site({});
    vi.stubGlobal('fetch', fetchMock);
    expect(await runExposedFilesJob({ DB: db }, t0, 20)).toEqual({ requests: 0, alerts: [] });
    addSite();
    expect(await runExposedFilesJob({ DB: db }, t0, PATHS.length - 1)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await runExposedFilesJob({ DB: db }, t0, 20)).requests).toBe(PATHS.length);
    expect((await runExposedFilesJob({ DB: db }, t0 + DAY - 1, 20)).requests).toBe(0);
  });
});

describe('exposed_file message', () => {
  it('names the path in both languages', () => {
    for (const lang of ['tr', 'en']) {
      expect(JSON.stringify(renderAlert('exposed_file', { site_name: 'Shop', paths: ['/.env'] }, lang))).toContain('/.env');
    }
  });
});
