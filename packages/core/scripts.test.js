import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { listScriptDomains, loadBaselines, reviewScriptDomain, scanStatements } from './scripts.js';

const t0 = Date.UTC(2026, 0, 1);
/** @type {ReturnType<typeof createTestD1>} */
let db;
let siteId;

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run().lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(siteId);
});

describe('script baseline', () => {
  it('approves the first scan, adds later domains as pending and lets them be reviewed', async () => {
    await db.batch(scanStatements(db, siteId, ['a.example', 'cdn.example'], true, t0));
    expect(db.raw.prepare('SELECT scripts_scanned_at FROM site_state').get().scripts_scanned_at).toBe(t0);
    await db.batch(scanStatements(db, siteId, ['a.example', 'evil.example'], false, t0 + 1));

    expect(await listScriptDomains(db, siteId)).toEqual([
      { domain: 'evil.example', status: 'pending', first_seen: t0 + 1, last_seen: t0 + 1, approved_at: null },
      { domain: 'a.example', status: 'approved', first_seen: t0, last_seen: t0 + 1, approved_at: t0 },
      { domain: 'cdn.example', status: 'approved', first_seen: t0, last_seen: t0, approved_at: t0 },
    ]);
    expect((await loadBaselines(db, [siteId])).domains.get(siteId).sort()).toEqual(['a.example', 'cdn.example', 'evil.example']);

    expect(await reviewScriptDomain(db, siteId, 'evil.example', 'approve', t0 + 2)).toBe(true);
    expect(await reviewScriptDomain(db, siteId, 'cdn.example', 'remove', t0 + 2)).toBe(true);
    expect(await reviewScriptDomain(db, siteId, 'nope.example', 'approve', t0 + 2)).toBe(false);
    expect((await listScriptDomains(db, siteId)).map((d) => [d.domain, d.status])).toEqual([['a.example', 'approved'], ['evil.example', 'approved']]);
  });

  it('returns an empty map for no sites', async () => {
    expect(await loadBaselines(db, [])).toEqual({ domains: new Map(), incidents: new Map() });
  });
});
