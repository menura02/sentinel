import { describe, expect, it } from 'vitest';
import { duration, normalizeLanguage, renderAlert } from './messages.js';

const site = { site_name: 'Örnek Mağaza', site_url: 'https://ornek.example' };
const MIN = 60_000;

describe('renderAlert', () => {
  it('renders a down alert in Turkish by default', () => {
    expect(renderAlert('down', { ...site, cause: 'http_503' }, undefined)).toEqual({
      subject: '[Sentinel] Çöktü: Örnek Mağaza',
      text: '🔴 ÇÖKTÜ: Örnek Mağaza\nhttps://ornek.example\nNeden: HTTP 503',
    });
  });

  it('renders English when the setting is en', () => {
    const { subject, text } = renderAlert('down', { ...site, cause: 'timeout' }, 'en');
    expect(subject).toBe('[Sentinel] Down: Örnek Mağaza');
    expect(text).toContain('Cause: timeout');
  });

  it('includes the downtime in recovery and reminder alerts', () => {
    expect(renderAlert('recovered', { ...site, opened_at: 0, closed_at: 95 * MIN }, 'en').text).toContain('Downtime: 1 h 35 min');
    expect(renderAlert('still_down', { ...site, opened_at: 0, closed_at: 30 * MIN, reminder_count: 1 }, 'tr').text).toContain('30 dk süredir');
  });

  it('describes keyword and header findings', () => {
    expect(renderAlert('keyword', { ...site, reason: 'missing' }, 'en').text).toContain('expected word is missing');
    expect(renderAlert('keyword', { ...site, reason: 'error_word' }, 'tr').text).toContain('hata kelimesi');
    expect(renderAlert('header_lost', { ...site, header: 'Strict-Transport-Security' }, 'en').text).toContain('Header: Strict-Transport-Security');
  });

  it('renders the test message without a site', () => {
    expect(renderAlert('test', {}, 'en')).toEqual({ subject: '[Sentinel] Test notification', text: '✅ Sentinel test notification\nThis channel works.' });
    expect(renderAlert('test', {}, 'tr').subject).toBe('[Sentinel] Test bildirimi');
  });

  it('translates error codes', () => {
    expect(renderAlert('down', { ...site, cause: 'network' }, 'tr').text).toContain('bağlantı hatası');
    expect(renderAlert('down', { ...site, cause: null }, 'en').text).toContain('Cause: ?');
  });
});

describe('duration', () => {
  it('formats minutes, hours and days', () => {
    expect(duration('en', 0)).toBe('0 min');
    expect(duration('en', 59 * MIN)).toBe('59 min');
    expect(duration('en', 120 * MIN)).toBe('2 h');
    expect(duration('tr', (1440 + 61) * MIN)).toBe('1 g 1 sa 1 dk');
    expect(duration('en', -5)).toBe('0 min');
  });
});

describe('normalizeLanguage', () => {
  it('accepts en and falls back to tr', () => {
    expect(normalizeLanguage('en')).toBe('en');
    expect(normalizeLanguage('de')).toBe('tr');
    expect(normalizeLanguage(null)).toBe('tr');
  });
});

describe('ssl_expiring message', () => {
  const site = { site_name: 'Shop', site_url: 'https://shop.example/' };
  it('reads well in both languages and for expired certificates', () => {
    expect(renderAlert('ssl_expiring', { ...site, days_left: 5 }, 'tr').text).toContain('Sertifika 5 gün içinde bitiyor.');
    expect(renderAlert('ssl_expiring', { ...site, days_left: 0 }, 'en').text).toContain('The certificate expires today.');
    expect(renderAlert('ssl_expiring', { ...site, days_left: -1 }, 'en').text).toContain('The certificate has expired.');
  });
});
