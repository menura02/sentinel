import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { drainOutbox, enqueueAlerts } from '../alerts/outbox.js';
import { renderAlert } from '../alerts/messages.js';
import { buildReport, downtimeWithin, previousMonth, runMonthlyReportJob } from './monthly.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const start = Date.UTC(2026, 10, 1); // November 2026: 30 days
const end = Date.UTC(2026, 11, 1);
const now = end + 5 * MIN;
/** @type {ReturnType<typeof createTestD1>} */
let db;
let siteId;

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', ?, 0)").run(start - DAY).lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(siteId);
});

const incident = (kind, opened, closed, cause = 'http_503') =>
  db.raw.prepare('INSERT INTO incidents (site_id, kind, cause, opened_at, closed_at) VALUES (?, ?, ?, ?, ?)').run(siteId, kind, cause, opened, closed);

describe('previousMonth', () => {
  it('returns the previous UTC calendar month, across years', () => {
    expect(previousMonth(now)).toEqual({ month: '2026-11', start, end });
    expect(previousMonth(Date.UTC(2027, 0, 1, 3))).toEqual({ month: '2026-12', start: Date.UTC(2026, 11, 1), end: Date.UTC(2027, 0, 1) });
  });
});

describe('downtimeWithin', () => {
  it('clips to the period and merges overlaps', () => {
    expect(downtimeWithin([
      { opened_at: start - HOUR, closed_at: start + HOUR },
      { opened_at: start + 10 * HOUR, closed_at: start + 12 * HOUR },
      { opened_at: start + 11 * HOUR, closed_at: start + 13 * HOUR },
      { opened_at: end - HOUR, closed_at: null },
    ], start, end)).toBe(HOUR + 3 * HOUR + HOUR);
  });
});

describe('buildReport', () => {
  it('summarises uptime, incidents, response times and security state', async () => {
    incident('down', start + DAY, start + DAY + 3 * HOUR, 'timeout');
    incident('keyword', start + 2 * DAY, start + 2 * DAY + HOUR);
    incident('down', start - 10 * DAY, start - 9 * DAY); // before the month
    for (let i = 1; i <= 20; i++) db.raw.prepare('INSERT INTO checks (site_id, ts, ok, response_ms) VALUES (?, ?, 1, ?)').run(siteId, start + i * HOUR, i * 10);
    db.raw.prepare('INSERT INTO checks (site_id, ts, ok, response_ms) VALUES (?, ?, 1, 9999)').run(siteId, end + MIN); // after the month
    db.raw.prepare(`UPDATE site_state SET headers = ?, cookies = ?, version_leaks = '[]', https_redirect_ok = 1, ssl_not_after = ?, broken_links = ? WHERE site_id = ?`)
      .run('["Strict-Transport-Security","X-Frame-Options"]', '[{"name":"a","secure":true,"httponly":false,"samesite":"Lax"}]', end + 40 * DAY, '[{"url":"https://shop.example/x","status":404}]', siteId);
    db.raw.prepare("INSERT INTO scores (site_id, day, grade, points, issues) VALUES (?, '2026-11-30', 'C', 72, '[]'), (?, '2026-12-01', 'A', 95, '[]')").run(siteId, siteId);

    const report = await buildReport(db, { id: siteId, created_at: start - DAY }, previousMonth(now));
    expect(report).toEqual({
      month: '2026-11',
      uptime: 99.58,
      downtime_ms: 3 * HOUR,
      incidents: 2,
      down_incidents: 1,
      incident_list: [{ opened_at: start + DAY, duration_ms: 3 * HOUR, cause: 'timeout' }],
      checks: 20,
      avg_ms: 105,
      p95_ms: 190,
      security: { grade: { grade: 'C', points: 72 }, headers: 2, https_redirect: true, ssl_days: 40, weak_cookies: 1, version_leaks: 0, broken_links: 1, scripts_pending: 0 },
    });
  });

  it('counts uptime only from when the site was added', async () => {
    incident('down', end - 2 * DAY, end - DAY);
    const report = await buildReport(db, { id: siteId, created_at: end - 4 * DAY }, previousMonth(now));
    expect(report.uptime).toBe(75);
  });
});

