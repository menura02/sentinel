import { describe, expect, it, vi } from 'vitest';
import { sendEmail } from './email.js';
import { sendToChannel, usesExternalRequest } from './index.js';
import { sendTelegram } from './telegram.js';

const message = { subject: 'S', text: 'T' };

describe('sendTelegram', () => {
  it('posts plain text to the Bot API', async () => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendTelegram({ token: '123:abc', chatId: '-100', text: 'hello <b>' })).toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.telegram.org/bot123:abc/sendMessage');
    expect(JSON.parse(init.body)).toEqual({ chat_id: '-100', text: 'hello <b>', disable_web_page_preview: true });
    expect(JSON.parse(init.body).parse_mode).toBeUndefined();
  });

  it.each([
    [429, true],
    [502, true],
    [400, false],
    [401, false],
  ])('maps HTTP %i to a retry flag of %s', async (status, retry) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status })));
    expect(await sendTelegram({ token: 't', chatId: 'c', text: 'x' })).toEqual({ ok: false, error: `telegram_http_${status}`, retry });
  });

  it('retries network errors and never leaks the token in the error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('failed https://api.telegram.org/botSECRET'); }));
    const result = await sendTelegram({ token: 'SECRET', chatId: 'c', text: 'x' });
    expect(result).toEqual({ ok: false, error: 'telegram_network', retry: true });
  });
});

describe('sendEmail', () => {
  it('sends a structured plain-text message', async () => {
    const binding = { send: vi.fn(async () => ({ messageId: 'm1' })) };
    expect(await sendEmail(binding, { from: 'a@x.example', to: 'b@x.example', subject: 'S', text: 'T' })).toEqual({ ok: true });
    expect(binding.send).toHaveBeenCalledWith({ from: 'a@x.example', to: 'b@x.example', subject: 'S', text: 'T' });
  });

  it('marks rate limits as temporary and recipient errors as final', async () => {
    const fail = (code) => ({ send: async () => { throw Object.assign(new Error('x'), { code }); } });
    expect(await sendEmail(fail('E_RATE_LIMIT_EXCEEDED'), { from: 'a', to: 'b', subject: 's', text: 't' }))
      .toEqual({ ok: false, error: 'e_rate_limit_exceeded', retry: true });
    expect(await sendEmail(fail('E_RECIPIENT_NOT_ALLOWED'), { from: 'a', to: 'b', subject: 's', text: 't' }))
      .toEqual({ ok: false, error: 'e_recipient_not_allowed', retry: false });
    expect(await sendEmail({ send: async () => { throw new TypeError('bad'); } }, { from: 'a', to: 'b', subject: 's', text: 't' }))
      .toEqual({ ok: false, error: 'email_error', retry: true });
  });
});

describe('sendToChannel', () => {
  const telegram = { id: 1, type: 'telegram', name: 'Ops', secret_name: 'ALERT_TELEGRAM_OPS' };
  const email = { id: 2, type: 'email', name: 'Ops mail', secret_name: 'ALERT_EMAIL_OPS' };

  it('reads the chat id from the channel secret', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendToChannel(telegram, message, { TELEGRAM_BOT_TOKEN: 'tok', ALERT_TELEGRAM_OPS: ' 42 ' })).toEqual({ ok: true });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).chat_id).toBe('42');
  });

  it('reads the address from the channel secret and the sender from ALERT_EMAIL_FROM', async () => {
    const EMAIL = { send: vi.fn(async () => ({})) };
    await sendToChannel(email, message, { EMAIL, ALERT_EMAIL_FROM: 'sentinel@x.example', ALERT_EMAIL_OPS: 'ops@x.example' });
    expect(EMAIL.send).toHaveBeenCalledWith({ from: 'sentinel@x.example', to: 'ops@x.example', subject: 'S', text: 'T' });
  });

  it('fails without retry when a secret or binding is missing', async () => {
    const missing = { ok: false, error: 'missing_secret', retry: false };
    expect(await sendToChannel(telegram, message, { TELEGRAM_BOT_TOKEN: 'tok' })).toEqual(missing);
    expect(await sendToChannel(telegram, message, { ALERT_TELEGRAM_OPS: '1' })).toEqual(missing);
    expect(await sendToChannel(email, message, { ALERT_EMAIL_OPS: 'a@b.example', ALERT_EMAIL_FROM: 'c@d.example' })).toEqual(missing);
    expect(await sendToChannel({ ...telegram, type: 'pager' }, message, { ALERT_TELEGRAM_OPS: '1' })).toEqual({ ok: false, error: 'unknown_channel', retry: false });
  });

  it('counts only Telegram as an outbound fetch', () => {
    expect(usesExternalRequest(telegram)).toBe(true);
    expect(usesExternalRequest(email)).toBe(false);
  });
});
