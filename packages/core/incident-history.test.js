import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { SEVERITY } from './alerts/security-incidents.js';
import { listGrades, listIncidentHistory, MAX_ITEMS, parseHistoryFilter } from './incident-history.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const t0 = Date.UTC(2026, 5, 10, 12);
let db;
let shop;
let blog;

const addSite = (name) => Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES (?, 'https://x.example/', 0, 0)").run(name).lastInsertRowid);
const outage = (site, opened, closed = null, severity = 'critical', kind = 'down') =>
  Number(db.raw.prepare("INSERT INTO incidents (site_id, kind, cause, opened_at, closed_at, severity) VALUES (?, ?, 'http_503', ?, ?, ?)").run(site, kind, opened, closed, severity).lastInsertRowid);
const problem = (site, kind, subject, severity, opened, closed = null) =>
  db.raw.prepare('INSERT INTO security_incidents (site_id, kind, subject, severity, opened_at, closed_at) VALUES (?, ?, ?, ?, ?, ?)').run(site, kind, subject, severity, opened, closed);
const list = (query = '', now = t0, tz = 0) => listIncidentHistory(db, parseHistoryFilter(new URLSearchParams(query)), now, tz);

beforeEach(() => {
  db = createTestD1();
  shop = addSite('Shop');
  blog = addSite('Blog');
});

describe('incident history', () => {
  it('lists outages and security problems together, newest first, with start, end and severity', async () => {
    const id = outage(shop, t0 - 2 * HOUR, t0 - HOUR);
    db.raw.prepare("INSERT INTO screenshots (incident_id, site_id, taken_at, image) VALUES (?, ?, 0, x'00')").run(id, shop);
    problem(blog, 'header_lost', 'X-Frame-Options', 'medium', t0 - HOUR);
    const { items, summary, more } = await list();
    expect(more).toBe(false);
    expect(items).toMatchObject([
      { type: 'security', site_name: 'Blog', kind: 'header_lost', subject: 'X-Frame-Options', cause: null, severity: 'medium', opened_at: t0 - HOUR, closed_at: null, duration_ms: HOUR, has_screenshot: false },
      { type: 'availability', site_id: shop, kind: 'down', cause: 'http_503', severity: 'critical', closed_at: t0 - HOUR, duration_ms: HOUR, has_screenshot: true },
    ]);
    expect(summary).toEqual({ open: 1, opened: 2, closed: 1, avg_ms: HOUR });
  });

  it('applies every filter to the list, the numbers and the chart alike', async () => {
    outage(shop, t0 - HOUR);
    problem(shop, 'dns_record', 'A 192.0.2.1', 'high', t0 - HOUR);
    problem(blog, 'dns_record', 'A 192.0.2.2', 'high', t0 - HOUR);
    problem(blog, 'dnsbl', 'x', 'low', t0 - HOUR);
    for (const [query, n] of /** @type {[string, number][]} */ ([['', 4], [`site=${shop}`, 2], ['severity=high', 2], ['type=security', 3], ['type=availability', 1], [`site=${blog}&severity=high&type=security`, 1], ['severity=medium', 0]])) {
      const r = await list(query);
      expect(r.items, query).toHaveLength(n);
      expect(r.summary.opened, query).toBe(n);
      expect(r.chart.reduce((a, b) => a + b.critical + b.high + b.medium + b.low, 0), query).toBe(n);
    }
  });

  it('counts what began on each local day', async () => {
    // 22:30 UTC on the 9th is 01:30 on the 10th in Istanbul (offset -180).
    outage(shop, Date.UTC(2026, 5, 9, 22, 30), t0 - HOUR);
    const utc = await list();
    expect(utc.chart).toHaveLength(30);
    expect(utc.chart.at(-2).critical).toBe(1);
    const local = await list('', t0, -180);
    expect(local.chart.at(-1)).toEqual({ start: Date.UTC(2026, 5, 9, 21), critical: 1, high: 0, medium: 0, low: 0 });
  });

  it('keeps an incident that began before the period and was still open in it, without counting it as new', async () => {
    outage(shop, t0 - 60 * DAY, t0 - DAY);
    outage(blog, t0 - 60 * DAY, t0 - 50 * DAY);
    const month = await list('days=30');
    expect(month.items).toHaveLength(1);
    expect(month.summary).toMatchObject({ opened: 0, closed: 1 });
    expect(month.chart.every((b) => b.critical === 0)).toBe(true);
    const quarter = await list('days=90');
    expect(quarter.items).toHaveLength(2);
    expect(quarter).toMatchObject({ bar_days: 7 });
    expect(quarter.chart).toHaveLength(13);
    expect(quarter.chart.reduce((a, b) => a + b.critical, 0)).toBe(2);
    expect((await list('days=365')).chart).toHaveLength(52);
  });

  it('cuts a long list and says so', async () => {
    for (let i = 0; i <= MAX_ITEMS; i++) problem(shop, 'dns_record', String(i), 'high', t0 - i * 1000, t0);
    const r = await list();
    expect(r.items).toHaveLength(MAX_ITEMS);
    expect(r.more).toBe(true);
    expect(r.summary.opened).toBe(MAX_ITEMS + 1);
  });

  it.each(['days=31', 'days=x', 'site=0', 'site=1;DROP', 'severity=urgent', 'type=all', 'days=constructor'])('refuses %s', (query) => {
    expect(parseHistoryFilter(new URLSearchParams(query))).toBeNull();
  });

  it('has a name for every kind of problem in both languages', () => {
    const findings = ['exposed_file', 'seo_spam', 'takeover', 'dnsbl', 'outdated_cms', 'vulnerable_library', 'unsafe'];
    for (const lang of ['tr', 'en']) {
      const strings = JSON.parse(readFileSync(new URL(`../../apps/panel/public/i18n/${lang}.json`, import.meta.url), 'utf8'));
      for (const kind of [...Object.keys(SEVERITY), ...findings, 'down', 'slow', 'keyword']) expect(strings, `${lang} ${kind}`).toHaveProperty([`incident.${kind}`]);
    }
  });
});

describe('grade history', () => {
  it('returns the last 90 days, oldest first', async () => {
    const add = db.raw.prepare("INSERT INTO scores (site_id, day, grade, points, issues, rules_version) VALUES (?, ?, ?, ?, '[]', ?)");
    add.run(shop, '2026-01-01', 'F', 10, 1);
    add.run(shop, '2026-06-10', 'A', 95, 3);
    add.run(shop, '2026-03-13', 'C', 75, 2);
    add.run(blog, '2026-06-10', 'B', 85, 3);
    const r = await listGrades(db, shop, t0);
    expect(r).toMatchObject({ from: '2026-03-13', days: 90 });
    expect(r.grades.map((g) => ({ ...g }))).toEqual([
      { day: '2026-03-13', grade: 'C', points: 75, rules_version: 2 },
      { day: '2026-06-10', grade: 'A', points: 95, rules_version: 3 },
    ]);
  });
});
