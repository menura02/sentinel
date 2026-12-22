import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { FakeHTMLRewriter } from '../../../test/htmlrewriter.js';
import worker from './index.js';
import { runHttpsRedirectJob } from '../../../packages/core/daily.js';
import { MAX_SITES_PER_TICK, RETRY_DELAY_MS, runTick, SUBREQUEST_LIMIT } from './tick.js';

const MINUTE = 60_000;
const t0 = Date.UTC(2026, 0, 1, 12, 3, 0);

/** @type {ReturnType<typeof createTestD1>} */
let db;

function addSite(url, interval = 5, active = 1) {
  return Number(
    db.raw
      .prepare("INSERT INTO sites (name, url, interval_min, active, created_at, updated_at) VALUES ('s', ?, ?, ?, ?, ?)")
      .run(url, interval, active, t0, t0).lastInsertRowid,
  );
}

/** Runs a tick without waiting for the retry delay. */
const tick = (t, opts = {}) => runTick({ DB: db }, t, { sleep: async () => {}, dailyJobs: false, ...opts });

beforeEach(() => {
  db = createTestD1();
});

describe('runTick', () => {
  it('checks due sites and records up and down results', async () => {
    const up = addSite('https://up.example');
    const down = addSite('https://down.example', 1);
    addSite('https://paused.example', 5, 0);
    const fetchMock = vi.fn(async (url) => new Response('', { status: url.includes('down') ? 503 : 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await tick(t0, { now: () => t0 + 500 });

    expect(result).toMatchObject({ checked: 2, pruned: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(3); // the failed site is retried once
    const checks = db.raw.prepare('SELECT site_id, ok, status_code, retried, error FROM checks ORDER BY site_id').all();
    expect(checks).toEqual([
      { site_id: up, ok: 1, status_code: 200, retried: 0, error: null },
      { site_id: down, ok: 0, status_code: 503, retried: 1, error: 'http_503' },
    ]);
    const next = db.raw.prepare('SELECT site_id, next_check_at FROM site_state ORDER BY site_id').all();
    expect(next).toEqual([
      { site_id: up, next_check_at: t0 + 5 * MINUTE },
      { site_id: down, next_check_at: t0 + MINUTE },
    ]);
  });

  it('sends no request to a site whose name points into a private network', async () => {
    const id = addSite('https://inside.example', 1);
    db.raw.prepare('UPDATE sites SET private_dns = 1 WHERE id = ?').run(id);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    db.raw.prepare("INSERT INTO settings (key, value) VALUES ('second_location', '1') ON CONFLICT (key) DO UPDATE SET value = '1'").run();
    await tick(t0);
    await tick(t0 + MINUTE);
    // No request, and the outage is not checked from a second location either.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.raw.prepare('SELECT DISTINCT ok, error FROM checks').all()).toEqual([{ ok: 0, error: 'private_address' }]);
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM incidents WHERE kind = 'down'").get().n).toBe(1);
  });

  it('does not follow or retry a redirect into a private network', async () => {
    addSite('https://moved.example', 1);
    const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }));
    vi.stubGlobal('fetch', fetchMock);
    await tick(t0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.raw.prepare('SELECT ok, error FROM checks').all()).toEqual([{ ok: 0, error: 'blocked_address' }]);
  });

  it('stays within the request limit when every site redirects, and still checks them all', async () => {
    for (let i = 0; i < 20; i++) addSite(`https://s${i}.example`, 60);
    const fetchMock = vi.fn(async (url) => {
      const { origin, pathname } = new URL(url);
      const hop = Number(pathname.slice(1) || 0);
      return hop < 5 ? new Response(null, { status: 302, headers: { location: `${origin}/${hop + 1}` } }) : new Response('ok');
    });
    vi.stubGlobal('fetch', fetchMock);
    let ticks = 0;
    const checked = () => Number(db.raw.prepare('SELECT COUNT(DISTINCT site_id) AS n FROM checks').get().n);
    while (checked() < 20 && ticks < 25) {
      fetchMock.mockClear();
      const before = checked();
      await tick(t0 + ticks++ * MINUTE);
      expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(SUBREQUEST_LIMIT);
      expect(checked()).toBeGreaterThan(before);
    }
    expect(checked()).toBe(20);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM checks WHERE ok = 0').get().n).toBe(0);
  });

  it('respects each site\'s interval across ticks', async () => {
    addSite('https://one.example', 1);
    addSite('https://five.example', 5);
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    const checkedPerTick = [];
    for (let m = 0; m < 10; m++) checkedPerTick.push((await tick(t0 + m * MINUTE)).checked);

    // The 1-minute site every tick; the 5-minute site on ticks 0 and 5.
    expect(checkedPerTick).toEqual([2, 1, 1, 1, 1, 2, 1, 1, 1, 1]);
  });

  it('checks no more than MAX_SITES_PER_TICK sites in one tick', async () => {
    for (let i = 0; i < MAX_SITES_PER_TICK + 5; i++) addSite(`https://s${i}.example`);
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    expect((await tick(t0)).checked).toBe(MAX_SITES_PER_TICK);
    expect((await tick(t0 + MINUTE)).checked).toBe(5);
    expect(fetchMock).toHaveBeenCalledTimes(MAX_SITES_PER_TICK + 5);
  });

  it('does nothing when no site is due', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await tick(t0)).toEqual({ checked: 0, pruned: 0, errors: [], results: [], reminders: [], notifications: { sent: 0, failed: 0, deferred: 0, suppressed: 0 } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('prunes old checks on the tick at minute 0', async () => {
    const id = addSite('https://a.example', 60, 0);
    db.raw.prepare('INSERT INTO checks (site_id, ts, ok) VALUES (?, ?, 1)').run(id, t0 - 40 * 24 * 60 * MINUTE);
    const onTheHour = Date.UTC(2026, 0, 1, 13, 0, 0);

    expect((await tick(onTheHour - MINUTE)).pruned).toBe(0);
    expect((await tick(onTheHour)).pruned).toBe(1);
  });
});

describe('keyword and security headers', () => {
  const html = (body, headers = {}) => new Response(`<html><body>${body}</body></html>`, { headers });

  it('reads the body only for sites with a keyword rule, with one request per site', async () => {
    const withKw = addSite('https://kw.example');
    const withoutKw = addSite('https://plain.example');
    db.raw.prepare("UPDATE sites SET keyword = 'Welcome' WHERE id = ?").run(withKw);
    const fetchMock = vi.fn(async () => html('Welcome home'));
    vi.stubGlobal('fetch', fetchMock);

    await tick(t0);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const state = db.raw.prepare('SELECT site_id, keyword_ok FROM site_state ORDER BY site_id').all();
    expect(state).toEqual([{ site_id: withKw, keyword_ok: 1 }, { site_id: withoutKw, keyword_ok: null }]);
  });

  it('reports a missing keyword on a 200 page without marking the check as failed', async () => {
    const id = addSite('https://kw.example');
    db.raw.prepare("UPDATE sites SET keyword = 'Welcome', error_keyword = 'database error' WHERE id = ?").run(id);
    vi.stubGlobal('fetch', vi.fn(async () => html('Database Error: too many connections')));

    const { results } = await tick(t0);

    expect(results).toEqual([{ siteId: id, transition: null, incidentId: null, findings: [
      { type: 'keyword', reason: 'missing' },
      { type: 'keyword', reason: 'error_word' },
    ] }]);
    expect(db.raw.prepare('SELECT ok FROM checks').get().ok).toBe(1);
    expect(db.raw.prepare('SELECT keyword_ok FROM site_state').get().keyword_ok).toBe(0);
  });

  it('stores security headers and reports one that disappears', async () => {
    const id = addSite('https://h.example', 1);
    const full = { 'Strict-Transport-Security': 'max-age=63072000', 'X-Frame-Options': 'DENY' };
    const responses = [html('', full), html('', { 'X-Frame-Options': 'DENY' })];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()));

    const first = await tick(t0);
    expect(first.results[0].findings).toEqual([]);
    expect(JSON.parse(db.raw.prepare('SELECT headers FROM site_state').get().headers)).toEqual([
      'Strict-Transport-Security', 'X-Frame-Options',
    ]);

    const second = await tick(t0 + MINUTE);
    expect(second.results[0]).toMatchObject({ siteId: id, findings: [{ type: 'header_lost', header: 'Strict-Transport-Security' }] });
    expect(JSON.parse(db.raw.prepare('SELECT headers FROM site_state').get().headers)).toEqual(['X-Frame-Options']);
  });

  it('keeps the last known headers while the site is down', async () => {
    addSite('https://h.example', 1);
    const responses = [
      html('', { 'X-Frame-Options': 'DENY' }),
      new Response('bad gateway', { status: 502 }),
      html('', { 'X-Frame-Options': 'DENY' }),
    ];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()));

    await tick(t0);
    const down = await tick(t0 + MINUTE);
    expect(down.results[0].findings).toEqual([]);
    expect(db.raw.prepare('SELECT headers FROM site_state').get().headers).toBe('["X-Frame-Options"]');
    const back = await tick(t0 + 2 * MINUTE);
    expect(back.results[0].findings).toEqual([]);
  });
});

