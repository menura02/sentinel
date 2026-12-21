import { describe, expect, it } from 'vitest';
import { renderAlert, scoreIssue } from './messages.js';

const site = { site_name: 'Shop', site_url: 'https://shop.example/' };
const MIN = 60_000;

/** A payload with every field each alert type reads, so no line renders "undefined". */
const PAYLOADS = {
  down: { ...site, cause: 'http_502' },
  recovered: { ...site, opened_at: 0, closed_at: 10 * MIN },
  still_down: { ...site, opened_at: 0, closed_at: 90 * MIN, reminder_count: 2 },
  keyword: { ...site, reason: 'missing' },
  header_lost: { ...site, header: 'Content-Security-Policy' },
  ssl_expiring: { ...site, days_left: 7 },
  heartbeat_late: { heartbeat_name: 'Nightly backup', since_ms: 30 * MIN, interval_min: 15 },
  heartbeat_failed: { heartbeat_name: 'Nightly backup' },
  heartbeat_back: { heartbeat_name: 'Nightly backup' },
  port_down: { label: 'Mail', host: 'mail.shop.example', port: 25, cause: 'timeout' },
  port_up: { label: 'Mail', host: 'mail.shop.example', port: 25, opened_at: 0, closed_at: 5 * MIN },
  weak_cookie: { ...site, cookie: 'session', missing: ['Secure', 'HttpOnly'] },
  no_https_redirect: { ...site },
  new_script: { ...site, domain: 'cdn.evil.example' },
  script_changed: { ...site, files: ['https://cdn.example/app.js'], more: 2 },
  page_changed: { ...site, items: [{ kind: 'script', label: 'https://cdn.example/a.js', changed: false, new_host: true }, { kind: 'inline_script', label: '#1a2b3c4d', position: 3, hosts: 'cdn.example', changed: true }], more: 2 },
  search_blocked: { ...site, reasons: ['noindex_meta', 'noindex_header', 'robots_txt'] },
  test: {},
  private_address: { ...site, host: 'shop.example', addresses: ['10.0.0.5'] },
  resolved: { ...site, items: [{ kind: 'script_domain', subject: 'cdn.example' }, { kind: 'ssl_expiring', subject: '' }], more: 1 },
  dns_changed: { ...site, host: 'shop.example', changes: ['A 203.0.113.9'] },
  exposed_file: { ...site, paths: ['/.env'] },
  unexpected_cert: { ...site, domain: 'shop.example', issuers: ['Example CA'], subdomains: ['dev.shop.example'], more: 3 },
  score_dropped: { ...site, from: 'A', to: 'C', points: 71, issues: [{ code: 'header_missing', detail: 'CSP' }] },
  seo_spam: { ...site, reasons: [{ code: 'spam_keywords', detail: ['casino'] }, { code: 'cloaking' }] },
  takeover: { ...site, subdomain: 'old.shop.example', cname: 'old.herokuapp.com', service: 'Heroku' },
  dnsbl: { ...site, listings: [{ target: '203.0.113.9', list: 'Spamhaus ZEN' }] },
  outdated_cms: { ...site, cms: 'WordPress', version: '6.0', latest: '6.7' },
  lookalike: { ...site, domains: ['sh0p.example'] },
  monthly_report: { ...site, month: '2026-11', uptime: 99.5, incidents: 0, down_incidents: 0, incident_list: [] },
  integration: { ...site, integration: 'email_dns', label: 'shop.example', code: 'dmarc_missing', params: {} },
};

describe('every alert type', () => {
  for (const [type, payload] of Object.entries(PAYLOADS)) {
    for (const lang of ['tr', 'en']) {
      it(`renders ${type} in ${lang} without missing values`, () => {
        const { subject, text } = renderAlert(/** @type {any} */ (type), payload, lang);
        expect(subject).toMatch(/^\[Sentinel\] \S/);
        expect(subject).not.toMatch(/undefined|null|NaN/);
        expect(text.length).toBeGreaterThan(0);
        expect(text).not.toMatch(/undefined|NaN|\[object Object\]/);
      });
    }
  }

  it('has a different text in each language', () => {
    for (const [type, payload] of Object.entries(PAYLOADS)) {
      expect(renderAlert(/** @type {any} */ (type), payload, 'tr').text, type).not.toBe(renderAlert(/** @type {any} */ (type), payload, 'en').text);
    }
  });
});

