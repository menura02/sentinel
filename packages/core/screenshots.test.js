import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { DAILY_LIMIT, getScreenshot, runScreenshotJob } from './screenshots.js';
import { getSiteDetail } from './detail.js';

const MIN = 60_000;
const t0 = Date.UTC(2026, 10, 3, 12);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

/** @type {ReturnType<typeof createTestD1>} */
let db;
let env;
beforeEach(() => {
  db = createTestD1();
  db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run();
  env = { DB: db, CF_ACCOUNT_ID: 'acc1', CF_BROWSER_TOKEN: 'tok' };
});
const incident = (opened, kind = 'down', closed = null) =>
  Number(db.raw.prepare('INSERT INTO incidents (site_id, kind, cause, opened_at, closed_at) VALUES (1, ?, ?, ?, ?)').run(kind, 'timeout', opened, closed).lastInsertRowid);

function browser(response = () => new Response(JPEG, { headers: { 'Content-Type': 'image/jpeg' } })) {
  return vi.fn(async (url, init) => {
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acc1/browser-rendering/screenshot');
    expect(init.headers.Authorization).toBe('Bearer tok');
    expect(JSON.parse(init.body)).toMatchObject({ url: 'https://shop.example/', screenshotOptions: { type: 'jpeg' } });
    return response();
  });
}

describe('runScreenshotJob', () => {
  it('takes one screenshot of a fresh outage and serves it', async () => {
    const id = incident(t0 - 2 * MIN);
    incident(t0 - 3 * MIN, 'slow');
    const fetchMock = browser();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runScreenshotJob(env, t0, 10)).toEqual({ requests: 1, alerts: [] });
    expect(await runScreenshotJob(env, t0 + MIN, 10)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const shot = await getScreenshot(db, id);
    expect(shot.contentType).toBe('image/jpeg');
    expect([...new Uint8Array(shot.image)]).toEqual([...JPEG]);
    const detail = await getSiteDetail(db, 1, t0);
    expect(detail.incidents.find((i) => i.id === id).has_screenshot).toBe(true);
  });

  it('takes no picture of a site that leads into a private network', async () => {
    const id = incident(t0 - MIN);
    const fetchMock = browser();
    vi.stubGlobal('fetch', fetchMock);
    db.raw.prepare("UPDATE incidents SET cause = 'blocked_address' WHERE id = ?").run(id);
    await runScreenshotJob(env, t0, 10);
    db.raw.exec("UPDATE incidents SET cause = 'timeout'; UPDATE sites SET private_dns = 1");
    await runScreenshotJob(env, t0, 10);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('records a failure once and does not retry', async () => {
    const id = incident(t0 - MIN);
    vi.stubGlobal('fetch', browser(() => Response.json({ success: false }, { status: 429 })));
    await runScreenshotJob(env, t0, 10);
    expect(db.raw.prepare('SELECT error FROM screenshots WHERE incident_id = ?').get(id).error).toBe('screenshot_limited');
    expect(await getScreenshot(db, id)).toBeNull();
    expect(await runScreenshotJob(env, t0 + MIN, 10)).toEqual({ requests: 0, alerts: [] });
  });

  it('is off without secrets and skips old, closed or over-limit incidents', async () => {
    incident(t0 - MIN);
    const fetchMock = browser();
    vi.stubGlobal('fetch', fetchMock);
    expect(await runScreenshotJob({ DB: db }, t0, 10)).toEqual({ requests: 0, alerts: [] });
    expect(await runScreenshotJob(env, t0, 0)).toEqual({ requests: 0, alerts: [] });
    db.raw.prepare('DELETE FROM incidents').run();
    incident(t0 - 20 * MIN);
    incident(t0 - MIN, 'down', t0);
    expect(await runScreenshotJob(env, t0, 10)).toEqual({ requests: 0, alerts: [] });
    db.raw.prepare('DELETE FROM incidents').run();
    for (let i = 0; i < DAILY_LIMIT; i++) {
      const old = incident(t0 - 60 * MIN, 'down', t0 - 59 * MIN);
      db.raw.prepare("INSERT INTO screenshots (incident_id, site_id, taken_at, error) VALUES (?, 1, ?, 'x')").run(old, t0 - MIN);
    }
    incident(t0 - MIN);
    expect(await runScreenshotJob(env, t0, 10)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('removes screenshots after 30 days', async () => {
    const id = incident(t0 - 40 * 1440 * MIN);
    db.raw.prepare("INSERT INTO screenshots (incident_id, site_id, taken_at, error) VALUES (?, 1, ?, 'x')").run(id, t0 - 31 * 1440 * MIN);
    vi.stubGlobal('fetch', browser());
    await runScreenshotJob(env, t0, 10);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM screenshots').get().n).toBe(0);
  });
});
