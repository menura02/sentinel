import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { backoff, BATCH_SIZE, channelRoutes, drainOutbox, enqueueAlerts, MAX_ATTEMPTS, sendTestMessage } from './outbox.js';

const t0 = Date.UTC(2026, 0, 1);
/** @type {ReturnType<typeof createTestD1>} */
let db;
let env;
let siteId;

function addChannel(type, secretName, enabled = 1, isDefault = 1) {
  return Number(db.raw.prepare('INSERT INTO channels (type, name, secret_name, enabled, is_default, created_at) VALUES (?, ?, ?, ?, ?, 0)').run(type, secretName, secretName, enabled, isDefault).lastInsertRowid);
}
const alert = (key = 'down:1', type = 'down', payload = { cause: 'timeout' }) => ({ dedupKey: key, type, siteId, payload });
const events = () => db.raw.prepare('SELECT channel_id, type, dedup_key, status, detail FROM events ORDER BY id').all();
const outbox = () => db.raw.prepare('SELECT dedup_key, attempts, next_attempt_at FROM outbox ORDER BY id').all();

beforeEach(() => {
  db = createTestD1();
  siteId = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example', 0, 0)").run().lastInsertRowid);
  env = {
    DB: db,
    TELEGRAM_BOT_TOKEN: 'tok',
    ALERT_TELEGRAM_OPS: '42',
    ALERT_EMAIL_FROM: 'sentinel@x.example',
    ALERT_EMAIL_OPS: 'ops@x.example',
    EMAIL: { send: vi.fn(async () => ({ messageId: 'm' })) },
  };
});

describe('enqueueAlerts', () => {
  it('queues an alert only once per dedup key', async () => {
    await enqueueAlerts(db, [alert(), alert()], t0);
    await enqueueAlerts(db, [alert()], t0 + 1);
    expect(outbox()).toEqual([{ dedup_key: 'down:1', attempts: 0, next_attempt_at: t0 }]);
  });
});

