import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { scoreIssue } from '../alerts/messages.js';
import { check as emailAuthCheck, evaluateDmarc, evaluateSpf } from './email-auth.js';
import { computeScore } from './score.js';
import { CHECK_IDS, evaluateCsp, evaluateHsts, MAX_HEADER_VALUE } from './score-rules.js';
import { cleanScoreInput as clean, NOW as now } from '../../../test/score-input.js';

const DAY = 864e5;
const strings = ['tr', 'en'].map((lang) => JSON.parse(readFileSync(new URL(`../../../apps/panel/public/i18n/${lang}.json`, import.meta.url), 'utf8')));

/** @param {string} id @param {object} over */
const item = (id, over) => {
  const c = /** @type {any} */ (computeScore(clean(over))?.checks.find((x) => x.id === id));
  return c.result === 'fail' ? `fail ${c.weight} ${c.code} ${c.details.join(',')} -${c.lost}`.replace('  ', ' ') : [c.result, c.reason].filter(Boolean).join(' ');
};
const values = (over) => ({ header_values: { ...clean().header_values, ...over } });

/** Every result an item can have: [id, input, expected]. */
const CASES = /** @type {[string, object, string][]} */ ([
  ['https_redirect', { https_redirect_ok: null }, 'unknown not_checked'],
  ['https_redirect', { https_redirect_ok: 0 }, 'fail high no_https_redirect -15'],
  ['https_redirect', { url: 'http://shop.example/', https_redirect_ok: null }, 'fail high no_https_redirect -15'],
  ['certificate', { url: 'http://shop.example/' }, 'na http_only'],
  ['certificate', { status_code: null }, 'unknown unreachable'],
  ['certificate', { status_code: null, checked: false }, 'unknown not_checked'],
  ['certificate', { status_code: 526 }, 'fail high cert_invalid -15'],
  ['certificate', { status_code: 500 }, 'pass'],
  ['certificate_expiry', { url: 'http://shop.example/' }, 'na http_only'],
  ['certificate_expiry', { url: 'https://shop.pages.dev/' }, 'na managed_cert'],
  ['certificate_expiry', { ssl_checked: false }, 'unknown not_checked'],
  ['certificate_expiry', { ssl_not_after: null }, 'unknown unavailable'],
  ['certificate_expiry', { ssl_not_after: now - DAY }, 'unknown unavailable'],
  ['certificate_expiry', { ssl_not_after: now + 5 * DAY }, 'fail medium cert_expiring 5 -5'],
  ['hsts', { header_values: null }, 'unknown not_checked'],
  ['hsts', values({ 'Strict-Transport-Security': 'max-age=86400' }), 'fail medium hsts_weak 1 -5'],
  ['csp', values({ 'Content-Security-Policy': "script-src 'self' 'unsafe-inline'" }), "fail medium csp_weak 'unsafe-inline' -5"],
  ['x_frame_options', { headers: ['Content-Security-Policy'], ...values({ 'Content-Security-Policy': "frame-ancestors 'none'" }) }, 'pass'],
  ['x_frame_options', { headers: [] }, 'fail medium header_missing X-Frame-Options -5'],
  ['x_frame_options', values({ 'X-Frame-Options': 'ALLOWALL' }), 'fail medium xfo_weak ALLOWALL -5'],
  ['x_content_type_options', values({ 'X-Content-Type-Options': 'sniff' }), 'fail medium xcto_weak sniff -5'],
  ['referrer_policy', values({ 'Referrer-Policy': 'no-referrer, unsafe-url' }), 'fail low referrer_weak unsafe-url -3'],
  ['referrer_policy', values({ 'Referrer-Policy': 'nonsense' }), 'fail medium referrer_weak nonsense -5'],
  ['permissions_policy', { headers: [] }, 'fail medium header_missing Permissions-Policy -5'],
  ['cookies', { cookies: null }, 'unknown not_checked'],
  ['cookies', { cookies: [] }, 'na no_cookies'],
  ['cookies', { cookies: [{ secure: true, httponly: false, samesite: 'Lax' }] }, 'fail medium weak_cookie 1 -5'],
  ['version_leak', { version_leaks: null }, 'unknown not_checked'],
  ['version_leak', { version_leaks: [{}] }, 'fail medium version_leak 1 -5'],
  ['spf', { email_auth: null }, 'unknown not_checked'],
  ['spf', { url: 'https://shop.pages.dev/' }, 'na shared_host'],
  ['spf', { email_auth: { domain: 'shop.example', spf: 'missing', dmarc: 'reject', checked_at: now } }, 'fail medium spf_missing -5'],
  ['spf', { email_auth: { domain: 'shop.example', spf: 'ok', dmarc: 'reject', checked_at: now - 8 * DAY } }, 'unknown unavailable'],
  ['spf', { email_auth: { domain: 'old.example', spf: 'ok', dmarc: 'reject', checked_at: now } }, 'unknown unavailable'],
  ['dmarc', { email_auth: { domain: 'shop.example', spf: 'ok', dmarc: 'none', checked_at: now } }, 'fail medium dmarc_none -5'],
  ['dmarc', { url: 'https://shop.pages.dev/', email_integration: { spf: 'ok', dmarc: 'quarantine' } }, 'pass'],
  ['exposed_files', { measured: {} }, 'unknown not_checked'],
  ['exposed_files', { measured: null, findings: [{ kind: 'exposed_file', severity: 'critical', subject: '/.env' }] }, 'fail critical exposed_file /.env -0'],
  ['seo_spam', { measured: { spam: now - 8 * DAY } }, 'unknown unavailable'],
  ['takeover', { url: 'https://shop.pages.dev/' }, 'na shared_host'],
  ['takeover', { subdomains: 0 }, 'na no_subdomains'],
  ['takeover', { measured: {} }, 'unknown not_checked'],
  ['takeover', { findings: [{ kind: 'takeover', severity: 'critical', subject: 'a.shop.example' }] }, 'fail critical takeover a.shop.example -0'],
  ['unsafe', { measured: {} }, 'unknown needs_integration'],
  ['script_domains', { scripts_scanned: false }, 'unknown not_checked'],
  ['script_domains', { scripts_pending: 2 }, 'fail critical script_pending 2 -0'],
  ['page_resources', { resources_scanned: false }, 'unknown not_checked'],
  ['page_resources', { resources_pending: 3 }, 'fail high resource_pending 3 -15'],
  ['script_files', { scripts_changed: 1 }, 'fail high script_changed 1 -15'],
  ['cert_issuers', { url: 'https://shop.pages.dev/' }, 'na shared_host'],
  ['cert_issuers', { certs_pending: 1 }, 'fail high cert_pending 1 -15'],
  ['blocklists', { findings: ['a', 'b'].map((l) => ({ kind: 'dnsbl', severity: 'high', subject: `203.0.113.9 ${l}` })) }, 'fail high dnsbl 203.0.113.9 a,203.0.113.9 b -30'],
  ['cms', { cms_name: null }, 'na no_cms'],
  ['cms', { cms_version: null }, 'unknown version_hidden'],
  ['libraries', { libraries: 0 }, 'na no_libraries'],
  ['libraries', { libraries: 0, libraries_unsure: 2 }, 'unknown version_unsure'],
  ['libraries', { measured: {} }, 'unknown not_checked'],
  ['libraries', { findings: [{ kind: 'vulnerable_library', severity: 'medium', subject: 'vue@2.0.0' }] }, 'fail medium vulnerable_library vue@2.0.0 -5'],
  ['security_txt', { security_txt: null }, 'unknown not_checked'],
  ['security_txt', { security_txt: 'missing' }, 'fail low security_txt_missing -3'],
]);