describe('retry and confirmation', () => {
  /** A fetch mock that serves the given statuses in order (0 = network error). */
  function serve(...statuses) {
    const fetchMock = vi.fn(async () => {
      const status = statuses.shift();
      if (status === undefined) throw new Error('unexpected request');
      if (status === 0) throw new TypeError('fetch failed');
      return new Response('', { status });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  const incidents = () => db.raw.prepare('SELECT site_id, kind, cause, opened_at, closed_at FROM incidents').all();
  const state = () => db.raw.prepare('SELECT consecutive_failures AS f, consecutive_successes AS s FROM site_state').get();

  it('retries a failed request once after a delay and counts the retry\'s result', async () => {
    addSite('https://a.example', 1);
    const fetchMock = serve(0, 200);
    const sleep = vi.fn(async () => {});

    await tick(t0, { sleep });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(RETRY_DELAY_MS);
    expect(db.raw.prepare('SELECT ok, retried FROM checks').get()).toEqual({ ok: 1, retried: 1 });
    expect(state()).toEqual({ f: 0, s: 1 });
  });

  it('does not retry a successful request', async () => {
    addSite('https://a.example', 1);
    const sleep = vi.fn(async () => {});
    serve(200);
    await tick(t0, { sleep });
    expect(sleep).not.toHaveBeenCalled();
  });

  it('opens a down incident only after two consecutive failed checks', async () => {
    const id = addSite('https://a.example', 1);
    serve(500, 500, 0, 0);

    const first = await tick(t0, { now: () => t0 + 1000 });
    expect(first.results[0].transition).toBeNull();
    expect(incidents()).toEqual([]);
    expect(state()).toEqual({ f: 1, s: 0 });

    const second = await tick(t0 + MINUTE, { now: () => t0 + MINUTE + 1000 });
    expect(second.results[0]).toMatchObject({ transition: 'down', incidentId: expect.any(Number) });
    expect(incidents()).toEqual([{ site_id: id, kind: 'down', cause: 'network', opened_at: t0 + MINUTE + 1000, closed_at: null }]);
  });

  it('does not open an incident for a single failure between successes', async () => {
    addSite('https://a.example', 1);
    serve(200, 500, 500, 200, 200);
    for (let m = 0; m < 3; m++) {
      const { results } = await tick(t0 + m * MINUTE);
      expect(results[0].transition).toBeNull();
    }
    expect(incidents()).toEqual([]);
  });

  it('closes the incident only after two consecutive successful checks', async () => {
    addSite('https://a.example', 1);
    // down, down (opens), up, down, up, up (closes)
    serve(500, 500, 500, 500, 200, 500, 500, 200, 200);
    const transitions = [];
    for (let m = 0; m < 6; m++) transitions.push((await tick(t0 + m * MINUTE, { now: () => t0 + m * MINUTE })).results[0].transition);

    expect(transitions).toEqual([null, 'down', null, null, null, 'recovered']);
    const [incident] = incidents();
    expect(incident).toMatchObject({ opened_at: t0 + MINUTE, closed_at: t0 + 5 * MINUTE });
  });

  it('does not open a second incident while one is open', async () => {
    addSite('https://a.example', 1);
    serve(...Array(10).fill(500));
    const transitions = [];
    for (let m = 0; m < 5; m++) transitions.push((await tick(t0 + m * MINUTE)).results[0].transition);
    expect(transitions).toEqual([null, 'down', null, null, null]);
    expect(incidents()).toHaveLength(1);
  });

  it('uses the confirmation counts from settings', async () => {
    addSite('https://a.example', 1);
    db.raw.prepare("UPDATE settings SET value = '3' WHERE key = 'fail_confirm_count'").run();
    serve(...Array(6).fill(500));
    const transitions = [];
    for (let m = 0; m < 3; m++) transitions.push((await tick(t0 + m * MINUTE)).results[0].transition);
    expect(transitions).toEqual([null, null, 'down']);
  });
});

describe('still down reminders', () => {
  it('reminds about an open incident on ticks where the site is not due', async () => {
    const id = addSite('https://a.example', 60);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    db.raw.prepare("UPDATE settings SET value = '1' WHERE key = 'fail_confirm_count'").run();

    const first = await tick(t0, { now: () => t0 });
    expect(first.results[0].transition).toBe('down');

    const reminders = [];
    for (let m = 1; m <= 40; m++) {
      const r = await tick(t0 + m * MINUTE, { now: () => t0 + m * MINUTE });
      expect(r.checked).toBe(0);
      reminders.push(...r.reminders.map((x) => [m, x.siteId, x.reminderCount]));
    }
    expect(reminders).toEqual([[30, id, 1]]);
  });
});

describe('alerts', () => {
  const EMAIL = () => ({ send: vi.fn(async () => ({ messageId: 'm' })) });
  function addEmailChannel() {
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', 'ALERT_EMAIL_OPS', 0)").run();
  }
  const envWith = (email) => ({ DB: db, EMAIL: email, ALERT_EMAIL_FROM: 'sentinel@x.example', ALERT_EMAIL_OPS: 'ops@x.example' });
  const subjects = (email) => email.send.mock.calls.map((c) => c[0].subject);

  it('sends one down alert, reminders and one recovery alert over an outage', async () => {
    addSite('https://shop.example', 1);
    addEmailChannel();
    const email = EMAIL();
    // 3 failed ticks (each with a retry), then up for 2 ticks
    const statuses = [...Array(6).fill(503), ...Array(40).fill(200)];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: statuses.shift() })));
    db.raw.prepare("UPDATE settings SET value = '1' WHERE key = 'reminder_first_min'").run();
    db.raw.prepare("UPDATE settings SET value = 'en' WHERE key = 'language'").run();

    for (let m = 0; m < 5; m++) {
      await runTick(envWith(email), t0 + m * MINUTE, { dailyJobs: false, sleep: async () => {}, now: () => t0 + m * MINUTE });
    }
    expect(subjects(email)).toEqual([
      '[Sentinel] Down: s',
      '[Sentinel] Still down: s',
      '[Sentinel] Recovered: s',
    ]);
    expect(email.send.mock.calls[2][0].text).toContain('Downtime: 3 min');
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM events WHERE status = 'sent'").get().n).toBe(3);
  });

  it('sends a keyword alert once per incident and a header alert once per loss', async () => {
    const id = addSite('https://shop.example', 1);
    db.raw.prepare("UPDATE sites SET keyword = 'Welcome' WHERE id = ?").run(id);
    addEmailChannel();
    const email = EMAIL();
    const pages = [
      new Response('Welcome', { headers: { 'X-Frame-Options': 'DENY' } }),
      new Response('Oops'),
      new Response('Oops'),
      new Response('Welcome'),
      new Response('Oops'),
    ];
    vi.stubGlobal('fetch', vi.fn(async () => pages.shift()));

    for (let m = 0; m < 5; m++) await runTick(envWith(email), t0 + m * MINUTE, { dailyJobs: false, sleep: async () => {} });

    expect(subjects(email)).toEqual([
      '[Sentinel] Anahtar kelime: s',
      '[Sentinel] Güvenlik başlığı kayboldu: s',
      '[Sentinel] Çözüldü: s',
      '[Sentinel] Anahtar kelime: s',
    ]);
    const incidents = db.raw.prepare("SELECT closed_at IS NULL AS open FROM incidents WHERE kind = 'keyword' ORDER BY id").all();
    expect(incidents).toEqual([{ open: 0 }, { open: 1 }]);
  });

  it('sends one slow response alert and one resolved message', async () => {
    addSite('https://shop.example', 1);
    db.raw.prepare("UPDATE settings SET value = 'en' WHERE key = 'language'").run();
    addEmailChannel();
    const email = EMAIL();
    let ms = 2000;
    const spy = vi.spyOn(performance, 'now');
    const clock = vi.spyOn(Date, 'now');
    let time = t0;
    spy.mockImplementation(() => time);
    clock.mockImplementation(() => time);
    vi.stubGlobal('fetch', vi.fn(async () => {
      time += ms;
      return new Response('ok');
    }));
    const run = async (from, to) => {
      for (let m = from; m < to; m++) {
        time = t0 + m * MINUTE;
        await runTick(envWith(email), time, { dailyJobs: false, sleep: async () => {} });
      }
    };
    const open = () => db.raw.prepare("SELECT cause, severity, closed_at IS NULL AS open FROM incidents WHERE kind = 'slow'").all();
    try {
      await run(0, 2);
      expect(open()).toEqual([]);
      await run(2, 5);
      expect(open()).toEqual([{ cause: '2000 ms', severity: 'medium', open: 1 }]);
      expect(subjects(email)).toEqual(['[Sentinel] Slow response: s']);
      expect(email.send.mock.calls[0][0].text).toContain('2000 ms');
      ms = 100;
      await run(5, 9);
      expect(subjects(email)).toEqual(['[Sentinel] Slow response: s', '[Sentinel] Resolved: s']);
      expect(open()[0].open).toBe(0);

      // Switched off while open: closed without a message.
      ms = 2000;
      await run(9, 12);
      db.raw.prepare("UPDATE settings SET value = '0' WHERE key = 'slow_threshold_ms'").run();
      await run(12, 14);
      expect(open().map((r) => r.open)).toEqual([0, 0]);
      expect(subjects(email)).toHaveLength(3);
    } finally {
      spy.mockRestore();
      clock.mockRestore();
    }
  });

  it('sends nothing during maintenance and resumes reminders afterwards', async () => {
    const id = addSite('https://shop.example', 1);
    db.raw.prepare('UPDATE sites SET maintenance = 1 WHERE id = ?').run(id);
    addEmailChannel();
    const email = EMAIL();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));

    for (let m = 0; m < 3; m++) await runTick(envWith(email), t0 + m * MINUTE, { dailyJobs: false, sleep: async () => {}, now: () => t0 + m * MINUTE });
    expect(email.send).not.toHaveBeenCalled();
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM incidents WHERE kind = 'down' AND closed_at IS NULL").get().n).toBe(1);

    db.raw.prepare('UPDATE sites SET maintenance = 0 WHERE id = ?').run(id);
    for (let m = 3; m <= 31; m++) await runTick(envWith(email), t0 + m * MINUTE, { dailyJobs: false, sleep: async () => {}, now: () => t0 + m * MINUTE });
    expect(subjects(email)).toEqual(['[Sentinel] Hâlâ çökük: s']);
  });

  it('leaves room in the subrequest budget for checks', async () => {
    for (let i = 0; i < MAX_SITES_PER_TICK; i++) addSite(`https://s${i}.example`, 1);
    db.raw.prepare("UPDATE settings SET value = '1' WHERE key = 'fail_confirm_count'").run();
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('telegram', 'Ops', 'ALERT_TELEGRAM_OPS', 0)").run();
    const fetchMock = vi.fn(async (url) => new Response('{}', { status: String(url).includes('telegram') ? 200 : 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const r = await runTick({ DB: db, TELEGRAM_BOT_TOKEN: 't', ALERT_TELEGRAM_OPS: '1' }, t0, { dailyJobs: false, sleep: async () => {} });

    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(SUBREQUEST_LIMIT);
    expect(r.notifications).toEqual({ sent: 8, failed: 0, deferred: 12, suppressed: 0 });
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM outbox').get().n).toBe(12);
  });
});

describe('site status', () => {
  const status = () => db.raw.prepare('SELECT status FROM site_state').get().status;

  it('moves UNKNOWN → UP → (unconfirmed failure) UP → DOWN → (one success) DOWN → UP', async () => {
    addSite('https://a.example', 1);
    const statuses = [200, 500, 500, 500, 500, 200, 200];
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: statuses.shift() })));
    const seen = [];
    for (let m = 0; m < 5; m++) {
      await tick(t0 + m * MINUTE);
      seen.push(status());
    }
    expect(seen).toEqual(['UP', 'UP', 'DOWN', 'DOWN', 'UP']);
  });

  it('stays UNKNOWN while a new site fails before confirmation', async () => {
    addSite('https://a.example', 1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
    await tick(t0);
    expect(status()).toBe('UNKNOWN');
    await tick(t0 + MINUTE);
    expect(status()).toBe('DOWN');
  });

  it('keeps tracking health for a site in maintenance mode', async () => {
    const id = addSite('https://a.example', 1);
    db.raw.prepare('UPDATE sites SET maintenance = 1 WHERE id = ?').run(id);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    await tick(t0);
    expect(status()).toBe('UP');
  });
});