describe('subjects', () => {
  it('name the heartbeat or port instead of the site', () => {
    expect(renderAlert('heartbeat_late', PAYLOADS.heartbeat_late, 'en').subject).toBe('[Sentinel] Heartbeat late: Nightly backup');
    expect(renderAlert('port_down', PAYLOADS.port_down, 'tr').subject).toBe('[Sentinel] Port kapalı: Mail');
  });

  it('put the month in the monthly report subject', () => {
    expect(renderAlert('monthly_report', PAYLOADS.monthly_report, 'en').subject).toBe('[Sentinel] Monthly report 2026-11: Shop');
  });

  it('drop the trailing colon when there is no name', () => {
    expect(renderAlert('test', {}, 'en').subject).toBe('[Sentinel] Test notification');
  });
});

describe('causes', () => {
  it('explains assertion failures with their detail', () => {
    expect(renderAlert('down', { ...site, cause: 'assertion:status' }, 'en').text).toContain('Cause: a response assertion failed (status)');
    expect(renderAlert('down', { ...site, cause: 'assertion:body' }, 'tr').text).toContain('yanıt doğrulaması başarısız (body)');
  });

  it('passes unknown codes through unchanged', () => {
    expect(renderAlert('down', { ...site, cause: 'weird_thing' }, 'en').text).toContain('Cause: weird_thing');
  });

  it('translates every known code', () => {
    for (const code of ['timeout', 'network', 'connect_failed', 'blocked', 'missing_secret', 'invalid_json']) {
      const tr = renderAlert('port_down', { ...PAYLOADS.port_down, cause: code }, 'tr').text;
      const en = renderAlert('port_down', { ...PAYLOADS.port_down, cause: code }, 'en').text;
      expect(tr).not.toContain(`Neden: ${code}`);
      // "timeout" is already English.
      if (code !== 'timeout') expect(en).not.toMatch(new RegExp(`Cause: ${code}$`));
    }
  });
});

describe('second location line', () => {
  it('confirms the outage from other locations', () => {
    const text = renderAlert('down', { ...site, cause: 'timeout', second_location: { verdict: 'down', where: ['Frankfurt', 'Tokyo'] } }, 'en').text;
    expect(text).toContain('Also unreachable from elsewhere: Frankfurt; Tokyo.');
    expect(renderAlert('down', { ...site, cause: 'timeout', second_location: { verdict: 'down' } }, 'tr').text).toContain('Başka konumdan da erişilemedi.');
  });

  it('says when the second location could not confirm', () => {
    expect(renderAlert('down', { ...site, second_location: { verdict: 'unknown' } }, 'en').text).toContain('Could not confirm from a second location.');
    expect(renderAlert('down', { ...site, second_location: { verdict: 'up' } }, 'tr').text).toContain('İkinci konumdan doğrulama yapılamadı.');
  });

  it('is left out when there was no second check', () => {
    expect(renderAlert('down', { ...site, cause: 'timeout' }, 'en').text.split('\n')).toHaveLength(3);
  });
});

describe('list alerts', () => {
  it('tolerate missing lists', () => {
    for (const type of ['dns_changed', 'exposed_file', 'unexpected_cert', 'score_dropped', 'seo_spam', 'dnsbl', 'lookalike', 'weak_cookie']) {
      expect(() => renderAlert(/** @type {any} */ (type), { ...site }, 'en'), type).not.toThrow();
    }
  });

  it('lists every DNS change and exposed path', () => {
    const dns = renderAlert('dns_changed', { ...site, host: 'shop.example', changes: ['A 1.2.3.4', 'MX mx.example'] }, 'en').text;
    expect(dns).toContain('New record: A 1.2.3.4');
    expect(dns).toContain('New record: MX mx.example');
    const files = renderAlert('exposed_file', { ...site, paths: ['/.git/config', '/backup.zip'] }, 'tr').text;
    expect(files).toContain('Herkese açık: /.git/config');
    expect(files).toContain('Herkese açık: /backup.zip');
  });

  it('counts extra subdomains of an unexpected certificate only when there are some', () => {
    expect(renderAlert('unexpected_cert', PAYLOADS.unexpected_cert, 'en').text).toContain('and 3 more subdomains');
    expect(renderAlert('unexpected_cert', { ...PAYLOADS.unexpected_cert, more: 0 }, 'en').text).not.toContain('more subdomains');
  });

  it('explains SEO spam reasons and keeps unknown ones', () => {
    const text = renderAlert('seo_spam', { ...site, reasons: [{ code: 'hidden_links', detail: [] }, { code: 'new_reason' }] }, 'en').text;
    expect(text).toContain('- Hidden links to other sites\n');
    expect(text).toContain('- new_reason\n');
  });

  it('shows the score change and its issues', () => {
    const text = renderAlert('score_dropped', PAYLOADS.score_dropped, 'en').text;
    expect(text).toContain('A → C (71/100)');
    expect(text).toContain('- Missing header: CSP');
  });
});

