/** The two daily checks that can be switched off per site. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { runExposedFilesJob, runSeoSpamJob } from './daily.js';
import { loadScoreInput } from './score.js';
import { computeScore } from './security/score.js';
import { createSite, updateSite, validateSiteInput } from './sites.js';

const t0 = Date.UTC(2026, 5, 10);
let db;
const add = async (input = {}) => {
  const site = await createSite(db, /** @type {any} */ ({ name: 'A', url: 'https://a.example/', ...input }), t0);
  // The first check writes this row.
  db.raw.prepare("INSERT INTO site_state (site_id, headers, last_check_at, last_status_code, updated_at) VALUES (?, '[]', 1, 200, 0)").run(site.id);
  return site;
};
const state = (id) => ({ ...db.raw.prepare('SELECT exposed_checked_at AS exposed, spam_checked_at AS spam FROM site_state WHERE site_id = ?').get(id) });

beforeEach(() => {
  db = createTestD1();
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
});

describe('optional daily checks', () => {
  it('are on unless switched off', async () => {
    expect(await createSite(db, { name: 'A', url: 'https://a.example/' }, t0)).toMatchObject({ check_exposed: true, check_spam: true });
    expect(await createSite(db, { name: 'B', url: 'https://b.example/', check_exposed: false, check_spam: false }, t0)).toMatchObject({ check_exposed: false, check_spam: false });
    expect(validateSiteInput({ name: 'A', url: 'https://a.example/', check_spam: 0 })).toMatchObject({ ok: false, errors: { check_spam: 'invalid' } });
  });

  it.each([['check_exposed', runExposedFilesJob, 'exposed'], ['check_spam', runSeoSpamJob, 'spam']])('%s off sends no request to the site', async (key, job, column) => {
    const site = await add({ [key]: false });
    expect(await job({ DB: db }, t0, 40)).toMatchObject({ requests: 0, alerts: [] });
    expect(fetch).not.toHaveBeenCalled();
    await updateSite(db, site.id, { [key]: true }, t0);
    expect((await job({ DB: db }, t0, 40)).requests).toBeGreaterThan(0);
    expect(state(site.id)[column]).toBe(t0);
  });

  it('switching a check off closes only its own problems, without an alert', async () => {
    const site = await add();
    for (const [kind, subject] of [['exposed_file', '/.env'], ['seo_spam', 'words'], ['takeover', 'x']]) {
      db.raw.prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen) VALUES (?, ?, ?, 'critical', 0, 0)").run(site.id, kind, subject);
      db.raw.prepare("INSERT INTO security_incidents (site_id, kind, subject, severity, opened_at) VALUES (?, ?, ?, 'critical', 0)").run(site.id, kind, subject);
    }
    db.raw.prepare('UPDATE site_state SET exposed_checked_at = 5, spam_checked_at = 6').run();
    await updateSite(db, site.id, { check_exposed: false }, t0);
    const open = (sql) => db.raw.prepare(sql).all().map((r) => r.kind);
    expect(open('SELECT kind FROM findings WHERE resolved_at IS NULL ORDER BY 1')).toEqual(['seo_spam', 'takeover']);
    expect(open('SELECT kind FROM security_incidents WHERE closed_at IS NULL ORDER BY 1')).toEqual(['seo_spam', 'takeover']);
    expect(state(site.id)).toEqual({ exposed: null, spam: 6 });
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM outbox').get().n).toBe(0);
  });

  it('a check that is off neither lowers the grade nor counts as unknown', async () => {
    const site = await add({ check_exposed: false });
    const input = await loadScoreInput(db, site.id, t0);
    const off = JSON.stringify(computeScore(/** @type {any} */ (input)));
    expect(input?.switched_off).toEqual(['exposed']);
    expect(off.match(/switched_off/g)).toHaveLength(1);
  });
});