describe('script change detection', () => {
  it('approves the first scan, then alerts once about a new script domain', async () => {
    vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter);
    const id = addSite('https://shop.example', 1);
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', 'ALERT_EMAIL_OPS', 0)").run();
    const email = { send: vi.fn(async () => ({})) };
    const env = { DB: db, EMAIL: email, ALERT_EMAIL_FROM: 'a@x.example', ALERT_EMAIL_OPS: 'b@x.example' };
    const clean = '<script src="/app.js"></script><script src="https://cdn.example/lib.js"></script>';
    const hacked = `${clean}<script src="https://evil.example/x.js"></script>`;
    const pages = [clean, hacked, hacked];
    vi.stubGlobal('fetch', vi.fn(async () => new Response(pages.shift(), { headers: { 'content-type': 'text/html' } })));

    const first = await runTick(env, t0, { dailyJobs: false, sleep: async () => {} });
    expect(first.results[0].findings).toEqual([]);
    const second = await runTick(env, t0 + MINUTE, { dailyJobs: false, sleep: async () => {} });
    expect(second.results[0].findings).toEqual([{ type: 'new_script', domain: 'evil.example' }]);
    const third = await runTick(env, t0 + 2 * MINUTE, { dailyJobs: false, sleep: async () => {} });
    expect(third.results[0].findings).toEqual([]);

    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].text).toContain('evil.example');
    const rows = db.raw.prepare('SELECT domain, status FROM script_baseline WHERE site_id = ? ORDER BY domain').all(id);
    expect(rows).toEqual([
      { domain: 'cdn.example', status: 'approved' },
      { domain: 'evil.example', status: 'pending' },
      { domain: 'shop.example', status: 'approved' },
    ]);
  });
});

