import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { ERROR_SHOWN_MS, pingWatchdog, recordTick, STALE_AFTER_MS, watchdogUrl, workerHealth } from './watchdog.js';

const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);
let db;
beforeEach(() => {
  db = createTestD1();
});

describe('worker health', () => {
  it('reports a worker that has never run as stale', async () => {
    expect(await workerHealth(db, t0)).toEqual({ last_tick_at: null, stale: true, last_error: null });
  });

  it('is fresh right after a tick and stale once ticks stop', async () => {
    await recordTick(db, t0, []);
    expect(await workerHealth(db, t0 + 60_000)).toEqual({ last_tick_at: t0, stale: false, last_error: null });
    expect((await workerHealth(db, t0 + STALE_AFTER_MS + 1)).stale).toBe(true);
  });

  it('keeps the latest job error for 24 hours, and a clean tick does not clear it early', async () => {
    await recordTick(db, t0, ['runDnsJob: Error: boom']);
    await recordTick(db, t0 + 60_000, []);
    expect((await workerHealth(db, t0 + 120_000)).last_error).toEqual({ at: t0, message: 'runDnsJob: Error: boom' });
    expect((await workerHealth(db, t0 + ERROR_SHOWN_MS + 1)).last_error).toBeNull();
  });

  it('ignores a malformed stored error', async () => {
    db.raw.prepare("INSERT INTO settings (key, value) VALUES ('worker_last_error', 'not json')").run();
    expect((await workerHealth(db, t0)).last_error).toBeNull();
  });
});

describe('outside watchdog ping', () => {
  it('accepts only http(s) URLs', () => {
    expect(watchdogUrl({})).toBeNull();
    expect(watchdogUrl({ WATCHDOG_URL: 'ftp://x.example/a' })).toBeNull();
    expect(watchdogUrl({ WATCHDOG_URL: 'not a url' })).toBeNull();
    expect(String(watchdogUrl({ WATCHDOG_URL: ' https://hc.example/abc ' }))).toBe('https://hc.example/abc');
  });

  it('pings the URL after a clean tick and /fail after a failed one', async () => {
    const fetchMock = vi.fn(async () => new Response('OK'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await pingWatchdog({ WATCHDOG_URL: 'https://hc.example/abc/' }, false)).toBe(1);
    expect(await pingWatchdog({ WATCHDOG_URL: 'https://hc.example/abc/' }, true)).toBe(1);
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(['https://hc.example/abc/', 'https://hc.example/abc/fail']);
  });

  it('makes no request without a URL and never throws', async () => {
    const fetchMock = vi.fn(async () => { throw new TypeError('network'); });
    vi.stubGlobal('fetch', fetchMock);
    expect(await pingWatchdog({}, false)).toBe(0);
    expect(await pingWatchdog({ WATCHDOG_URL: 'https://hc.example/abc' }, false)).toBe(1);
  });
});
