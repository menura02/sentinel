import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { FakeHTMLRewriter } from '../../test/htmlrewriter.js';
import { REQUESTS } from './checks/script-files.js';
import { loadScoreInput } from './score.js';
import { computeScore } from './security/score.js';
import { getSite } from './sites.js';
import { LEARN_SCANS, listScriptFiles, MAX_CHANGES, nextState, reviewScriptFile, runScriptFilesJob } from './script-files.js';

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.UTC(2026, 0, 1);
const APP = 'https://shop.example/app.js';

/** @type {ReturnType<typeof createTestD1>} */
let db;
let siteId;
let content;
let pageStatus;

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
  db.raw.prepare("INSERT INTO site_state (site_id, headers, updated_at) VALUES (?, '[]', 0)").run(siteId);
  content = { [APP]: 'v1' };
  pageStatus = 200;
  vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter);
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url) === 'https://shop.example/') {
      return new Response(Object.keys(content).map((u) => `<script src="${u}"></script>`).join(''), { status: pageStatus, headers: { 'content-type': 'text/html' } });
    }
    return new Response(content[String(url)], { headers: { 'content-type': 'text/javascript' } });
  }));
});

const scan = (day) => runScriptFilesJob({ DB: /** @type {any} */ (db) }, t0 + day * DAY, 40);
const status = async () => Object.fromEntries((await listScriptFiles(/** @type {any} */ (db), siteId)).map((f) => [f.url, f.status]));
/** Scans until the file is watched; returns the next free day. */
async function learn() {
  for (let d = 0; d < LEARN_SCANS; d++) expect((await scan(d)).alerts).toEqual([]);
  expect(await status()).toEqual({ [APP]: 'watched' });
  return LEARN_SCANS;
}

describe('runScriptFilesJob', () => {
  it('watches a file after a week unchanged and alerts once when its content changes', async () => {
    const day = await learn();
    content[APP] = 'v1;evil()';
    const { alerts } = await scan(day);
    expect(alerts).toEqual([{ dedupKey: `script_changed:${siteId}:${t0 + day * DAY}`, type: 'script_changed', siteId, payload: { files: [APP], more: 0 } }]);
    expect(await status()).toEqual({ [APP]: 'changed' });
    expect((await scan(day + 1)).alerts).toEqual([]);

    // it needs review in the dashboard and costs points until then
    expect((await getSite(/** @type {any} */ (db), siteId)).scripts_pending).toBe(1);
    const issues = async () => computeScore(await loadScoreInput(/** @type {any} */ (db), siteId)).issues;
    expect(await issues()).toContainEqual({ weight: 'high', code: 'script_changed', detail: '1' });

    expect(await reviewScriptFile(/** @type {any} */ (db), siteId, APP, 'approve')).toBe(true);
    expect((await issues()).some((i) => i.code === 'script_changed')).toBe(false);
    expect((await scan(day + 2)).alerts).toEqual([]);
    content[APP] = 'v3';
    expect((await scan(day + 3)).alerts).toHaveLength(1);
  });

  it('watches the file again when the old content comes back', async () => {
    const day = await learn();
    content[APP] = 'v2';
    await scan(day);
    content[APP] = 'v1';
    expect((await scan(day + 1)).alerts).toEqual([
      { dedupKey: `resolved:${siteId}:script_changed:${t0 + (day + 1) * DAY}`, type: 'resolved', siteId, payload: { items: [{ kind: 'script_changed', subject: APP }], more: 0 } },
    ]);
    expect(await status()).toEqual({ [APP]: 'watched' });
  });

  it('gives up on a file that changes often, until it is watched again by hand', async () => {
    for (let d = 0; d <= MAX_CHANGES; d++) {
      content[APP] = `build ${d}`;
      expect((await scan(d)).alerts).toEqual([]);
    }
    expect(await status()).toEqual({ [APP]: 'ignored' });
    content[APP] = 'another';
    expect((await scan(10)).alerts).toEqual([]);
    expect(await reviewScriptFile(/** @type {any} */ (db), siteId, APP, 'watch')).toBe(true);
    for (let d = 11; d < 11 + LEARN_SCANS; d++) await scan(d);
    expect(await status()).toEqual({ [APP]: 'watched' });
  });

  it('keeps its records while the page is down and forgets files gone for a month', async () => {
    const day = await learn();
    pageStatus = 503;
    await scan(day + 40);
    expect(await status()).toEqual({ [APP]: 'watched' });
    pageStatus = 200;
    content = { 'https://shop.example/other.js': 'x' };
    await scan(day + 41);
    expect(await status()).toEqual({ 'https://shop.example/other.js': 'learning' });
  });

  it('shortens long addresses and long lists in the alert', async () => {
    content = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((i) => [`https://shop.example/${i}${'x'.repeat(300)}.js`, 'v1']));
    for (let d = 0; d < LEARN_SCANS; d++) await scan(d);
    for (const url of Object.keys(content)) content[url] = 'v2';
    const { payload } = (await scan(LEARN_SCANS)).alerts[0];
    expect(payload).toMatchObject({ more: 2 });
    expect(/** @type {any} */ (payload).files.every((f) => f.length === 200)).toBe(true);
  });

  it('runs once a day per site and only with enough budget', async () => {
    expect(await runScriptFilesJob({ DB: /** @type {any} */ (db) }, t0, REQUESTS - 1)).toEqual({ requests: 0, alerts: [] });
    expect((await scan(0)).requests).toBe(2);
    expect(await scan(0.5)).toEqual({ requests: 0, alerts: [] });
  });

  it('stores hashes, never content', async () => {
    content[APP] = 'const secret = "do-not-store"';
    await scan(0);
    expect(JSON.stringify(db.raw.prepare('SELECT * FROM script_files').all())).not.toContain('do-not-store');
  });
});

describe('nextState', () => {
  it('stays changed, without a second alert, when the content changes again', () => {
    const row = /** @type {const} */ ({ status: 'changed', approved_hash: 'a', current_hash: 'b', same_scans: 1, changes: 1 });
    expect(nextState(row, 'c')).toMatchObject({ status: 'changed', approved_hash: 'a', current_hash: 'c', alert: false });
  });
});

describe('reviewScriptFile', () => {
  it('applies only the actions that fit the state', async () => {
    await scan(0);
    const review = (action, url = APP) => reviewScriptFile(/** @type {any} */ (db), siteId, url, action);
    expect(await review('approve')).toBe(false);
    expect(await review('watch')).toBe(false);
    expect(await review('ignore', 'https://shop.example/none.js')).toBe(false);
    expect(await review('ignore')).toBe(true);
    expect(await review('ignore')).toBe(false);
  });
});