describe('cookies, version leaks and the HTTPS redirect', () => {
  it('stores cookie flags and version leaks, and alerts about a weak cookie once', async () => {
    addSite('https://shop.example', 1);
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', 'ALERT_EMAIL_OPS', 0)").run();
    const email = { send: vi.fn(async () => ({})) };
    const env = { DB: db, EMAIL: email, ALERT_EMAIL_FROM: 'a@x.example', ALERT_EMAIL_OPS: 'b@x.example' };
    const response = () => {
      const headers = new Headers({ Server: 'Apache/2.4.41' });
      headers.append('Set-Cookie', 'sid=abc; Secure; HttpOnly; SameSite=Lax');
      headers.append('Set-Cookie', 'cart=42; Path=/');
      return new Response('ok', { headers });
    };
    vi.stubGlobal('fetch', vi.fn(async () => response()));

    await runTick(env, t0, { dailyJobs: false, sleep: async () => {} });
    await runTick(env, t0 + MINUTE, { dailyJobs: false, sleep: async () => {} });

    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].text).toContain('cart');
    const st = db.raw.prepare('SELECT cookies, version_leaks FROM site_state').get();
    expect(JSON.parse(st.cookies).map((c) => c.name)).toEqual(['cart', 'sid']);
    expect(st.cookies).not.toContain('abc');
    expect(JSON.parse(st.version_leaks)).toEqual([{ header: 'Server', value: 'Apache/2.4.41' }]);
  });

  it('runs the daily HTTPS redirect check within the subrequest budget', async () => {
    addSite('https://shop.example', 1);
    const fetchMock = vi.fn(async (url) =>
      String(url).startsWith('http://') ? new Response(null, { status: 301, headers: { location: 'https://shop.example/' } }) : new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);

    await runTick({ DB: db }, t0, { sleep: async () => {} });
    await runTick({ DB: db }, t0 + MINUTE, { sleep: async () => {} });

    expect(db.raw.prepare('SELECT https_redirect_ok, https_checked_at FROM site_state').get()).toEqual({ https_redirect_ok: 1, https_checked_at: expect.any(Number) });
    expect(fetchMock.mock.calls.filter(([u]) => String(u).startsWith('http://'))).toHaveLength(1);
  });

  it('stays within the subrequest limit with checks, retries, the daily job and alerts', async () => {
    for (let i = 0; i < MAX_SITES_PER_TICK; i++) addSite(`https://s${i}.example`, 1);
    db.raw.prepare("UPDATE settings SET value = '1' WHERE key = 'fail_confirm_count'").run();
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('telegram', 'Ops', 'ALERT_TELEGRAM_OPS', 0)").run();
    // the first tick creates the state rows the daily job needs
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    await runTick({ DB: db }, t0, { sleep: async () => {}, dailyJobs: false });

    const fetchMock = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes('telegram')) return new Response('{}');
      if (u.startsWith('http://')) return new Response(null, { status: 301, headers: { location: '/again' } });
      return new Response('', { status: 503 });
    });
    vi.stubGlobal('fetch', fetchMock);
    await runTick({ DB: db, TELEGRAM_BOT_TOKEN: 't', ALERT_TELEGRAM_OPS: '1' }, t0 + MINUTE, { sleep: async () => {}, jobs: [runHttpsRedirectJob] });

    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(SUBREQUEST_LIMIT);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).startsWith('http://'))).toHaveLength(3);
  });
});