describe('heartbeat_late', () => {
  it('says when no ping has ever arrived', () => {
    expect(renderAlert('heartbeat_late', { heartbeat_name: 'Job', since_ms: null, interval_min: 60 }, 'en').text).toBe(
      '⏰ HEARTBEAT LATE: Job\nNo ping has arrived yet.\nExpected every 1 h',
    );
  });
});

describe('integration alerts', () => {
  const base = { integration: 'domain_expiry', label: 'shop.example' };
  it('uses the integration name as the heading', () => {
    expect(renderAlert('integration', { ...base, code: 'domain_expiring', params: { days: 12 } }, 'en').text).toBe(
      '🟠 DOMAIN: shop.example\nThe domain registration expires in 12 days.',
    );
    expect(renderAlert('integration', { ...base, integration: 'email_dns', code: 'spf_missing' }, 'tr').text.split('\n')[0]).toBe('🟠 E-POSTA DNS: shop.example');
  });

  it('says when the domain has expired', () => {
    expect(renderAlert('integration', { ...base, code: 'domain_expiring', params: { days: -1 } }, 'tr').text).toContain('Alan adının kaydı sona erdi.');
  });

  it('falls back to the site name, the raw integration and the raw code', () => {
    const text = renderAlert('integration', { site_name: 'Shop', integration: 'future', code: 'future_code' }, 'en').text;
    expect(text).toBe('🟠 FUTURE: Shop\nfuture_code');
  });

  it('fills in each code parameter', () => {
    const cases = [
      ['dkim_missing', { selector: 'google' }, 'google'],
      ['credits_low', { credits: 42 }, '42'],
      ['flagged_unsafe', { site: 'shop.example', threats: 'MALWARE' }, 'MALWARE'],
      ['hibp_breach', { count: 3, breach: 'Example' }, '"Example"'],
      ['brevo_unverified', { domain: 'mail.example' }, 'mail.example'],
      ['brevo_unauthenticated', { domain: 'mail.example' }, 'mail.example'],
      ['brevo_domain_missing', { domain: 'mail.example' }, 'mail.example'],
      ['sitemap_errors', { n: 4, path: '/sitemap.xml' }, '/sitemap.xml'],
      ['clicks_drop', { percent: 40 }, '40'],
      ['impressions_drop', { percent: 35 }, '35'],
      ['page_not_indexed', { url: 'https://shop.example/a', coverage: 'Excluded' }, 'Excluded'],
    ];
    for (const [code, params, expected] of cases) {
      for (const lang of ['tr', 'en']) {
        expect(renderAlert('integration', { ...base, code, params }, lang).text, `${code} ${lang}`).toContain(expected);
      }
    }
  });

  it('has a text for every SPF and DMARC code', () => {
    for (const code of ['spf_missing', 'spf_multiple', 'spf_permissive', 'dmarc_missing', 'dmarc_none']) {
      expect(renderAlert('integration', { ...base, code }, 'en').text, code).not.toContain(code);
    }
  });
});