describe('items of the security grade', () => {
  it('all pass on a clean site', () => {
    expect(computeScore(clean())?.checks.filter((c) => c.result !== 'pass')).toEqual([]);
  });

  it.each(CASES)('%s %j → %s', (id, over, expected) => {
    expect(item(id, over)).toBe(expected);
  });

  it('never lowers the points for what could not be measured', () => {
    const score = computeScore(clean({
      header_values: null, cookies: null, version_leaks: null, https_redirect_ok: null, status_code: null, ssl_checked: false, email_auth: null,
      measured: null, scripts_scanned: false, resources_scanned: false, security_txt: null,
    }));
    expect(score).toMatchObject({ grade: 'A', points: 100, issues: [] });
    expect(score?.checks.filter((c) => c.result === 'unknown').length).toBeGreaterThan(15);
  });

  it('still counts a finding of a kind without an item of its own', () => {
    expect(item('new_kind', { findings: [{ kind: 'new_kind', severity: 'high', subject: 'x' }] })).toBe('fail high new_kind x -15');
  });

  it('has a name, a fix, a reason and an issue text for everything, in both languages', () => {
    for (const text of strings) {
      for (const id of CHECK_IDS) expect([text[`score.check.${id}`], text[`score.fix.${id}`]], id).not.toContain(undefined);
      for (const [id, over] of CASES) {
        const c = computeScore(clean(over))?.checks.find((x) => x.id === id);
        if (c?.reason) expect(text[`score.reason.${c.reason}`], c.reason).toBeTruthy();
        if (c?.code) expect(text[`score.issue.${c.code}`], c.code).toBeTruthy();
        for (const lang of /** @type {const} */ (['tr', 'en'])) if (c?.code) expect(scoreIssue(lang, { code: c.code, detail: 'x' })).not.toBe(c.code);
      }
    }
  });
});