describe('daily job failures', () => {
  const env = (email) => ({ DB: db, EMAIL: email, ALERT_EMAIL_FROM: 'a@x.example', ALERT_EMAIL_OPS: 'b@x.example' });
  beforeEach(() => {
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', 'ALERT_EMAIL_OPS', 0)").run();
    db.raw.prepare("UPDATE settings SET value = '1' WHERE key = 'fail_confirm_count'").run();
  });

  it('still sends the down alert when a daily job throws', async () => {
    addSite('https://shop.example', 1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const email = { send: vi.fn(async () => ({})) };
    const broken = async function brokenJob() { throw new Error('D1_ERROR: boom'); };

    const result = await runTick(env(email), t0, { sleep: async () => {}, jobs: [broken] });

    expect(result.errors).toEqual(['brokenJob: Error: D1_ERROR: boom']);
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].subject).toContain('s');
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM events WHERE status = 'sent' AND type = 'down'").get().n).toBe(1);
  });

  it('queues the alerts of the jobs that finished and skips the rest of the tick\'s jobs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const email = { send: vi.fn(async () => ({})) };
    const done = vi.fn(async () => ({
      requests: 0,
      alerts: [{ dedupKey: 'hb:x', type: 'heartbeat_late', siteId: null, payload: { heartbeat_name: 'Backup', last_ping_at: null } }],
    }));
    const broken = vi.fn(async () => { throw new TypeError('x is undefined'); });
    const later = vi.fn(async () => ({ requests: 0, alerts: [] }));

    const result = await runTick(env(email), t0, { sleep: async () => {}, jobs: [done, broken, later] });

    expect(later).not.toHaveBeenCalled();
    expect(result.errors).toHaveLength(1);
    expect(email.send).toHaveBeenCalledTimes(1);
  });

  it('reports no errors on a normal tick', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    const result = await runTick({ DB: db }, t0, { sleep: async () => {}, jobs: [async () => ({ requests: 0, alerts: [] })] });
    expect(result.errors).toEqual([]);
  });
});

