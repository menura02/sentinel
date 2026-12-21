import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { recordFindings } from '../findings.js';
import { createIntegration, runIntegrationsJob } from '../integrations/index.js';
import { renderAlert } from './messages.js';
import { closeIncident, openIncident, resolvedAlert } from './security-incidents.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 5, 1);
/** @type {any} */
let db;
let siteId;
const rows = () => db.raw.prepare('SELECT kind, subject, severity, opened_at, closed_at FROM security_incidents ORDER BY id').all();

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
});

describe('incidents', () => {
  it('has one open row per problem and keeps every earlier one', async () => {
    const [first, again] = await db.batch([openIncident(db, siteId, 'dns_record', 'A 1', 1), openIncident(db, siteId, 'dns_record', 'A 1', 2)]);
    expect([first.results.length, again.results.length]).toEqual([1, 0]);
    const [closed, nothing] = await db.batch([closeIncident(db, siteId, 'dns_record', 'A 1', 3), closeIncident(db, siteId, 'dns_record', 'A 1', 4)]);
    expect([closed.results.length, nothing.results.length]).toEqual([1, 0]);
    await openIncident(db, siteId, 'dns_record', 'A 1', 5).run();
    expect(rows().map((r) => [r.opened_at, r.closed_at])).toEqual([[1, 3], [5, null]]);
  });

  it('is written with the findings, with their own severity', async () => {
    const found = [{ subject: '/.env', severity: 'critical' }];
    expect(await recordFindings(db, siteId, 'exposed_file', found, [], 1)).toEqual({ opened: ['/.env'], resolved: [] });
    expect(await recordFindings(db, siteId, 'exposed_file', found, [], 2)).toEqual({ opened: [], resolved: [] });
    expect(await recordFindings(db, siteId, 'exposed_file', [], ['/.env', '/info.php'], 3)).toEqual({ opened: [], resolved: ['/.env'] });
    expect(await recordFindings(db, siteId, 'exposed_file', found, [], 4)).toEqual({ opened: ['/.env'], resolved: [] });
    expect(rows()).toEqual([
      { kind: 'exposed_file', subject: '/.env', severity: 'critical', opened_at: 1, closed_at: 3 },
      { kind: 'exposed_file', subject: '/.env', severity: 'critical', opened_at: 4, closed_at: null },
    ]);
  });
});

describe('resolved alert', () => {
  it('is one message for everything a check found resolved', () => {
    expect(resolvedAlert(1, [], 'x')).toEqual([]);
    const items = Array.from({ length: 12 }, (_, i) => ({ kind: 'header_lost', subject: `H${i}` }));
    expect(resolvedAlert(1, items, 'x')).toMatchObject([{ dedupKey: 'resolved:1:x', payload: { more: 2 } }]);
  });

  it('names every kind of problem in both languages', () => {
    const kinds = ['keyword', 'header_lost', 'weak_cookie', 'script_domain', 'script_changed', 'no_https_redirect', 'ssl_expiring', 'dns_record', 'private_address', 'exposed_file', 'takeover', 'outdated_cms', 'unsafe'];
    const items = [
      ...kinds.map((kind) => ({ kind, subject: 'subject' })),
      { kind: 'seo_spam', subject: 'cloaking' },
      { kind: 'search_blocked', subject: 'robots_txt' },
      { kind: 'dnsbl', subject: 'spamcop:192.0.2.1' },
      { kind: 'page_resource', subject: 'inline_script #1a2b3c4d' },
      { kind: 'integration', subject: 'email_dns:dkim_missing:s1' },
    ];
    for (const lang of /** @type {const} */ (['tr', 'en'])) {
      const lines = renderAlert('resolved', { site_name: 'Shop', site_url: 'https://shop.example/', items, more: 0 }, lang).text.split('\n').filter((l) => l.startsWith('- '));
      expect(lines).toHaveLength(items.length);
      expect(new Set(lines).size).toBe(items.length);
      for (const { kind } of items) expect(lines).not.toContain(`- ${kind}`);
    }
  });
});

describe('integration problems', () => {
  it('end with one message, and a domain that gets closer to expiry has not ended', async () => {
    await createIntegration(db, { type: 'domain_expiry', site_id: siteId, config: { domain: 'shop.example' } }, t0);
    const keys = (value) => db.raw.prepare('UPDATE integrations SET alert_keys = ?, last_run_at = NULL').run(JSON.stringify(value));
    const rdap = (expires) =>
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ events: [{ eventAction: 'expiration', eventDate: new Date(expires).toISOString() }], services: [[['example'], ['https://rdap.example/']]] })));
    keys(['domain_expiring:30']);
    rdap(t0 + 5 * DAY);
    const closer = (await runIntegrationsJob({ DB: db }, t0, 20)).alerts;
    expect(closer.map((a) => a.type)).toEqual(['integration']);
    rdap(t0 + 400 * DAY);
    db.raw.prepare('UPDATE integrations SET last_run_at = NULL').run();
    const { alerts } = await runIntegrationsJob({ DB: db }, t0 + DAY, 20);
    expect(alerts).toMatchObject([{ type: 'resolved', siteId, payload: { items: [{ kind: 'integration', subject: 'domain_expiry:domain_expiring' }], label: 'shop.example' } }]);
  });
});

describe('migration 0032', () => {
  it('takes over the problems that are already known', () => {
    const raw = new DatabaseSync(':memory:');
    raw.exec('PRAGMA foreign_keys = ON');
    const dir = new URL('../../../migrations/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const run = (list) => list.forEach((f) => raw.exec(readFileSync(new URL(f, dir), 'utf8')));
    run(files.filter((f) => f < '0032'));
    raw.exec(`
      INSERT INTO sites (id, name, url, created_at, updated_at) VALUES (1, 'a', 'https://a.example/', 0, 0);
      INSERT INTO site_state (site_id, updated_at, https_redirect_ok, https_checked_at) VALUES (1, 0, 0, 7);
      INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen, resolved_at) VALUES (1, 'exposed_file', '/.env', 'critical', 5, 9, 9), (1, 'takeover', 'x.a.example', 'critical', 6, 9, NULL);
      INSERT INTO dns_baseline VALUES (1, 'NS', 'ns.evil.example', 'pending', 3, 3, NULL), (1, 'NS', 'ns.example', 'approved', 1, 3, 1);
      INSERT INTO incidents (site_id, kind, opened_at) VALUES (1, 'down', 1), (1, 'keyword', 1);
    `);
    run(files.filter((f) => f >= '0032'));
    expect(raw.prepare('SELECT kind, subject, opened_at, closed_at FROM security_incidents ORDER BY kind').all()).toEqual([
      { kind: 'dns_record', subject: 'NS ns.evil.example', opened_at: 3, closed_at: null },
      { kind: 'exposed_file', subject: '/.env', opened_at: 5, closed_at: 9 },
      { kind: 'no_https_redirect', subject: '', opened_at: 7, closed_at: null },
      { kind: 'takeover', subject: 'x.a.example', opened_at: 6, closed_at: null },
    ]);
    expect(raw.prepare('SELECT kind, severity FROM incidents ORDER BY id').all()).toEqual([{ kind: 'down', severity: 'critical' }, { kind: 'keyword', severity: 'high' }]);
  });
});
