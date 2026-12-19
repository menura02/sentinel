import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { validateChannelInput } from './channels.js';
import { createSite, deleteSite, listSites, normalizeUrl, updateSite, validateSiteInput } from './sites.js';

const t0 = Date.UTC(2026, 0, 1);

describe('normalizeUrl', () => {
  it('accepts http and https URLs', () => {
    expect(normalizeUrl(' https://Example.com ')).toBe('https://example.com/');
    expect(normalizeUrl('http://example.com/path?q=1')).toBe('http://example.com/path?q=1');
  });

  it.each(['javascript:alert(1)', 'ftp://example.com', 'example.com', 'https://', 'https://user:pw@example.com', 'data:text/html,x', '', 42, null])(
    'rejects %s',
    (input) => {
      expect(normalizeUrl(input)).toBeNull();
    },
  );
});

describe('validateSiteInput', () => {
  it('accepts a complete site and defaults the interval to 5', () => {
    expect(validateSiteInput({ name: ' Shop ', url: 'https://shop.example' })).toEqual({
      ok: true, value: { name: 'Shop', url: 'https://shop.example/', interval_min: 5 },
    });
  });

  it('reports every invalid field', () => {
    expect(validateSiteInput({ name: '', url: 'javascript:x', interval_min: 2, keyword: 5, active: 'yes' })).toEqual({
      ok: false, errors: { name: 'required', url: 'invalid_url', interval_min: 'invalid_interval', keyword: 'invalid', active: 'invalid' },
    });
    expect(validateSiteInput({}).errors).toEqual({ name: 'required', url: 'required' });
    expect(validateSiteInput({ name: 'x'.repeat(201), url: 'https://a.example' }).errors).toEqual({ name: 'too_long' });
  });

  it('allows partial updates and clearing keywords', () => {
    expect(validateSiteInput({ active: false, keyword: '' }, { partial: true })).toEqual({ ok: true, value: { active: false, keyword: null } });
  });
});

describe('validateChannelInput', () => {
  it('accepts Slack, Discord and webhook channels and refuses signing key names', () => {
    for (const type of ['slack', 'discord', 'webhook']) {
      expect(validateChannelInput({ type, name: 'Ops', secret_name: `ALERT_${type.toUpperCase()}_OPS` }).ok).toBe(true);
    }
    expect(validateChannelInput({ type: 'sms', name: 'Ops', secret_name: 'ALERT_SMS' }).ok).toBe(false);
    expect(validateChannelInput({ type: 'webhook', name: 'Ops', secret_name: 'ALERT_WEBHOOK_OPS_SIGNING_KEY' }).ok).toBe(false);
  });

  it('accepts ntfy and Pushover channels and refuses their companion secret names', () => {
    expect(validateChannelInput({ type: 'ntfy', name: 'Phone', secret_name: 'ALERT_NTFY_ME' }).ok).toBe(true);
    expect(validateChannelInput({ type: 'pushover', name: 'On call', secret_name: 'ALERT_PUSHOVER_ONCALL' }).ok).toBe(true);
    expect(validateChannelInput({ type: 'ntfy', name: 'Phone', secret_name: 'ALERT_NTFY_ME_TOKEN' }).ok).toBe(false);
    expect(validateChannelInput({ type: 'pushover', name: 'On call', secret_name: 'ALERT_PUSHOVER_ONCALL_EMERGENCY' }).ok).toBe(false);
  });

  it('accepts ALERT_ secret names only', () => {
    expect(validateChannelInput({ type: 'telegram', name: 'Ops', secret_name: 'ALERT_TELEGRAM_OPS' }).ok).toBe(true);
    for (const secret_name of ['TELEGRAM_BOT_TOKEN', 'ALERT_EMAIL_FROM', 'alert_x', 'ALERT_', 'ACCESS_AUD', 'ops@example.com']) {
      expect(validateChannelInput({ type: 'email', name: 'x', secret_name }).errors).toEqual({ secret_name: 'invalid_secret_name' });
    }
    expect(validateChannelInput({ type: 'sms', name: '', secret_name: 'ALERT_X' }).errors).toEqual({ type: 'invalid', name: 'required' });
  });
});

describe('site queries', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  beforeEach(() => {
    db = createTestD1();
  });

  it('creates, lists, updates and deletes a site', async () => {
    const site = await createSite(db, { name: 'Shop', url: 'https://shop.example/', interval_min: 1, keyword: 'Hi' }, t0);
    expect(site).toMatchObject({ name: 'Shop', interval_min: 1, keyword: 'Hi', active: true, maintenance: false, status: 'UNKNOWN', last_check_at: null });

    db.raw.prepare("INSERT INTO site_state (site_id, status, next_check_at, last_response_ms, headers, updated_at) VALUES (?, 'UP', ?, 120, '[\"X-Frame-Options\"]', 0)").run(site.id, t0 + 60_000);
    expect((await listSites(db))[0]).toMatchObject({ status: 'UP', last_response_ms: 120, headers: ['X-Frame-Options'] });

    const paused = await updateSite(db, site.id, { active: false }, t0 + 1);
    expect(paused).toMatchObject({ active: false, status: 'PAUSED', updated_at: t0 + 1 });

    await updateSite(db, site.id, { interval_min: 15 }, t0 + 2);
    expect(db.raw.prepare('SELECT next_check_at FROM site_state').get().next_check_at).toBeNull();

    expect(await updateSite(db, 999, { name: 'x' }, t0)).toBeNull();
    expect(await deleteSite(db, site.id)).toBe(true);
    expect(await deleteSite(db, site.id)).toBe(false);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM site_state').get().n).toBe(0);
  });

  it('sorts sites by name', async () => {
    await createSite(db, { name: 'beta', url: 'https://b.example/' }, t0);
    await createSite(db, { name: 'Alpha', url: 'https://a.example/' }, t0);
    expect((await listSites(db)).map((s) => s.name)).toEqual(['Alpha', 'beta']);
  });
});

describe('API check fields', () => {
  const base = { name: 'API', url: 'https://api.example/health' };
  it('stores headers and assertions as JSON and normalizes the rest', () => {
    const result = validateSiteInput({
      ...base,
      http_method: 'post',
      request_headers: 'Accept: application/json',
      request_body: '{"ping":true}',
      auth_secret: 'CHECK_API',
      expected_status: '2XX',
      json_assertions: 'status == ok',
    });
    expect(result).toEqual({
      ok: true,
      value: expect.objectContaining({
        http_method: 'POST',
        request_headers: '{"Accept":"application/json"}',
        request_body: '{"ping":true}',
        auth_secret: 'CHECK_API',
        expected_status: '2xx',
        json_assertions: '[{"path":"status","op":"==","value":"ok"}]',
      }),
    });
  });

  it('reports each invalid field', () => {
    const result = validateSiteInput({
      ...base,
      http_method: 'TRACE',
      request_headers: 'Authorization: Bearer x',
      auth_secret: 'ALERT_X',
      expected_status: '700',
      json_assertions: 'nope',
    });
    expect(result).toEqual({
      ok: false,
      errors: { http_method: 'invalid', request_headers: 'forbidden_header', auth_secret: 'invalid_check_secret', expected_status: 'invalid_status', json_assertions: 'invalid_assertions' },
    });
    expect(validateSiteInput({ ...base, http_method: 'GET', request_body: 'x' })).toEqual({ ok: false, errors: { request_body: 'body_not_allowed' } });
  });
});
