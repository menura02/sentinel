import { describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { countQueries } from './query-budget.js';

describe('countQueries', () => {
  it('counts first, all and run once each, and a batch as one', async () => {
    const { db, used } = countQueries(createTestD1());
    const upsert = db.prepare('INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
    expect(used()).toBe(0);
    await upsert.bind('a', '1').run();
    await db.batch([upsert.bind('b', '2'), upsert.bind('c', '3')]);
    expect(used()).toBe(2);
    expect(await db.prepare("SELECT value FROM settings WHERE key = 'b'").first('value')).toBe('2');
    expect((await db.prepare("SELECT value FROM settings WHERE key IN ('a', 'c') ORDER BY key").all()).results).toEqual([{ value: '1' }, { value: '3' }]);
    expect(used()).toBe(4);
  });

  it('counts a query that fails', async () => {
    const { db, used } = countQueries(createTestD1());
    await expect(db.prepare('SELECT * FROM missing').all()).rejects.toThrow();
    expect(used()).toBe(1);
  });
});
