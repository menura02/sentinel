import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { applyIncidentChanges } from './incidents.js';

const t0 = Date.UTC(2026, 0, 1);
/** @type {ReturnType<typeof createTestD1>} */
let db;
let siteId;

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('a', 'https://a.example', 0, 0)").run().lastInsertRowid);
});

describe('applyIncidentChanges', () => {
  it('opens and closes an incident', async () => {
    const [opened] = await applyIncidentChanges(db, [{ siteId, kind: 'down', action: 'open', cause: 'timeout' }], t0);
    expect(opened).toEqual({ siteId, kind: 'down', action: 'open', incidentId: expect.any(Number), openedAt: t0 });

    const [closed] = await applyIncidentChanges(db, [{ siteId, kind: 'down', action: 'close' }], t0 + 600_000);
    expect(closed).toEqual({ siteId, kind: 'down', action: 'close', incidentId: opened.incidentId, openedAt: t0 });
    expect(db.raw.prepare('SELECT cause, opened_at, closed_at FROM incidents').get()).toEqual({
      cause: 'timeout', opened_at: t0, closed_at: t0 + 600_000,
    });
  });

  it('ignores an open when one is already open, and a close when none is', async () => {
    await applyIncidentChanges(db, [{ siteId, kind: 'down', action: 'open' }], t0);
    const [again] = await applyIncidentChanges(db, [{ siteId, kind: 'down', action: 'open' }], t0 + 1);
    expect(again.incidentId).toBeNull();
    const [none] = await applyIncidentChanges(db, [{ siteId, kind: 'keyword', action: 'close' }], t0 + 2);
    expect(none.incidentId).toBeNull();
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM incidents').get().n).toBe(1);
  });

  it('does nothing for no changes', async () => {
    expect(await applyIncidentChanges(db, [], t0)).toEqual([]);
  });
});
