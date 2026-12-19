import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { claimDueReminders } from './reminders.js';

const MINUTE = 60_000;
const t0 = Date.UTC(2026, 0, 1);
/** @type {ReturnType<typeof createTestD1>} */
let db;

function addSite(active = 1) {
  return Number(db.raw.prepare("INSERT INTO sites (name, url, active, created_at, updated_at) VALUES ('a', 'https://a.example', ?, 0, 0)").run(active).lastInsertRowid);
}
function openIncident(siteId, openedAt, kind = 'down') {
  return Number(db.raw.prepare('INSERT INTO incidents (site_id, kind, opened_at) VALUES (?, ?, ?)').run(siteId, kind, openedAt).lastInsertRowid);
}
const at = (min) => t0 + min * MINUTE;

beforeEach(() => {
  db = createTestD1();
});

describe('claimDueReminders', () => {
  it('reminds 30 minutes after opening, then every 2 hours', async () => {
    const siteId = addSite();
    const incidentId = openIncident(siteId, t0);

    const sent = [];
    for (let m = 0; m <= 300; m++) {
      for (const r of await claimDueReminders(db, at(m))) sent.push([m, r.reminderCount]);
    }
    expect(sent).toEqual([[30, 1], [150, 2], [270, 3]]);
    expect(db.raw.prepare('SELECT last_reminder_at, reminder_count FROM incidents WHERE id = ?').get(incidentId)).toEqual({
      last_reminder_at: at(270), reminder_count: 3,
    });
  });

  it('returns the incident details', async () => {
    const siteId = addSite();
    const incidentId = openIncident(siteId, t0);
    expect(await claimDueReminders(db, at(30))).toEqual([{ incidentId, siteId, openedAt: t0, reminderCount: 1 }]);
  });

  it('claims each reminder only once', async () => {
    openIncident(addSite(), t0);
    expect(await claimDueReminders(db, at(31))).toHaveLength(1);
    expect(await claimDueReminders(db, at(31))).toHaveLength(0);
  });

  it('skips closed incidents, other kinds and paused sites', async () => {
    const closed = openIncident(addSite(), t0);
    db.raw.prepare('UPDATE incidents SET closed_at = ? WHERE id = ?').run(at(10), closed);
    openIncident(addSite(), t0, 'keyword');
    openIncident(addSite(0), t0);
    expect(await claimDueReminders(db, at(60))).toEqual([]);
  });

  it('uses the intervals from settings, falling back to defaults on bad values', async () => {
    openIncident(addSite(), t0);
    db.raw.prepare("UPDATE settings SET value = '10' WHERE key = 'reminder_first_min'").run();
    db.raw.prepare("UPDATE settings SET value = 'nope' WHERE key = 'reminder_repeat_min'").run();
    expect(await claimDueReminders(db, at(9))).toHaveLength(0);
    expect(await claimDueReminders(db, at(10))).toHaveLength(1);
    expect(await claimDueReminders(db, at(129))).toHaveLength(0);
    expect(await claimDueReminders(db, at(130))).toHaveLength(1);
  });
});