describe('worker watchdog', () => {
  it('records each tick and pings the outside watchdog', async () => {
    const fetchMock = vi.fn(async () => new Response('OK'));
    vi.stubGlobal('fetch', fetchMock);
    await runTick({ DB: db, WATCHDOG_URL: 'https://hc.example/abc' }, t0, { now: () => t0 + 1000, dailyJobs: false });
    expect(db.raw.prepare("SELECT value FROM settings WHERE key = 'worker_last_tick_at'").get().value).toBe(String(t0 + 1000));
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(['https://hc.example/abc']);
  });

  it('records a job error and pings /fail', async () => {
    const fetchMock = vi.fn(async () => new Response('OK'));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = async function brokenJob() { throw new Error('boom'); };
    await runTick({ DB: db, WATCHDOG_URL: 'https://hc.example/abc' }, t0, { now: () => t0, jobs: [broken] });
    expect(JSON.parse(db.raw.prepare("SELECT value FROM settings WHERE key = 'worker_last_error'").get().value)).toEqual({ at: t0, message: 'brokenJob: Error: boom' });
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(['https://hc.example/abc/fail']);
  });
});

describe('API checks', () => {
  function addApiSite(fields) {
    const id = addSite('https://api.example/health', 1);
    const sets = Object.keys(fields).map((k) => `${k} = ?`).join(', ');
    db.raw.prepare(`UPDATE sites SET ${sets} WHERE id = ?`).run(...Object.values(fields), id);
    return id;
  }

  it('sends the method, headers, body and the Authorization secret, and checks the JSON', async () => {
    addApiSite({
      http_method: 'POST',
      request_headers: '{"X-Tenant":"acme"}',
      request_body: '{"ping":true}',
      auth_secret: 'CHECK_API',
      expected_status: '200',
      json_assertions: '[{"path":"status","op":"==","value":"ok"}]',
    });
    const fetchMock = vi.fn(async () => Response.json({ status: 'degraded' }));
    vi.stubGlobal('fetch', fetchMock);
    await runTick({ DB: db, CHECK_API: 'Bearer s3cret' }, t0, { sleep: async () => {}, dailyJobs: false });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.example/health');
    expect(init).toMatchObject({ method: 'POST', body: '{"ping":true}' });
    expect(init.headers).toMatchObject({ 'X-Tenant': 'acme', Authorization: 'Bearer s3cret', 'Content-Type': 'application/json' });
    expect(fetchMock).toHaveBeenCalledTimes(2); // the failed assertion is retried like any failure
    expect(db.raw.prepare('SELECT ok, error FROM checks').get()).toEqual({ ok: 0, error: 'assertion:status' });
  });

  it('fails without a request when the Authorization secret is missing', async () => {
    addApiSite({ auth_secret: 'CHECK_API' });
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    await runTick({ DB: db }, t0, { sleep: async () => {}, dailyJobs: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.raw.prepare('SELECT ok, error FROM checks').get()).toEqual({ ok: 0, error: 'missing_secret' });
  });

  it('does not read a body for HEAD requests', async () => {
    addApiSite({ http_method: 'HEAD' });
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await runTick({ DB: db }, t0, { sleep: async () => {}, dailyJobs: false });
    expect(fetchMock.mock.calls[0][1].method).toBe('HEAD');
    expect(db.raw.prepare('SELECT ok FROM checks').get().ok).toBe(1);
  });

  it('refuses an auth secret name outside CHECK_ in the database', () => {
    expect(() => addApiSite({ auth_secret: 'TELEGRAM_BOT_TOKEN' })).toThrow();
  });
});

describe('second-location confirmation', () => {
  const GP = 'https://api.globalping.io/v1/measurements';
  beforeEach(() => {
    db.raw.prepare("UPDATE settings SET value = '1' WHERE key = 'fail_confirm_count'").run();
    db.raw.prepare("INSERT INTO settings (key, value) VALUES ('second_location', '1')").run();
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', 'ALERT_EMAIL_OPS', 0)").run();
  });
  const env = (email) => ({ DB: db, EMAIL: email, ALERT_EMAIL_FROM: 'a@x.example', ALERT_EMAIL_OPS: 'b@x.example' });
  /** The site fails; Globalping probes answer with the given status code. */
  const stub = (probeStatus) => vi.fn(async (url, init) => {
    const u = String(url);
    if (u === GP) return Response.json({ id: 'm1', probesCount: 1 }, { status: 202 });
    if (u.startsWith(GP)) return Response.json({ status: 'finished', results: [{ probe: { country: 'DE', city: 'Berlin' }, result: { status: 'finished', statusCode: probeStatus } }] });
    return new Response('', { status: 503 });
  });

  it('holds the down alert when another location reaches the site', async () => {
    const id = addSite('https://shop.example', 1);
    vi.stubGlobal('fetch', stub(200));
    const email = { send: vi.fn(async () => ({})) };
    await runTick(env(email), t0, { sleep: async () => {}, dailyJobs: false });
    expect(email.send).not.toHaveBeenCalled();
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM incidents WHERE site_id = ?").get(id).n).toBe(0);
    expect(db.raw.prepare("SELECT status FROM events WHERE type = 'second_location'").get()).toEqual({ status: 'suppressed' });
  });

  it('sends the down alert with the places that confirmed it', async () => {
    addSite('https://shop.example', 1);
    vi.stubGlobal('fetch', stub(503));
    db.raw.prepare("UPDATE settings SET value = 'en' WHERE key = 'language'").run();
    const email = { send: vi.fn(async () => ({})) };
    await runTick(env(email), t0, { sleep: async () => {}, dailyJobs: false });
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].text).toContain('Also unreachable from elsewhere: Berlin, DE.');
  });

  it('asks nobody when the option is off', async () => {
    db.raw.prepare("UPDATE settings SET value = '0' WHERE key = 'second_location'").run();
    addSite('https://shop.example', 1);
    const fetchMock = stub(200);
    vi.stubGlobal('fetch', fetchMock);
    await runTick(env({ send: vi.fn(async () => ({})) }), t0, { sleep: async () => {}, dailyJobs: false });
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith(GP))).toBe(false);
  });

  it('skips confirmation when the checks leave too little budget', async () => {
    for (let i = 0; i < MAX_SITES_PER_TICK; i++) addSite(`https://s${i}.example`, 1);
    const fetchMock = stub(200);
    vi.stubGlobal('fetch', fetchMock);
    await runTick(env({ send: vi.fn(async () => ({})) }), t0, { sleep: async () => {}, dailyJobs: false });
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(SUBREQUEST_LIMIT);
    expect(fetchMock.mock.calls.some(([u]) => String(u).startsWith(GP))).toBe(false);
  });
});