describe('drainOutbox', () => {
  it('sends to every enabled channel in the configured language and logs each delivery', async () => {
    const tg = addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    const mail = addChannel('email', 'ALERT_EMAIL_OPS');
    addChannel('email', 'ALERT_EMAIL_OFF', 0);
    db.raw.prepare("UPDATE settings SET value = 'en' WHERE key = 'language'").run();
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await enqueueAlerts(db, [alert()], t0);

    expect(await drainOutbox(env, t0, 10)).toEqual({ sent: 2, failed: 0, deferred: 0, suppressed: 0 });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).text).toBe('🔴 DOWN: Shop\nhttps://shop.example\nCause: timeout');
    expect(env.EMAIL.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'ops@x.example', subject: '[Sentinel] Down: Shop' }));
    expect(events()).toEqual([
      { channel_id: tg, type: 'down', dedup_key: `down:1:${tg}`, status: 'sent', detail: null },
      { channel_id: mail, type: 'down', dedup_key: `down:1:${mail}`, status: 'sent', detail: null },
    ]);
    expect(outbox()).toEqual([]);
  });

  it('never sends the same alert twice, even if it is queued again', async () => {
    addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await enqueueAlerts(db, [alert()], t0);
    await drainOutbox(env, t0, 10);
    await enqueueAlerts(db, [alert()], t0 + 1);
    await drainOutbox(env, t0 + 1, 10);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(outbox()).toEqual([]);
  });

  it('keeps alerts that do not fit the budget for the next tick', async () => {
    addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    addChannel('email', 'ALERT_EMAIL_OPS');
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await enqueueAlerts(db, [alert('down:1'), alert('down:2'), alert('down:3')], t0);

    expect(await drainOutbox(env, t0, 1)).toEqual({ sent: 4, failed: 0, deferred: 2, suppressed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(env.EMAIL.send).toHaveBeenCalledTimes(3);
    expect(outbox().map((o) => o.dedup_key)).toEqual(['down:2', 'down:3']);

    expect(await drainOutbox(env, t0 + 60_000, 10)).toEqual({ sent: 2, failed: 0, deferred: 0, suppressed: 0 });
    expect(env.EMAIL.send).toHaveBeenCalledTimes(3);
    expect(outbox()).toEqual([]);
  });

  it('retries temporary failures with backoff, then logs them as failed', async () => {
    const tg = addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    const fetchMock = vi.fn(async () => new Response('{}', { status: 502 }));
    vi.stubGlobal('fetch', fetchMock);
    await enqueueAlerts(db, [alert()], t0);

    let now = t0;
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      expect(await drainOutbox(env, now, 10)).toEqual({ sent: 0, failed: 0, deferred: 0, suppressed: 0 });
      const [item] = outbox();
      expect(item.attempts).toBe(i + 1);
      expect(item.next_attempt_at).toBe(now + backoff(i));
      expect(await drainOutbox(env, item.next_attempt_at - 1, 10)).toEqual({ sent: 0, failed: 0, deferred: 0, suppressed: 0 });
      now = item.next_attempt_at;
    }
    expect(await drainOutbox(env, now, 10)).toEqual({ sent: 0, failed: 1, deferred: 0, suppressed: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    expect(events()).toEqual([{ channel_id: tg, type: 'down', dedup_key: `down:1:${tg}`, status: 'failed', detail: '{"error":"telegram_http_502"}' }]);
    expect(outbox()).toEqual([]);
  });

  it('does not retry a channel that already succeeded when another one fails', async () => {
    addChannel('email', 'ALERT_EMAIL_OPS');
    addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    const responses = [new Response('', { status: 500 }), new Response('{}')];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()));
    await enqueueAlerts(db, [alert()], t0);

    await drainOutbox(env, t0, 10);
    await drainOutbox(env, t0 + backoff(0), 10);
    expect(env.EMAIL.send).toHaveBeenCalledTimes(1);
    expect(events().map((e) => e.status)).toEqual(['sent', 'sent']);
    expect(outbox()).toEqual([]);
  });

  it('logs a missing secret as failed at once, without the secret name or value', async () => {
    addChannel('telegram', 'ALERT_TELEGRAM_MISSING');
    vi.stubGlobal('fetch', vi.fn());
    await enqueueAlerts(db, [alert()], t0);
    expect(await drainOutbox(env, t0, 10)).toEqual({ sent: 0, failed: 1, deferred: 0, suppressed: 0 });
    expect(events()[0].detail).toBe('{"error":"missing_secret"}');
  });

  it('records alerts as suppressed when no channel is configured', async () => {
    await enqueueAlerts(db, [alert()], t0);
    expect(await drainOutbox(env, t0, 10)).toEqual({ sent: 0, failed: 0, deferred: 0, suppressed: 1 });
    expect(events()).toEqual([{ channel_id: null, type: 'down', dedup_key: 'down:1:none', status: 'suppressed', detail: '{"reason":"no_channel"}' }]);
    expect(outbox()).toEqual([]);
  });

  it('does not send alerts for a site in maintenance mode, even if queued before', async () => {
    addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await enqueueAlerts(db, [alert()], t0);
    db.raw.prepare('UPDATE sites SET maintenance = 1 WHERE id = ?').run(siteId);

    expect(await drainOutbox(env, t0, 10)).toEqual({ sent: 0, failed: 0, deferred: 0, suppressed: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(events()).toEqual([{ channel_id: null, type: 'down', dedup_key: 'down:1:maintenance', status: 'suppressed', detail: '{"reason":"maintenance"}' }]);
    expect(outbox()).toEqual([]);
  });

  it('holds back alerts while a scheduled maintenance window is open, and sends them once it has closed', async () => {
    addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const hour = 60 * 60 * 1000;
    // Every day from t0 - 1 h to t0 + 1 h, starting a week earlier.
    db.raw
      .prepare('INSERT INTO maintenance_windows (site_id, starts_at, ends_at, repeat_ms, created_at) VALUES (?, ?, ?, ?, 0)')
      .run(siteId, t0 - 7 * 24 * hour - hour, t0 - 7 * 24 * hour + hour, 24 * hour);
    await enqueueAlerts(db, [alert('down:1'), alert('down:2')], t0);
    db.raw.prepare("UPDATE outbox SET next_attempt_at = ? WHERE dedup_key = 'down:2'").run(t0 + 2 * hour);

    expect(await drainOutbox(env, t0, 10)).toEqual({ sent: 0, failed: 0, deferred: 0, suppressed: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await drainOutbox(env, t0 + 2 * hour, 10)).toMatchObject({ sent: 1, suppressed: 0 });
  });

  it('applies a window without a site to every site, but not to alerts without a site', async () => {
    addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    db.raw.prepare('INSERT INTO maintenance_windows (site_id, starts_at, ends_at, created_at) VALUES (NULL, ?, ?, 0)').run(t0 - 1, t0 + 1);
    await enqueueAlerts(db, [alert('down:1'), { dedupKey: 'port_down:1', type: 'port_down', siteId: null, payload: { label: 'Mail', host: 'mail.example', port: 993, cause: 'timeout' } }], t0);
    expect(await drainOutbox(env, t0, 10)).toMatchObject({ sent: 1, suppressed: 1 });
  });

  it(`handles at most ${BATCH_SIZE} items per call`, async () => {
    addChannel('email', 'ALERT_EMAIL_OPS');
    await enqueueAlerts(db, Array.from({ length: BATCH_SIZE + 3 }, (_, i) => alert(`down:${i}`)), t0);
    await drainOutbox(env, t0, 0);
    expect(outbox()).toHaveLength(3);
  });

  it('does nothing when the outbox is empty', async () => {
    expect(await drainOutbox(env, t0, 10)).toEqual({ sent: 0, failed: 0, deferred: 0, suppressed: 0 });
  });
});

describe('per-site channels', () => {
  it('sends a site with its own channels only there, and other alerts to the default channels', async () => {
    const ops = addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    const client = addChannel('email', 'ALERT_EMAIL_CLIENT', 1, 0);
    env.ALERT_EMAIL_CLIENT = 'client@x.example';
    const other = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Blog', 'https://blog.example', 0, 0)").run().lastInsertRowid);
    db.raw.prepare('INSERT INTO site_channels (site_id, channel_id) VALUES (?, ?)').run(siteId, client);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));

    await enqueueAlerts(db, [
      alert('down:client'),
      { dedupKey: 'down:blog', type: 'down', siteId: other, payload: { cause: 'timeout' } },
      { dedupKey: 'hb:1', type: 'heartbeat_late', siteId: null, payload: { name: 'Backup', since_ms: 0 } },
    ], t0);
    expect(await drainOutbox(env, t0, 10)).toEqual({ sent: 3, failed: 0, deferred: 0, suppressed: 0 });
    expect(events().map((e) => e.dedup_key)).toEqual([`down:client:${client}`, `down:blog:${ops}`, `hb:1:${ops}`]);
    expect(env.EMAIL.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'client@x.example' }));
  });

  it('falls back to the default channels when all of a site\'s channels are disabled', () => {
    const routes = channelRoutes([{ id: 1, is_default: 1 }, { id: 3, is_default: 0 }], [{ site_id: 7, channel_id: 2 }, { site_id: 8, channel_id: 3 }]);
    expect(routes.get(7)).toBeUndefined();
    expect(routes.get(null).map((c) => c.id)).toEqual([1]);
    expect(routes.get(8).map((c) => c.id)).toEqual([3]);
  });
});

describe('sendTestMessage', () => {
  it('sends a test message and logs it', async () => {
    const id = addChannel('email', 'ALERT_EMAIL_OPS');
    expect(await sendTestMessage(env, id, t0)).toEqual({ ok: true });
    expect(env.EMAIL.send).toHaveBeenCalledWith(expect.objectContaining({ subject: '[Sentinel] Test bildirimi' }));
    expect(events()).toEqual([{ channel_id: id, type: 'test', dedup_key: `test:${id}:${t0}`, status: 'sent', detail: null }]);
  });

  it('reports failures and unknown channels', async () => {
    const id = addChannel('telegram', 'ALERT_TELEGRAM_OPS');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 400 })));
    expect(await sendTestMessage(env, id, t0)).toEqual({ ok: false, error: 'telegram_http_400' });
    expect(await sendTestMessage(env, 999, t0)).toEqual({ ok: false, error: 'not_found' });
  });
});
