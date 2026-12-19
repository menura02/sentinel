import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { CHECK_INTERVALS, SITE_STATUSES } from './db.js';

const initSql = readFileSync(new URL('../../migrations/0001_init.sql', import.meta.url), 'utf8');
const outboxSql = readFileSync(new URL('../../migrations/0002_outbox.sql', import.meta.url), 'utf8');

/** @type {DatabaseSync} */
let db;
const now = 1_700_000_000_000;

function addSite(overrides = {}) {
  const site = { name: 'Example', url: 'https://example.com', interval_min: 5, ...overrides };
  return db
    .prepare('INSERT INTO sites (name, url, interval_min, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(site.name, site.url, site.interval_min, now, now).lastInsertRowid;
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(initSql);
});

describe('0001_init.sql', () => {
  it('creates the v0.1 tables', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => r.name);
    expect(tables).toEqual(['channels', 'checks', 'events', 'incidents', 'settings', 'site_state', 'sites']);
  });

  it('seeds default settings', () => {
    const rows = Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));
    expect(rows).toMatchObject({ language: 'tr', slow_threshold_ms: '1500', reminder_first_min: '30' });
  });

  it('accepts only http and https URLs', () => {
    expect(() => addSite({ url: 'http://example.com' })).not.toThrow();
    for (const url of ['javascript:alert(1)', 'ftp://example.com', 'https://', 'example.com']) {
      expect(() => addSite({ url })).toThrow(/CHECK/);
    }
  });

  it('accepts exactly the allowed check intervals', () => {
    for (const interval_min of CHECK_INTERVALS) expect(() => addSite({ interval_min })).not.toThrow();
    for (const interval_min of [0, 2, 10, 120]) expect(() => addSite({ interval_min })).toThrow(/CHECK/);
  });

  it('accepts exactly the known site states', () => {
    const insert = db.prepare('INSERT OR REPLACE INTO site_state (site_id, status, updated_at) VALUES (?, ?, ?)');
    const id = addSite();
    for (const status of SITE_STATUSES) expect(() => insert.run(id, status, now)).not.toThrow();
    expect(() => insert.run(id, 'BROKEN', now)).toThrow(/CHECK/);
  });

  it('allows only one open incident of each kind per site', () => {
    const id = addSite();
    const open = db.prepare("INSERT INTO incidents (site_id, kind, opened_at) VALUES (?, 'down', ?)");
    open.run(id, now);
    expect(() => open.run(id, now + 1)).toThrow(/UNIQUE/);
    db.prepare('UPDATE incidents SET closed_at = ? WHERE site_id = ?').run(now + 2, id);
    expect(() => open.run(id, now + 3)).not.toThrow();
  });

  it('never stores the same alert twice', () => {
    const insert = db.prepare("INSERT INTO events (ts, type, dedup_key, status) VALUES (?, 'down', ?, 'sent')");
    insert.run(now, 'down:1:1');
    expect(() => insert.run(now, 'down:1:1')).toThrow(/UNIQUE/);
  });

  it('stores channel secret names, not secret values', () => {
    const insert = db.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('email', 'Ops', ?, ?)");
    expect(() => insert.run('ALERT_EMAIL_OPS', now)).not.toThrow();
    expect(() => insert.run('ops@example.com', now)).toThrow(/CHECK/);
  });

  it('removes checks and state when a site is deleted', () => {
    const id = addSite();
    db.prepare('INSERT INTO checks (site_id, ts, ok) VALUES (?, ?, 1)').run(id, now);
    db.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, ?)').run(id, now);
    db.prepare('DELETE FROM sites WHERE id = ?').run(id);
    expect(db.prepare('SELECT COUNT(*) AS n FROM checks').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM site_state').get().n).toBe(0);
  });
});

describe('0002_outbox.sql', () => {
  it('adds the outbox with a unique dedup key', () => {
    db.exec(outboxSql);
    const insert = db.prepare("INSERT INTO outbox (created_at, dedup_key, type, payload, next_attempt_at) VALUES (?, ?, 'down', '{}', ?)");
    insert.run(now, 'down:1', now);
    expect(() => insert.run(now, 'down:1', now)).toThrow(/UNIQUE/);
    expect(() => db.prepare("INSERT INTO outbox (created_at, dedup_key, type, payload, next_attempt_at) VALUES (?, 'x', 'bogus', '{}', ?)").run(now, now)).toThrow(/CHECK/);
  });
});

