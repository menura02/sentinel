import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import {
  createHeartbeat, deadline, evaluateHeartbeats, generateToken, hashToken, heartbeatState, isTokenFormat,
  listHeartbeats, MIN_PING_GAP_MS, recordPing, timingSafeEqual, validateHeartbeatInput,
} from './heartbeats.js';

const MIN = 60_000;
const t0 = Date.UTC(2026, 0, 1);
/** @type {ReturnType<typeof createTestD1>} */
let db;

beforeEach(() => {
  db = createTestD1();
});

describe('tokens', () => {
  it('are 32 random bytes in base64url', () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isTokenFormat(a)).toBe(true);
    expect(generateToken()).not.toBe(a);
    expect(isTokenFormat('short')).toBe(false);
    expect(isTokenFormat(`${a}/`)).toBe(false);
  });

  it('are hashed with SHA-256', async () => {
    expect(await hashToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('compare in constant time', () => {
    expect(timingSafeEqual('abcd', 'abcd')).toBe(true);
    expect(timingSafeEqual('abcd', 'abce')).toBe(false);
    expect(timingSafeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('validateHeartbeatInput', () => {
  it('validates name, interval and grace', () => {
    expect(validateHeartbeatInput({ name: ' Backup ', interval_min: 1440 })).toEqual({ ok: true, value: { name: 'Backup', interval_min: 1440, grace_min: 5 } });
    expect(validateHeartbeatInput({ name: '', interval_min: 0, grace_min: -1 }).errors).toEqual({ name: 'required', interval_min: 'invalid', grace_min: 'invalid' });
    expect(validateHeartbeatInput({ name: 'x', interval_min: 1.5 }).errors).toEqual({ interval_min: 'invalid' });
  });
});

describe('heartbeat lifecycle', () => {
  it('stores only the hash and accepts pings for the token', async () => {
    const { heartbeat, token } = await createHeartbeat(db, { name: 'Backup', interval_min: 60, grace_min: 5 }, t0);
    expect(heartbeat).toMatchObject({ name: 'Backup', state: 'NEW', last_ping_at: null });
    expect(JSON.stringify(heartbeat)).not.toContain(token);
    const row = db.raw.prepare('SELECT token_hash FROM heartbeats').get();
    expect(row.token_hash).toBe(await hashToken(token));
    expect(JSON.stringify(db.raw.prepare('SELECT * FROM heartbeats').all())).not.toContain(token);

    expect(await recordPing(db, token, 'ok', t0 + MIN)).toBe('ok');
    expect(await recordPing(db, token, 'ok', t0 + MIN + MIN_PING_GAP_MS - 1)).toBe('too_soon');
    expect(await recordPing(db, token, 'fail', t0 + MIN + 1)).toBe('ok');
    expect(await recordPing(db, generateToken(), 'ok', t0)).toBe('not_found');
    expect(await recordPing(db, 'bad', 'ok', t0)).toBe('not_found');
    expect((await listHeartbeats(db, t0 + 2 * MIN))[0]).toMatchObject({ state: 'FAILED', last_status: 'fail' });
  });

  it('computes states and deadlines', () => {
    const hb = { active: 1, created_at: t0, interval_min: 60, grace_min: 5, last_ping_at: null, last_status: null };
    expect(deadline(hb)).toBe(t0 + 65 * MIN);
    expect(heartbeatState(hb, t0 + 65 * MIN)).toBe('NEW');
    expect(heartbeatState(hb, t0 + 65 * MIN + 1)).toBe('LATE');
    expect(heartbeatState({ ...hb, last_ping_at: t0 + 60 * MIN, last_status: 'ok' }, t0 + 66 * MIN)).toBe('UP');
    expect(heartbeatState({ ...hb, active: 0 }, t0)).toBe('PAUSED');
  });
});

describe('evaluateHeartbeats', () => {
  it('alerts once when late, once when back, and once per failure report', async () => {
    const { token } = await createHeartbeat(db, { name: 'Backup', interval_min: 60, grace_min: 5 }, t0);
    const types = async (now) => (await evaluateHeartbeats(db, now)).map((a) => a.type);

    expect(await types(t0 + 65 * MIN)).toEqual([]);
    expect(await types(t0 + 66 * MIN)).toEqual(['heartbeat_late']);
    expect(await types(t0 + 90 * MIN)).toEqual([]);

    await recordPing(db, token, 'ok', t0 + 100 * MIN);
    expect(await types(t0 + 101 * MIN)).toEqual(['heartbeat_back']);
    expect(await types(t0 + 102 * MIN)).toEqual([]);

    await recordPing(db, token, 'fail', t0 + 110 * MIN);
    expect(await types(t0 + 111 * MIN)).toEqual(['heartbeat_failed']);
    expect(await types(t0 + 112 * MIN)).toEqual([]);
  });

  it('sends a failure alert instead of "back" when a late job reports failure', async () => {
    const { token } = await createHeartbeat(db, { name: 'Backup', interval_min: 1, grace_min: 0 }, t0);
    await evaluateHeartbeats(db, t0 + 2 * MIN);
    await recordPing(db, token, 'fail', t0 + 3 * MIN);
    expect((await evaluateHeartbeats(db, t0 + 3 * MIN + 1)).map((a) => a.type)).toEqual(['heartbeat_failed']);
  });

  it('includes the name and time since the last ping', async () => {
    const { token } = await createHeartbeat(db, { name: 'Backup', interval_min: 60, grace_min: 0 }, t0);
    await recordPing(db, token, 'ok', t0);
    const [alert] = await evaluateHeartbeats(db, t0 + 61 * MIN);
    expect(alert).toEqual({
      dedupKey: `heartbeat_late:1:${t0}`, type: 'heartbeat_late', siteId: null,
      payload: { heartbeat_name: 'Backup', interval_min: 60, since_ms: 61 * MIN },
    });
  });
});
