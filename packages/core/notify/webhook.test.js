import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { sendToChannel, usesExternalRequest } from './index.js';
import { sendWebhook, webhookUrl } from './webhook.js';

const SLACK = 'https://hooks.slack.com/services/T000/B000/XXXX';
const DISCORD = 'https://discord.com/api/webhooks/123/abc';
const HOOK = 'https://hooks.example.com/sentinel/9f1c';
const now = Date.UTC(2026, 0, 1, 12, 0, 0);
const alert = { type: 'down', site: { name: 'Shop', url: 'https://shop.example' }, incident_id: 7, data: { cause: 'http_503' } };
const message = { subject: '[Sentinel] Down: Shop', text: 'Shop is down', alert };

describe('webhook URLs', () => {
  it('accepts only each service\'s own webhook host over https', () => {
    expect(webhookUrl('slack', SLACK)).not.toBeNull();
    expect(webhookUrl('slack', 'https://evil.example/services/x')).toBeNull();
    expect(webhookUrl('slack', 'http://hooks.slack.com/services/x')).toBeNull();
    expect(webhookUrl('discord', DISCORD)).not.toBeNull();
    expect(webhookUrl('discord', 'https://discordapp.com/api/webhooks/1/a')).not.toBeNull();
    expect(webhookUrl('discord', 'https://discord.com/channels/1')).toBeNull();
    expect(webhookUrl('webhook', HOOK)).not.toBeNull();
    expect(webhookUrl('webhook', 'http://hooks.example.com/x')).toBeNull();
    expect(webhookUrl('webhook', 'https://user:pw@hooks.example.com/x')).toBeNull();
    expect(webhookUrl('webhook', 'not a url')).toBeNull();
  });
});

describe('sendWebhook', () => {
  it('posts Slack text without link previews', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendWebhook({ type: 'slack', target: SLACK, message, now })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(SLACK);
    expect(JSON.parse(init.body)).toEqual({ text: 'Shop is down', unfurl_links: false, unfurl_media: false });
  });

  it('posts Discord content with mentions disabled and clipped to 2,000 characters', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
    const long = { ...message, text: `@everyone ${'x'.repeat(3000)}` };
    expect(await sendWebhook({ type: 'discord', target: DISCORD, message: long, now })).toEqual({ ok: true });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content).toHaveLength(2000);
  });

  it('posts structured JSON to a generic webhook and signs it when a key is set', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendWebhook({ type: 'webhook', target: HOOK, message, signingKey: 'k3y', now })).toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({
      source: 'sentinel',
      type: 'down',
      subject: '[Sentinel] Down: Shop',
      text: 'Shop is down',
      site: { name: 'Shop', url: 'https://shop.example' },
      incident_id: 7,
      data: { cause: 'http_503' },
      sent_at: '2026-01-01T12:00:00.000Z',
    });
    const ts = String(now / 1000);
    expect(init.headers['X-Sentinel-Timestamp']).toBe(ts);
    expect(init.headers['X-Sentinel-Signature']).toBe(`sha256=${createHmac('sha256', 'k3y').update(`${ts}.${init.body}`).digest('hex')}`);
  });

  it('does not sign without a key', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    await sendWebhook({ type: 'webhook', target: HOOK, message, now });
    expect(fetchMock.mock.calls[0][1].headers['X-Sentinel-Signature']).toBeUndefined();
  });

  it.each([
    [429, true],
    [503, true],
    [404, false],
    [302, false],
  ])('maps HTTP %i to a retry flag of %s', async (status, retry) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status })));
    expect(await sendWebhook({ type: 'webhook', target: HOOK, message, now })).toEqual({ ok: false, error: `webhook_http_${status}`, retry });
  });

  it('retries network errors without leaking the URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError(`failed ${SLACK}`); }));
    expect(await sendWebhook({ type: 'slack', target: SLACK, message, now })).toEqual({ ok: false, error: 'slack_network', retry: true });
  });

  it('refuses a URL on the wrong host without a request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendWebhook({ type: 'slack', target: HOOK, message, now })).toEqual({ ok: false, error: 'slack_invalid_url', retry: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('sendToChannel with webhook channels', () => {
  it('reads the URL and the optional signing key from secrets', async () => {
    const fetchMock = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetchMock);
    const channel = { id: 1, type: /** @type {const} */ ('webhook'), name: 'Hook', secret_name: 'ALERT_WEBHOOK_OPS' };
    const env = { ALERT_WEBHOOK_OPS: HOOK, ALERT_WEBHOOK_OPS_SIGNING_KEY: 'k' };
    expect(await sendToChannel(channel, message, env)).toEqual({ ok: true });
    expect(fetchMock.mock.calls[0][1].headers['X-Sentinel-Signature']).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(await sendToChannel(channel, message, {})).toEqual({ ok: false, error: 'missing_secret', retry: false });
  });

  it('counts Slack, Discord and webhooks against the subrequest budget', () => {
    for (const type of ['slack', 'discord', 'webhook', 'telegram']) expect(usesExternalRequest({ type })).toBe(true);
    expect(usesExternalRequest({ type: 'email' })).toBe(false);
  });
});