describe('runMonthlyReportJob', () => {
  it('queues one report per active site and month, never twice', async () => {
    const paused = Number(db.raw.prepare("INSERT INTO sites (name, url, active, created_at, updated_at) VALUES ('Old', 'https://old.example/', 0, 0, 0)").run().lastInsertRowid);
    db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('New', 'https://new.example/', ?, 0)").run(end + MIN);
    const first = await runMonthlyReportJob({ DB: db }, now);
    expect(first.requests).toBe(0);
    expect(first.alerts.map((a) => [a.dedupKey, a.siteId])).toEqual([[`monthly_report:${siteId}:2026-11`, siteId]]);
    expect((await runMonthlyReportJob({ DB: db }, now + MIN)).alerts).toEqual([]);
    expect(db.raw.prepare('SELECT site_id FROM reports').all().map((r) => r.site_id)).toEqual([siteId]);
    expect(paused).toBeGreaterThan(0);
  });

  it('sends the report by email only, to the site\'s own email channel or else the default ones', async () => {
    const tg = Number(db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('telegram', 'Ops', 'ALERT_TELEGRAM_OPS', 0)").run().lastInsertRowid);
    const ops = Number(db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops mail', 'ALERT_EMAIL_OPS', 0)").run().lastInsertRowid);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const env = { DB: db, ALERT_EMAIL_FROM: 'sentinel@x.example', ALERT_EMAIL_OPS: 'ops@x.example', ALERT_TELEGRAM_OPS: '1', TELEGRAM_BOT_TOKEN: 't', EMAIL: { send: vi.fn(async () => ({})) } };
    db.raw.prepare('UPDATE sites SET maintenance = 1 WHERE id = ?').run(siteId); // reports are not alerts: maintenance does not hold them

    const { alerts } = await runMonthlyReportJob(env, now);
    await enqueueAlerts(db, alerts, now);
    expect(await drainOutbox(env, now, 10)).toMatchObject({ sent: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(env.EMAIL.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ops@x.example', subject: '[Sentinel] Aylık rapor 2026-11: Shop' }));
    expect(tg).toBeGreaterThan(0);
    expect(ops).toBeGreaterThan(0);
  });
});

describe('report message', () => {
  const payload = {
    site_name: 'Shop', site_url: 'https://shop.example/', month: '2026-11', uptime: 99.58, downtime_ms: 3 * HOUR, incidents: 2, down_incidents: 1,
    incident_list: [{ opened_at: start + DAY, duration_ms: 3 * HOUR, cause: 'timeout' }], checks: 20, avg_ms: 105, p95_ms: 190,
    security: { grade: { grade: 'B', points: 85 }, headers: 2, https_redirect: true, ssl_days: 40, weak_cookies: 1, version_leaks: 0, broken_links: 0, scripts_pending: 1 },
  };

  it('renders in English', () => {
    const { subject, text } = renderAlert('monthly_report', payload, 'en');
    expect(subject).toBe('[Sentinel] Monthly report 2026-11: Shop');
    expect(text).toContain('Uptime: 99.58%');
    expect(text).toContain('Incidents: 2 (1 outages)');
    expect(text).toContain('Response time: average 105 ms, p95 190 ms');
    expect(text).toMatch(/- 2 Nov, 00:00 UTC, 3 h.* \(timeout\)/);
    expect(text).toContain('Security grade: B (85/100)');
    expect(text).toContain('Security headers: 2/6');
    expect(text).toContain('Broken links: none');
    expect(text).toContain('Script domains awaiting review: 1');
  });

  it('renders in Turkish', () => {
    const { text } = renderAlert('monthly_report', { ...payload, incident_list: [], downtime_ms: 0 }, 'tr');
    expect(text).toContain('Çalışma oranı: %99,58');
    expect(text).toContain('Bu ay kesinti olmadı.');
    expect(text).toContain('SSL sertifikası: 40 gün kaldı');
  });
});
