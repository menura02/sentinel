import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { pageIncidents, QUIET_MS } from './page-incidents.js';
import { loadBaselines, reviewScriptDomain, scanStatements } from './scripts.js';

const MINUTE = 60_000;
/** @type {any} */
let db;
let siteId;

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run().lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(siteId);
});

const nothing = { headers: null, cookies: null, domains: null };
/** Runs one check: loads the open incidents, compares, saves. */
async function step(now, page, findings = []) {
  const open = (await loadBaselines(db, [siteId])).incidents.get(siteId) ?? [];
  const r = pageIncidents(db, siteId, { ...nothing, ...page }, findings, open, now);
  if (r.statements.length) await db.batch(r.statements);
  return { alerts: r.findings.length, resolved: r.resolved };
}
const rows = () => db.raw.prepare('SELECT kind, subject, severity, opened_at, closed_at FROM security_incidents ORDER BY id').all();
const lost = { type: 'header_lost', header: 'X-Frame-Options' };

describe('pageIncidents', () => {
  it('opens once and closes after the header has been back for a while', async () => {
    expect(await step(1000, { headers: [] }, [lost])).toEqual({ alerts: 1, resolved: [] });
    expect(await step(1000 + MINUTE, { headers: ['X-Frame-Options'] })).toEqual({ alerts: 0, resolved: [] });
    expect(await step(1000 + MINUTE + QUIET_MS.header_lost, { headers: ['X-Frame-Options'] })).toEqual({ alerts: 0, resolved: [{ kind: 'header_lost', subject: 'X-Frame-Options' }] });
    expect(rows()).toEqual([{ kind: 'header_lost', subject: 'X-Frame-Options', severity: 'medium', opened_at: 1000, closed_at: 1000 + MINUTE + QUIET_MS.header_lost }]);
    expect(await step(1000 + 60 * MINUTE, { headers: [] }, [lost])).toEqual({ alerts: 1, resolved: [] });
    expect(rows()).toHaveLength(2);
  });

  it('sends one alert for a header that comes and goes', async () => {
    let alerts = 0;
    for (let m = 0; m < 200; m += 5) {
      const present = m % 10 === 5;
      const r = await step(m * MINUTE + 1, { headers: present ? ['X-Frame-Options'] : [] }, present ? [] : [lost]);
      alerts += r.alerts + r.resolved.length;
    }
    expect(alerts).toBe(1);
    expect(rows()).toHaveLength(1);
  });

  it('changes nothing when the page could not be read', async () => {
    await step(1, { headers: [] }, [lost]);
    await step(2, { headers: ['X-Frame-Options'] });
    expect(await step(2 + QUIET_MS.header_lost, {})).toEqual({ alerts: 0, resolved: [] });
    expect(rows()[0].closed_at).toBeNull();
  });

  it('follows weak cookies', async () => {
    const cookie = (secure) => ({ cookies: [{ name: 'sid', secure, httponly: true, samesite: 'Lax' }] });
    expect((await step(1, cookie(false), [{ type: 'weak_cookie', cookie: 'sid' }])).alerts).toBe(1);
    await step(2, cookie(true));
    expect((await step(2 + QUIET_MS.weak_cookie, cookie(true))).resolved).toEqual([{ kind: 'weak_cookie', subject: 'sid' }]);
  });

  it('forgets a pending script domain that left the page, so it alerts again if it returns', async () => {
    await db.batch(scanStatements(db, siteId, ['a.example'], true, 0));
    await db.batch(scanStatements(db, siteId, ['evil.example'], false, 1));
    await step(1, { domains: ['evil.example'] }, [{ type: 'new_script', domain: 'evil.example' }]);
    await step(2, { domains: ['a.example'] });
    expect((await step(2 + QUIET_MS.script_domain, { domains: ['a.example'] })).resolved).toEqual([{ kind: 'script_domain', subject: 'evil.example' }]);
    expect((await loadBaselines(db, [siteId])).domains.get(siteId)).toEqual(['a.example']);
  });

  it('closes the incident without a message when the domain is approved', async () => {
    await db.batch(scanStatements(db, siteId, ['new.example'], false, 1));
    await step(1, { domains: ['new.example'] }, [{ type: 'new_script', domain: 'new.example' }]);
    await reviewScriptDomain(db, siteId, 'new.example', 'approve', 5);
    expect(rows()[0]).toMatchObject({ severity: 'critical', closed_at: 5 });
    expect((await loadBaselines(db, [siteId])).incidents.size).toBe(0);
  });

  it('passes findings of other kinds through', async () => {
    expect((await step(1, {}, [{ type: 'keyword' }])).alerts).toBe(1);
    expect(rows()).toEqual([]);
  });
});
