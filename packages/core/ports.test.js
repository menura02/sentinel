import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { check } from './checks/port.js';
import { MAX_PORTS_PER_TICK, runPortJob } from './port-job.js';
import { createPortMonitor, listPortMonitors, normalizeHost, setPortMonitorActive, validatePortInput } from './ports.js';

const MINUTE = 60_000;
const t0 = Date.UTC(2026, 0, 1, 12, 0, 0);
let db;
beforeEach(() => {
  db = createTestD1();
});

/** A fake socket whose `opened` settles as given. */
function fakeConnect(behaviour) {
  const calls = [];
  const fn = vi.fn((address, options) => {
    calls.push({ address, options });
    const b = typeof behaviour === 'function' ? behaviour(address) : behaviour;
    const opened = b === 'ok' ? Promise.resolve({}) : b === 'hang' ? new Promise(() => {}) : Promise.reject(new Error(b));
    opened.catch(() => {});
    return { opened, close: vi.fn(async () => {}) };
  });
  return Object.assign(fn, { calls });
}

describe('port check', () => {
  it('succeeds when the connection opens and passes TLS through', async () => {
    const connect = fakeConnect('ok');
    const result = await check({ host: 'mail.example.com', port: 993, tls: true }, {}, { connect });
    expect(result).toMatchObject({ ok: true, metrics: { error: null } });
    expect(connect.calls[0]).toEqual({ address: { hostname: 'mail.example.com', port: 993 }, options: { secureTransport: 'on', allowHalfOpen: false } });
  });

  it('reports a timeout, a refused connection and a blocked address', async () => {
    expect((await check({ host: 'a.example', port: 22 }, {}, { connect: fakeConnect('hang'), timeoutMs: 5 })).metrics.error).toBe('timeout');
    expect((await check({ host: 'a.example', port: 22 }, {}, { connect: fakeConnect('connection refused') })).metrics.error).toBe('connect_failed');
    expect((await check({ host: 'a.example', port: 22 }, {}, { connect: fakeConnect('proxy request failed, cannot connect to the specified address') })).metrics.error).toBe('blocked');
  });

  it('reports a connect() that throws', async () => {
    const connect = () => { throw new Error('Connections to port 25 are prohibited'); };
    expect((await check({ host: 'a.example', port: 25 }, {}, { connect })).metrics.error).toBe('blocked');
  });
});

describe('port monitor input', () => {
  it('accepts public hosts and refuses private, loopback and malformed ones', () => {
    expect(normalizeHost(' Mail.Example.COM. ')).toBe('mail.example.com');
    expect(normalizeHost('203.0.113.5')).toBe('203.0.113.5');
    expect(normalizeHost('[2001:db8::1]')).toBe('2001:db8::1');
    for (const bad of ['localhost', 'db.local', '10.0.0.1', '127.0.0.1', '192.168.1.1', '172.16.0.1', '169.254.1.1', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '999.1.1.1', 'exa mple.com', 'http://x.com', 'nodot', '-a.example']) {
      expect(normalizeHost(bad), bad).toBeNull();
    }
  });

  it('validates port, interval and TLS', () => {
    expect(validatePortInput({ name: 'Mail', host: 'mail.example.com', port: 587 })).toEqual({
      ok: true,
      value: { name: 'Mail', host: 'mail.example.com', port: 587, tls: false, interval_min: 5 },
    });
    expect(validatePortInput({ name: '', host: 'x', port: 25, interval_min: 2, tls: 'yes' })).toEqual({
      ok: false,
      errors: { name: 'required', host: 'invalid_host', port: 'port_25', interval_min: 'invalid_interval', tls: 'invalid' },
    });
    expect(validatePortInput({ name: 'a', host: 'a.example', port: 70000 }).errors?.port).toBe('invalid_port');
  });

  it('refuses port 25 in the database too', () => {
    expect(() => db.raw.prepare("INSERT INTO port_monitors (name, host, port, created_at) VALUES ('a', 'a.example', 25, 0)").run()).toThrow();
  });
});

describe('port job', () => {
  const add = (overrides = {}) => createPortMonitor(db, { name: 'Mail', host: 'mail.example.com', port: 587, tls: false, interval_min: 1, ...overrides }, t0);

  it('confirms an outage after two failures, alerts once, then alerts on recovery', async () => {
    const mon = await add();
    const results = ['refused', 'refused', 'refused', 'ok', 'ok'];
    const all = [];
    for (let m = 0; m < results.length; m++) {
      const out = await runPortJob({ DB: db }, t0 + m * MINUTE, 40, { connect: fakeConnect(results[m] === 'ok' ? 'ok' : 'connection refused') });
      expect(out.requests).toBe(1);
      all.push(...out.alerts);
      if (m === 2) expect((await listPortMonitors(db))[0].state).toBe('DOWN');
    }
    expect(all.map((a) => a.type)).toEqual(['port_down', 'port_up']);
    expect(all[0]).toMatchObject({ siteId: null, payload: { label: 'Mail', host: 'mail.example.com', port: 587, cause: 'connect_failed' } });
    expect(all[1].payload).toMatchObject({ opened_at: t0 + MINUTE, closed_at: t0 + 4 * MINUTE });
    expect((await listPortMonitors(db))[0]).toMatchObject({ id: mon.id, state: 'UP', last_error: null });
  });

  it('checks only due, active monitors within the budget', async () => {
    for (let i = 0; i < MAX_PORTS_PER_TICK + 2; i++) await add({ name: `m${i}` });
    const paused = await add({ name: 'paused' });
    await setPortMonitorActive(db, paused.id, false, t0);
    const connect = fakeConnect('ok');
    expect((await runPortJob({ DB: db }, t0, 3, { connect })).requests).toBe(3);
    expect((await runPortJob({ DB: db }, t0, 40, { connect })).requests).toBe(MAX_PORTS_PER_TICK - 1 + 0);
    expect((await runPortJob({ DB: db }, t0, 0, { connect })).requests).toBe(0);
    expect(connect.calls.map((c) => c.address.port).length).toBe(3 + MAX_PORTS_PER_TICK - 1);
  });

  it('waits for the interval before checking again', async () => {
    await add({ interval_min: 5 });
    const connect = fakeConnect('ok');
    await runPortJob({ DB: db }, t0, 40, { connect });
    await runPortJob({ DB: db }, t0 + 4 * MINUTE, 40, { connect });
    await runPortJob({ DB: db }, t0 + 5 * MINUTE, 40, { connect });
    expect(connect).toHaveBeenCalledTimes(2);
  });
});
