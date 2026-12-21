import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { compareRecords, listDnsRecords, reviewDnsRecord, runDnsJob } from './dns.js';
import { check, hostOf, normalizeRecord } from './security/dns.js';
import { renderAlert } from './alerts/messages.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 0, 2);
const RR = { A: 1, NS: 2, MX: 15, AAAA: 28 };
/** @type {ReturnType<typeof createTestD1>} */
let db;

/** @param {Record<string, string[] | number>} zone  "name TYPE" → answers, or a DNS status code */
function doh(zone) {
  return vi.fn(async (url) => {
    const u = new URL(url);
    if (u.hostname !== 'cloudflare-dns.com') throw new Error(`unexpected ${url}`);
    const type = u.searchParams.get('type');
    const entry = zone[`${u.searchParams.get('name')} ${type}`];
    if (typeof entry === 'number') return Response.json({ Status: entry });
    return Response.json({ Status: 0, Answer: (entry ?? []).map((data) => ({ type: RR[type], data })) });
  });
}

const ZONE = {
  'www.shop.example A': ['192.0.2.1', '192.0.2.2'],
  'www.shop.example AAAA': [],
  'shop.example NS': ['NS1.Host.example.', 'ns2.host.example.'],
  'shop.example MX': ['10 MX.mail.example.'],
};

function addSite(url, active = 1) {
  const id = Number(db.raw.prepare('INSERT INTO sites (name, url, active, created_at, updated_at) VALUES (?, ?, ?, 0, 0)').run('Shop', url, active).lastInsertRowid);
  db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(id);
  return id;
}
const records = (id) => db.raw.prepare('SELECT type, value, status FROM dns_baseline WHERE site_id = ? ORDER BY type, value').all(id).map((r) => `${r.type} ${r.value} ${r.status}`);

beforeEach(() => {
  db = createTestD1();
});

describe('dns lookup', () => {
  it('skips IP addresses and single-label hosts', () => {
    expect(hostOf('https://WWW.Shop.example./x')).toBe('www.shop.example');
    expect(hostOf('http://192.0.2.1/')).toBeNull();
    expect(hostOf('http://[2001:db8::1]/')).toBeNull();
    expect(hostOf('http://localhost:8080/')).toBeNull();
  });

  it('normalizes names and MX preferences', () => {
    expect(normalizeRecord('NS', 'NS1.Example.COM.')).toBe('ns1.example.com');
    expect(normalizeRecord('MX', '010  Mail.Example.com.')).toBe('10 mail.example.com');
    expect(normalizeRecord('AAAA', '2001:DB8::1')).toBe('2001:db8::1');
  });

  it('asks the parent domain for NS and MX when the host has none', async () => {
    vi.stubGlobal('fetch', doh(ZONE));
    const { metrics } = await check({ url: 'https://www.shop.example/' });
    expect(metrics.records).toEqual({
      A: ['192.0.2.1', '192.0.2.2'],
      AAAA: [],
      NS: ['ns1.host.example', 'ns2.host.example'],
      MX: ['10 mx.mail.example'],
    });
    expect(metrics.requests).toBe(6);
  });

  it('reports a resolver failure without records', async () => {
    vi.stubGlobal('fetch', doh({ 'www.shop.example A': 2 }));
    const { metrics } = await check({ url: 'https://www.shop.example/' });
    expect(metrics).toMatchObject({ records: null, error: 'dns_error', requests: 1 });
  });
});

describe('compareRecords', () => {
  const base = [
    { type: 'A', value: '192.0.2.1', status: 'approved' },
    { type: 'NS', value: 'ns1.host.example', status: 'approved' },
  ];
  it('approves everything on the first scan', () => {
    const r = compareRecords({ A: ['1.1.1.1'], NS: ['ns.x'] }, []);
    expect(r.approve).toHaveLength(2);
    expect(r.pending).toEqual([]);
  });
  it('lets addresses rotate within an approved pool but holds a full change', () => {
    expect(compareRecords({ A: ['192.0.2.1', '192.0.2.9'] }, base).approve).toEqual([{ type: 'A', value: '192.0.2.9' }]);
    expect(compareRecords({ A: ['203.0.113.5'] }, base).pending).toEqual([{ type: 'A', value: '203.0.113.5' }]);
  });
  it('holds any new name server', () => {
    expect(compareRecords({ NS: ['ns1.host.example', 'ns.evil.example'] }, base).pending).toEqual([{ type: 'NS', value: 'ns.evil.example' }]);
  });
});

