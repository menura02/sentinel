import { afterEach, describe, expect, it, vi } from 'vitest';
import { ntfyTopic, priorityOf, sendNtfy, sendPushover } from './push.js';
import { sendToChannel } from './index.js';
import { createTestD1 } from '../../../test/d1.js';

afterEach(() => vi.unstubAllGlobals());

const APP = 'a'.repeat(30);
const USER = 'u'.repeat(30);
const down = { subject: 'Çöktü: Mağaza', text: '🔴 ÇÖKTÜ: Mağaza', alert: { type: 'down' } };

describe('priorityOf', () => {
  it('ranks outages above security alerts above the rest', () => {
    expect(priorityOf('down')).toBe(5);
    expect(priorityOf('heartbeat_late')).toBe(5);
    expect(priorityOf('dnsbl')).toBe(4);
    expect(priorityOf('recovered')).toBe(3);
    expect(priorityOf('monthly_report')).toBe(2);
    expect(priorityOf(undefined)).toBe(3);
  });
});

describe('ntfy', () => {
  it('accepts only https topic URLs', () => {
    expect(ntfyTopic('https://ntfy.sh/sentinel-alerts_1')).toEqual({ server: 'https://ntfy.sh', topic: 'sentinel-alerts_1' });
    expect(ntfyTopic('https://push.example.com/ops/')).toEqual({ server: 'https://push.example.com', topic: 'ops' });
    for (const bad of ['http://ntfy.sh/x', 'https://ntfy.sh/', 'https://ntfy.sh/a/b', 'https://u:p@ntfy.sh/x', 'https://ntfy.sh/x?y=1', 'ntfy.sh/x']) {
      expect(ntfyTopic(bad), bad).toBeNull();
    }
  });

  it('publishes JSON to the server root with priority, title and an optional token', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendNtfy({ target: 'https://ntfy.sh/ops', token: 'tk_secret', message: down })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://ntfy.sh/');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer tk_secret' });
    expect(JSON.parse(init.body)).toEqual({ topic: 'ops', title: 'Çöktü: Mağaza', message: '🔴 ÇÖKTÜ: Mağaza', priority: 5, tags: ['rotating_light'] });
  });

  it('retries on 429 and 5xx but not on 4xx, and refuses a bad URL without a request', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    expect(await sendNtfy({ target: 'https://ntfy.sh/ops', message: down })).toEqual({ ok: false, error: 'ntfy_http_503', retry: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 403 })));
    expect(await sendNtfy({ target: 'https://ntfy.sh/ops', message: down })).toEqual({ ok: false, error: 'ntfy_http_403', retry: false });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendNtfy({ target: 'http://ntfy.sh/ops', message: down })).toEqual({ ok: false, error: 'ntfy_invalid_url', retry: false });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
    expect(await sendNtfy({ target: 'https://ntfy.sh/ops', message: down })).toEqual({ ok: false, error: 'ntfy_network', retry: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Pushover', () => {
  const sent = (fetchMock) => Object.fromEntries(/** @type {URLSearchParams} */ (fetchMock.mock.calls[0][1].body));

  it('sends outages at high priority, or emergency priority when enabled', async () => {
    let fetchMock = vi.fn(async () => Response.json({ status: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendPushover({ appToken: APP, userKey: USER, message: down })).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.pushover.net/1/messages.json');
    expect(sent(fetchMock)).toEqual({ token: APP, user: USER, title: 'Çöktü: Mağaza', message: '🔴 ÇÖKTÜ: Mağaza', priority: '1' });

    fetchMock = vi.fn(async () => Response.json({ status: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    await sendPushover({ appToken: APP, userKey: USER, emergency: true, message: down });
    expect(sent(fetchMock)).toMatchObject({ priority: '2', retry: '300', expire: '3600' });

    fetchMock = vi.fn(async () => Response.json({ status: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    await sendPushover({ appToken: APP, userKey: USER, emergency: true, message: { ...down, alert: { type: 'recovered' } } });
    expect(sent(fetchMock).priority).toBe('0');
  });

  it('clips long messages and refuses malformed keys', async () => {
    const fetchMock = vi.fn(async () => Response.json({ status: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    await sendPushover({ appToken: APP, userKey: USER, message: { subject: 's', text: 'x'.repeat(2000), alert: { type: 'monthly_report' } } });
    expect(sent(fetchMock).message).toHaveLength(1024);
    expect(sent(fetchMock).priority).toBe('-1');
    expect(await sendPushover({ appToken: 'short', userKey: USER, message: down })).toEqual({ ok: false, error: 'pushover_invalid_key', retry: false });
  });
});

describe('sendToChannel', () => {
  it('reads the topic, token, user key and emergency flag from secrets', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const env = { ALERT_NTFY_ME: 'https://ntfy.sh/me', ALERT_NTFY_ME_TOKEN: 'tk', ALERT_PO: USER, ALERT_PO_EMERGENCY: '1', PUSHOVER_APP_TOKEN: APP };
    expect(await sendToChannel({ id: 1, type: 'ntfy', name: 'Me', secret_name: 'ALERT_NTFY_ME' }, down, env)).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tk');
    expect(await sendToChannel({ id: 2, type: 'pushover', name: 'On call', secret_name: 'ALERT_PO' }, down, env)).toEqual({ ok: true });
    expect(Object.fromEntries(fetchMock.mock.calls[1][1].body).priority).toBe('2');
    expect(await sendToChannel({ id: 2, type: 'pushover', name: 'On call', secret_name: 'ALERT_PO' }, down, { ALERT_PO: USER }))
      .toEqual({ ok: false, error: 'missing_secret', retry: false });
  });

  it('stores ntfy and Pushover channels after the migration', () => {
    const db = createTestD1();
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('pushover', 'On call', 'ALERT_PO', 0)").run();
    db.raw.prepare("INSERT INTO channels (type, name, secret_name, created_at) VALUES ('ntfy', 'Phone', 'ALERT_NTFY', 0)").run();
    expect(db.raw.prepare('SELECT type FROM channels ORDER BY id').all().map((r) => r.type)).toEqual(['pushover', 'ntfy']);
  });
});