describe('heartbeats', () => {
  it('sends a late alert on the tick after the deadline', async () => {
    db.raw.prepare("INSERT INTO heartbeats (name, token_hash, interval_min, grace_min, created_at) VALUES ('Backup', ?, 5, 0, ?)").run('a'.repeat(64), t0);
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', 'ALERT_EMAIL_OPS', 0)").run();
    const email = { send: vi.fn(async () => ({})) };
    const env = { DB: db, EMAIL: email, ALERT_EMAIL_FROM: 'a@x.example', ALERT_EMAIL_OPS: 'b@x.example' };
    vi.stubGlobal('fetch', vi.fn());
    for (let m = 1; m <= 8; m++) await runTick(env, t0 + m * MINUTE, { now: () => t0 + m * MINUTE, dailyJobs: false });
    expect(email.send).toHaveBeenCalledTimes(1);
    expect(email.send.mock.calls[0][0].subject).toBe('[Sentinel] Heartbeat gecikti: Backup');
    expect(email.send.mock.calls[0][0].text).toContain('Henüz hiç ping gelmedi.');
  });
});

describe('worker entry point', () => {
  it('runs a tick on the scheduled event', async () => {
    addSite('https://a.example');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok')));
    await worker.scheduled({ scheduledTime: t0, cron: '* * * * *' }, { DB: db }, {});
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM checks').get().n).toBe(1);
  });
});

describe('worker test endpoint', () => {
  it('sends a test notification to a channel', async () => {
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', 'ALERT_EMAIL_OPS', 0)").run();
    const EMAIL = { send: vi.fn(async () => ({})) };
    const env = { DB: db, EMAIL, ALERT_EMAIL_FROM: 'a@x.example', ALERT_EMAIL_OPS: 'b@x.example' };
    const response = await worker.fetch(new Request('https://w/channels/1/test', { method: 'POST' }), env);
    expect(await response.json()).toEqual({ ok: true });
    expect(EMAIL.send).toHaveBeenCalledTimes(1);
  });

  it('rejects other paths and methods', async () => {
    expect((await worker.fetch(new Request('https://w/'), { DB: db })).status).toBe(404);
    expect((await worker.fetch(new Request('https://w/channels/1/test'), { DB: db })).status).toBe(405);
    expect((await worker.fetch(new Request('https://w/channels/9/test', { method: 'POST' }), { DB: db })).status).toBe(404);
  });
});