describe('runDnsJob', () => {
  it('builds a baseline silently, then alerts once on a hijacked name server', async () => {
    const id = addSite('https://www.shop.example/');
    vi.stubGlobal('fetch', doh(ZONE));
    expect(await runDnsJob({ DB: db }, t0, 20)).toEqual({ requests: 6, alerts: [] });
    expect(records(id)).toEqual([
      'A 192.0.2.1 approved',
      'A 192.0.2.2 approved',
      'MX 10 mx.mail.example approved',
      'NS ns1.host.example approved',
      'NS ns2.host.example approved',
    ]);
    // checked today: nothing to do
    expect(await runDnsJob({ DB: db }, t0 + DAY / 2, 20)).toEqual({ requests: 0, alerts: [] });

    vi.stubGlobal('fetch', doh({ ...ZONE, 'shop.example NS': ['ns1.evil.example.'], 'www.shop.example A': ['192.0.2.2', '192.0.2.3'] }));
    const { alerts } = await runDnsJob({ DB: db }, t0 + DAY, 20);
    expect(alerts).toEqual([
      { dedupKey: `dns_changed:${id}:${t0 + DAY}`, type: 'dns_changed', siteId: id, payload: { host: 'www.shop.example', changes: ['NS ns1.evil.example'] } },
    ]);
    expect(records(id)).toContain('NS ns1.evil.example pending');
    expect(records(id)).toContain('A 192.0.2.3 approved');

    // still pending the next day: no second alert
    expect((await runDnsJob({ DB: db }, t0 + 2 * DAY, 20)).alerts).toEqual([]);
  });

  it('reports a pending record that is gone, and alerts again if it returns', async () => {
    const id = addSite('https://www.shop.example/');
    const hijacked = { ...ZONE, 'shop.example NS': ['ns1.host.example.', 'ns2.host.example.', 'ns1.evil.example.'] };
    vi.stubGlobal('fetch', doh(ZONE));
    await runDnsJob({ DB: db }, t0, 20);
    vi.stubGlobal('fetch', doh(hijacked));
    await runDnsJob({ DB: db }, t0 + DAY, 20);
    vi.stubGlobal('fetch', doh(ZONE));
    expect((await runDnsJob({ DB: db }, t0 + 2 * DAY, 20)).alerts).toEqual([
      { dedupKey: `resolved:${id}:dns:${t0 + 2 * DAY}`, type: 'resolved', siteId: id, payload: { items: [{ kind: 'dns_record', subject: 'NS ns1.evil.example' }], more: 0 } },
    ]);
    expect(records(id).filter((r) => r.endsWith('pending'))).toEqual([]);
    vi.stubGlobal('fetch', doh(hijacked));
    expect((await runDnsJob({ DB: db }, t0 + 3 * DAY, 20)).alerts).toMatchObject([{ type: 'dns_changed' }]);
  });

  it('stops requests to a site whose name points into a private network, and says when it is over', async () => {
    const id = addSite('https://www.shop.example/');
    const flag = () => db.raw.prepare('SELECT private_dns AS p FROM sites WHERE id = ?').get(id).p;
    vi.stubGlobal('fetch', doh(ZONE));
    await runDnsJob({ DB: db }, t0, 20);
    expect(flag()).toBe(0);
    vi.stubGlobal('fetch', doh({ ...ZONE, 'www.shop.example A': ['192.0.2.1', '10.0.0.5'] }));
    const { alerts } = await runDnsJob({ DB: db }, t0 + DAY, 20);
    expect(alerts).toEqual([{ dedupKey: `private_address:${id}:${t0 + DAY}`, type: 'private_address', siteId: id, payload: { host: 'www.shop.example', addresses: ['10.0.0.5'] } }]);
    expect(flag()).toBe(1);
    expect((await runDnsJob({ DB: db }, t0 + 2 * DAY, 20)).alerts).toEqual([]);
    vi.stubGlobal('fetch', doh(ZONE));
    expect((await runDnsJob({ DB: db }, t0 + 3 * DAY, 20)).alerts).toMatchObject([{ type: 'resolved', payload: { items: [{ kind: 'private_address' }] } }]);
    expect(flag()).toBe(0);
  });

  it('retries a failed lookup after six hours and keeps the baseline', async () => {
    const id = addSite('https://www.shop.example/');
    vi.stubGlobal('fetch', doh({ 'www.shop.example A': 2 }));
    expect(await runDnsJob({ DB: db }, t0, 20)).toEqual({ requests: 1, alerts: [] });
    expect(records(id)).toEqual([]);
    expect(await runDnsJob({ DB: db }, t0 + 60_000, 20)).toEqual({ requests: 0, alerts: [] });
    vi.stubGlobal('fetch', doh(ZONE));
    expect((await runDnsJob({ DB: db }, t0 + 7 * 36e5, 20)).requests).toBe(6);
    expect(records(id)).toHaveLength(5);
  });

  it('waits for enough budget and skips paused sites', async () => {
    addSite('https://www.shop.example/', 0);
    const fetchMock = doh(ZONE);
    vi.stubGlobal('fetch', fetchMock);
    expect(await runDnsJob({ DB: db }, t0, 20)).toEqual({ requests: 0, alerts: [] });
    addSite('https://www.shop.example/');
    expect(await runDnsJob({ DB: db }, t0, 5)).toEqual({ requests: 0, alerts: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('approves and removes records', async () => {
    const id = addSite('https://www.shop.example/');
    db.raw.prepare("INSERT INTO dns_baseline VALUES (?, 'NS', 'ns.new.example', 'pending', 1, 1, NULL)").run(id);
    expect(await reviewDnsRecord(db, id, 'NS', 'ns.new.example', 'approve', t0)).toBe(true);
    expect(await listDnsRecords(db, id)).toEqual([{ type: 'NS', value: 'ns.new.example', status: 'approved', first_seen: 1, last_seen: 1, approved_at: t0 }]);
    expect(await reviewDnsRecord(db, id, 'NS', 'ns.new.example', 'remove', t0)).toBe(true);
    expect(await reviewDnsRecord(db, id, 'NS', 'ns.new.example', 'remove', t0)).toBe(false);
  });
});

describe('dns_changed message', () => {
  it('lists the new records in both languages', () => {
    for (const lang of ['tr', 'en']) {
      const text = renderAlert('dns_changed', { site_name: 'Shop', host: 'www.shop.example', changes: ['NS ns1.evil.example'] }, lang);
      expect(JSON.stringify(text)).toContain('NS ns1.evil.example');
    }
  });
});