describe('header values', () => {
  it('wants HSTS for at least 180 days', () => {
    expect(evaluateHsts('max-age=15552000; includeSubDomains').result).toBe('pass');
    expect(evaluateHsts('includeSubDomains; Max-Age="31536000"').result).toBe('pass');
    expect(evaluateHsts('max-age=0')).toMatchObject({ weight: 'high', code: 'hsts_weak' });
    expect(evaluateHsts('preload')).toMatchObject({ weight: 'high' });
  });

  it.each([
    ["default-src 'self'", 'pass'],
    ["script-src 'self' https://cdn.example", 'pass'],
    ["script-src 'nonce-abc' 'unsafe-inline'", 'pass'],
    ["script-src 'nonce-abc' 'strict-dynamic' https: 'unsafe-inline'", 'pass'],
    ["script-src 'nonce-abc' https:", 'csp_weak'],
    ["default-src 'none'; script-src *", 'csp_weak'],
    ["frame-ancestors 'self'", 'csp_no_script_src'],
    ['upgrade-insecure-requests', 'csp_no_script_src'],
    ["script-src *, script-src 'self'", 'pass'],
    [`img-src ${'a'.repeat(MAX_HEADER_VALUE)}`, 'unknown'],
  ])('reads the CSP %.60s as %s', (value, expected) => {
    const outcome = /** @type {any} */ (evaluateCsp(value));
    expect(outcome.code ?? outcome.result).toBe(expected);
  });
});

describe('SPF and DMARC', () => {
  /** @param {Record<string, string[]>} zone */
  const dns = (zone) => vi.fn(async (/** @type {string} */ url) => {
    const name = String(new URL(url).searchParams.get('name'));
    if (!zone[name]) return Response.json({ Status: 3 });
    return zone[name][0] === 'error' ? new Response('', { status: 502 }) : Response.json({ Status: 0, Answer: zone[name].map((d) => ({ type: 16, data: `"${d}"` })) });
  });

  it('evaluates records', () => {
    expect(evaluateSpf(['x', 'v=spf1 -all']).result).toBe('ok');
    expect(evaluateSpf(['v=spf1 +all']).result).toBe('permissive');
    expect(evaluateSpf(['v=spf1 -all', 'v=spf1 ~all']).result).toBe('multiple');
    expect(evaluateDmarc(['v=DMARC1; p=quarantine']).result).toBe('quarantine');
    expect(evaluateDmarc(['v=DMARC1; sp=reject'])).toEqual({ result: 'none', policy: null });
  });

  it('looks up the registered domain, not the host', async () => {
    const fetchMock = dns({ 'shop.example': ['v=spf1 -all'], '_dmarc.shop.example': ['v=DMARC1; p=reject'] });
    vi.stubGlobal('fetch', fetchMock);
    expect(await emailAuthCheck({ url: 'https://www.shop.example/' })).toEqual({ ok: true, metrics: { domain: 'shop.example', spf: 'ok', dmarc: 'reject', requests: 2 }, findings: [] });
  });

  it('reports a failed lookup as unknown and skips shared hosts', async () => {
    vi.stubGlobal('fetch', dns({ 'shop.example': ['error'] }));
    expect(await emailAuthCheck({ url: 'https://shop.example/' })).toMatchObject({ ok: false, metrics: { spf: null, dmarc: 'missing' } });
    const none = vi.fn();
    vi.stubGlobal('fetch', none);
    expect((await emailAuthCheck({ url: 'https://shop.pages.dev/' })).metrics).toMatchObject({ domain: null, requests: 0 });
    expect(none).not.toHaveBeenCalled();
  });
});