describe('0003_script_baseline.sql', () => {
  it('keeps queued alerts and accepts new alert types after rebuilding the outbox', () => {
    db.exec(outboxSql);
    db.prepare("INSERT INTO outbox (created_at, dedup_key, type, payload, next_attempt_at) VALUES (1, 'down:1', 'down', '{}', 1)").run();
    db.exec(readFileSync(new URL('../../migrations/0003_script_baseline.sql', import.meta.url), 'utf8'));
    expect(db.prepare('SELECT dedup_key FROM outbox').all()).toEqual([{ dedup_key: 'down:1' }]);
    expect(() => db.prepare("INSERT INTO outbox (created_at, dedup_key, type, payload, next_attempt_at) VALUES (1, 'new_script:1:x:1', 'new_script', '{}', 1)").run()).not.toThrow();
    expect(() => db.prepare("INSERT INTO outbox (created_at, dedup_key, type, payload, next_attempt_at) VALUES (1, 'down:1', 'down', '{}', 1)").run()).toThrow(/UNIQUE/);
    const id = addSite();
    db.prepare("INSERT INTO script_baseline (site_id, domain, status, first_seen, last_seen) VALUES (?, 'a.example', 'approved', 0, 0)").run(id);
    expect(() => db.prepare("INSERT INTO script_baseline (site_id, domain, status, first_seen, last_seen) VALUES (?, 'b.example', 'maybe', 0, 0)").run(id)).toThrow(/CHECK/);
  });
});

describe('0004_cookies_versions_redirect.sql', () => {
  it('adds the cookie, version and redirect columns', () => {
    for (const f of ['0002_outbox.sql', '0003_script_baseline.sql', '0004_cookies_versions_redirect.sql']) {
      db.exec(readFileSync(new URL(`../../migrations/${f}`, import.meta.url), 'utf8'));
    }
    const cols = db.prepare('PRAGMA table_info(site_state)').all().map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['cookies', 'version_leaks', 'https_redirect_ok', 'https_checked_at']));
    const id = addSite();
    expect(() => db.prepare('INSERT INTO site_state (site_id, https_redirect_ok, updated_at) VALUES (?, 2, 0)').run(id)).toThrow(/CHECK/);
  });
});

describe('0005_heartbeats.sql', () => {
  it('stores 64-character hashes with unique values', () => {
    db.exec(readFileSync(new URL('../../migrations/0005_heartbeats.sql', import.meta.url), 'utf8'));
    const insert = db.prepare("INSERT INTO heartbeats (name, token_hash, interval_min, created_at) VALUES ('a', ?, 60, 0)");
    insert.run('a'.repeat(64));
    expect(() => insert.run('a'.repeat(64))).toThrow(/UNIQUE/);
    expect(() => insert.run('plain-token')).toThrow(/CHECK/);
  });
});

describe('0024_webhook_channels.sql', () => {
  it('allows the new channel types and keeps site links and event history', () => {
    const dir = new URL('../../migrations/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const d = new DatabaseSync(':memory:');
    d.exec('PRAGMA foreign_keys = ON');
    for (const f of files.filter((f) => f < '0024')) d.exec(readFileSync(new URL(f, dir), 'utf8'));
    const site = d.prepare("INSERT INTO sites (name, url, interval_min, created_at, updated_at) VALUES ('a', 'https://a.example', 5, 0, 0)").run().lastInsertRowid;
    const ch = d.prepare("INSERT INTO channels (type, name, secret_name, is_default, created_at) VALUES ('telegram', 'Ops', 'ALERT_TELEGRAM_OPS', 0, 0)").run().lastInsertRowid;
    d.prepare('INSERT INTO site_channels (site_id, channel_id) VALUES (?, ?)').run(site, ch);
    d.prepare("INSERT INTO events (ts, site_id, channel_id, type, dedup_key, status) VALUES (0, ?, ?, 'down', 'down:1:1', 'sent')").run(site, ch);
    expect(() => d.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('slack', 'S', 'ALERT_SLACK_X', 0)").run()).toThrow();

    d.exec(readFileSync(new URL(files.find((f) => f.startsWith('0024')), dir), 'utf8'));

    expect(d.prepare('SELECT id, type, is_default FROM channels').all()).toEqual([{ id: Number(ch), type: 'telegram', is_default: 0 }]);
    expect(d.prepare('SELECT site_id, channel_id FROM site_channels').all()).toEqual([{ site_id: Number(site), channel_id: Number(ch) }]);
    expect(d.prepare('SELECT channel_id FROM events').get().channel_id).toBe(Number(ch));
    for (const type of ['slack', 'discord', 'webhook']) {
      d.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES (?, 'x', ?, 0)").run(type, `ALERT_${type.toUpperCase()}_X`);
    }
    expect(() => d.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('sms', 'x', 'ALERT_SMS', 0)").run()).toThrow();
    // foreign keys still point at the rebuilt table
    d.prepare('DELETE FROM channels WHERE id = ?').run(ch);
    expect(d.prepare('SELECT COUNT(*) AS n FROM site_channels').get().n).toBe(0);
    expect(d.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