describe('monthly report', () => {
  const report = {
    ...site,
    month: '2026-11',
    uptime: 99.95,
    downtime_ms: 75 * MIN,
    incidents: 3,
    down_incidents: 2,
    checks: 1000,
    avg_ms: 230,
    p95_ms: 800,
    incident_list: [
      { opened_at: Date.UTC(2026, 10, 3, 14, 5), duration_ms: 60 * MIN, cause: 'http_503' },
      { opened_at: Date.UTC(2026, 10, 20, 2, 0), duration_ms: 15 * MIN, cause: null },
    ],
    security: { grade: { grade: 'B', points: 82 }, headers: 5, https_redirect: true, ssl_days: 40, weak_cookies: 1, version_leaks: 0, broken_links: 2, scripts_pending: 1 },
  };

  it('lists availability, outages and security in English', () => {
    const text = renderAlert('monthly_report', report, 'en').text;
    expect(text).toContain('Uptime: 99.95%');
    expect(text).toContain('Total downtime: 1 h 15 min');
    expect(text).toContain('Incidents: 3 (2 outages)');
    expect(text).toContain('Response time: average 230 ms, p95 800 ms');
    expect(text).toContain('Outages:');
    expect(text).toMatch(/- 3 Nov.*14:05 UTC, 1 h \(HTTP 503\)/);
    expect(text).toMatch(/- 20 Nov.*02:00 UTC, 15 min$/m);
    expect(text).toContain('Security grade: B (82/100)');
    expect(text).toContain('Security headers: 5/6');
    expect(text).toContain('HTTP to HTTPS redirect: yes');
    expect(text).toContain('SSL certificate: 40 days left');
    expect(text).toContain('Weak cookies: 1');
    expect(text).toContain('Version leaks: none');
    expect(text).toContain('Broken links: 2');
    expect(text).toContain('Script domains awaiting review: 1');
    expect(text.endsWith('This report was sent automatically by Sentinel.')).toBe(true);
  });

  it('uses Turkish number formatting', () => {
    const text = renderAlert('monthly_report', report, 'tr').text;
    expect(text).toContain('Çalışma oranı: %99,95');
    expect(text).toContain("HTTP'den HTTPS'e yönlendirme: var");
    expect(text).toContain('Sürüm sızıntısı: yok');
  });

  it('handles a quiet month with no data', () => {
    const text = renderAlert('monthly_report', { ...site, month: '2026-11', uptime: null }, 'en').text;
    expect(text).toContain('Uptime: —');
    expect(text).toContain('Incidents: 0 (0 outages)');
    expect(text).toContain('No downtime this month.');
    expect(text).not.toContain('Total downtime');
    expect(text).not.toContain('Response time');
    expect(text).not.toContain('Security grade');
  });

  it('reports an expired certificate, no redirect and clean results', () => {
    const security = { https_redirect: false, ssl_days: -2, weak_cookies: 0, version_leaks: 3, broken_links: 0, scripts_pending: 0 };
    const text = renderAlert('monthly_report', { ...site, month: '2026-11', security }, 'en').text;
    expect(text).toContain('HTTP to HTTPS redirect: no');
    expect(text).toContain('SSL certificate: expired');
    expect(text).toContain('Cookies: no issues');
    expect(text).toContain('Headers leaking versions: 3');
    expect(text).toContain('Broken links: none');
    expect(text).not.toContain('awaiting review');
    expect(renderAlert('monthly_report', { ...site, month: '2026-11', security }, 'tr').text).toContain('SSL sertifikası: süresi dolmuş');
  });
});

describe('scoreIssue', () => {
  const codes = [
    'exposed_file', 'takeover', 'dnsbl', 'seo_spam', 'flagged_unsafe', 'script_pending', 'script_changed', 'no_https_redirect', 'header_missing',
    'outdated_cms', 'cert_pending', 'weak_cookie', 'version_leak', 'dmarc_weak', 'security_txt_missing', 'security_txt_expired',
  ];

  it('has a text for every issue code in both languages', () => {
    for (const code of codes) {
      for (const lang of ['tr', 'en']) {
        const text = scoreIssue(lang, { code, detail: 'x' });
        expect(text, `${code} ${lang}`).not.toBe(code);
        expect(text).not.toContain('undefined');
      }
    }
  });

  it('names the blocklist behind a dnsbl issue', () => {
    expect(scoreIssue('en', { code: 'dnsbl', detail: '203.0.113.9 spamhaus_zen' })).toBe('Blocklisted: 203.0.113.9 (Spamhaus ZEN)');
    expect(scoreIssue('en', { code: 'dnsbl', detail: '203.0.113.9 unknown_list' })).toBe('Blocklisted: 203.0.113.9 (unknown_list)');
    expect(scoreIssue('tr', { code: 'dnsbl', detail: 'shop.example' })).toBe('Kara listede: shop.example');
  });

  it('explains SEO spam reasons', () => {
    expect(scoreIssue('en', { code: 'seo_spam', detail: 'redirect' })).toBe('SEO spam: The page redirects to another domain');
    expect(scoreIssue('tr', { code: 'seo_spam', detail: 'other' })).toBe('SEO spam: other');
  });

  it('returns unknown codes unchanged and tolerates a missing detail', () => {
    expect(scoreIssue('en', { code: 'brand_new' })).toBe('brand_new');
    expect(scoreIssue('en', { code: 'header_missing' })).toBe('Missing header: ');
  });
});
