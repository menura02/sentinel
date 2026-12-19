import { beforeEach, describe, expect, it } from 'vitest';
import { createHeartbeat } from '../../../../packages/core/heartbeats.js';
import { createTestD1 } from '../../../../test/d1.js';
import { onRequest } from './[[token]].js';

/** @type {ReturnType<typeof createTestD1>} */
let db;
let token;

beforeEach(async () => {
  db = createTestD1();
  ({ token } = await createHeartbeat(db, { name: 'Backup', interval_min: 60, grace_min: 5 }, Date.now() - 1000));
});

function ping(segments, init = {}) {
  return onRequest({ request: new Request(`https://panel.example/hb/${segments.join('/')}`, init), env: { DB: db }, params: { token: segments } });
}
const last = () => db.raw.prepare('SELECT last_status FROM heartbeats').get().last_status;

describe('/hb/:token', () => {
  it('records a success ping', async () => {
    const response = await ping([token]);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('OK');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(last()).toBe('ok');
  });

  it('records a failure ping', async () => {
    expect((await ping([token, 'fail'], { method: 'POST' })).status).toBe(200);
    expect(last()).toBe('fail');
  });

  it('throttles rapid success pings', async () => {
    await ping([token]);
    const second = await ping([token]);
    expect(second.status).toBe(429);
    expect(second.headers.get('Retry-After')).toBe('10');
  });

  it('answers 404 for unknown tokens and paths', async () => {
    for (const segments of [['x'.repeat(43)], [token, 'other'], [token, 'fail', 'x'], []]) {
      expect((await ping(segments)).status).toBe(404);
    }
    expect(last()).toBeNull();
  });

  it('accepts no body and only GET, POST and HEAD', async () => {
    expect((await ping([token], { method: 'POST', body: 'data' })).status).toBe(413);
    expect((await ping([token], { method: 'PUT' })).status).toBe(405);
    expect(last()).toBeNull();
  });
});
