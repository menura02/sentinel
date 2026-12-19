import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { variants } from './lookalike.js';
import { runLookalikeJob } from '../lookalike.js';
import { renderAlert } from '../alerts/messages.js';
import { listSites } from '../sites.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 8, 1);

/** @param {Set<string>} registered */
function dns(registered) {
  return vi.fn(async (url) => {
    const u = new URL(url);
    if (u.hostname !== 'cloudflare-dns.com') throw new Error(`unexpected ${url}`);
    const name = u.searchParams.get('name');
    if (name === 'broken.example') return Response.json({ Status: 2 });
    return Response.json(registered.has(name) ? { Status: 0, Answer: [{ type: 2, data: 'ns1.host.example.' }] } : { Status: 3 });
  });
}

describe('variants', () => {
  it('covers missing, doubled and swapped letters, homoglyphs and other TLDs', () => {
    const list = variants('shopl.com');
    for (const v of ['hopl.com', 'shpl.com', 'sshopl.com', 'hsopl.com', 'sh0pl.com', 'shop1.com', 'shopl.net', 'shopl.com.tr']) expect(list).toContain(v);
    expect(list).not.toContain('shopl.com');
    expect(new Set(list).size).toBe(list.length);
    expect(variants('modern.com.tr')).toEqual(expect.arrayContaining(['rnodern.com.tr', 'modem.com.tr', 'modern.com']));
    expect(variants('a.com')).not.toContain('.com');
  });
});

describe('runLookalikeJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let id;
  beforeEach(() => {
    db = createTestD1();
    id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://www.shopx.com/', 0, 0)").run().lastInsertRowid);
  });
  const rows = () => db.raw.prepare('SELECT domain, status FROM lookalikes ORDER BY domain').all().map((r) => `${r.domain} ${r.status}`);
  const total = () => variants('shopx.com').length;

  async function sweep(now, budget = 10) {
    const alerts = [];
    for (let i = 0; i < total() / budget + 2; i++) alerts.push(...(await runLookalikeJob({ DB: db }, now + i * 60_000, budget)).alerts);
    return alerts;
  }

  it('records the first pass silently, then alerts on newly registered variants', async () => {
    vi.stubGlobal('fetch', dns(new Set(['shopx.net'])));
    expect(await sweep(t0)).toEqual([]);
    expect(rows()).toContain('shopx.net registered');
    expect(rows().filter((r) => r.endsWith('unknown'))).toEqual([]);

    // nothing is due again within the week
    expect(await runLookalikeJob({ DB: db }, t0 + DAY, 10)).toEqual({ requests: 0, alerts: [] });

    vi.stubGlobal('fetch', dns(new Set(['shopx.net', 'sh0px.com'])));
    const alerts = await sweep(t0 + 8 * DAY);
    expect(alerts).toEqual([{ dedupKey: expect.stringMatching(new RegExp(`^lookalike:${id}:`)), type: 'lookalike', siteId: id, payload: { domains: ['sh0px.com'] } }]);
    expect((await listSites(db))[0].lookalikes).toEqual(['sh0px.com']);
  });

  it('stays within the budget and recreates variants when the domain changes', async () => {
    vi.stubGlobal('fetch', dns(new Set()));
    expect((await runLookalikeJob({ DB: db }, t0, 3)).requests).toBe(3);
    db.raw.prepare("UPDATE sites SET url = 'https://other.org/'").run();
    await runLookalikeJob({ DB: db }, t0 + 60_000, 3);
    expect(db.raw.prepare('SELECT DISTINCT base FROM lookalikes').all().map((r) => r.base)).toEqual(['other.org']);
    expect(await runLookalikeJob({ DB: db }, t0, 0)).toEqual({ requests: 0, alerts: [] });
  });
});

describe('lookalike message', () => {
  it('lists the domains in both languages', () => {
    for (const lang of ['tr', 'en']) expect(renderAlert('lookalike', { site_name: 'Shop', domains: ['sh0px.com'] }, lang).text).toContain('- sh0px.com');
  });
});
