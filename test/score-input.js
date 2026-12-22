/** Input of the security grade for a site where every item was measured and passes. */
export const NOW = Date.UTC(2026, 5, 10, 12);

export const HEADER_VALUES = {
  'Strict-Transport-Security': 'max-age=31536000',
  'Content-Security-Policy': "default-src 'self'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=()',
};

/**
 * @param {object} [over]
 * @returns {import('../packages/core/security/score.js').ScoreInput}
 */
export const cleanScoreInput = (over = {}) => ({
  url: 'https://shop.example/',
  now: NOW,
  headers: Object.keys(HEADER_VALUES),
  header_values: HEADER_VALUES,
  cookies: [{ secure: true, httponly: true, samesite: 'Lax' }],
  version_leaks: [],
  https_redirect_ok: 1,
  checked: true,
  status_code: 200,
  ssl_checked: true,
  ssl_not_after: NOW + 60 * 864e5,
  email_auth: { domain: 'shop.example', spf: 'ok', dmarc: 'reject', checked_at: NOW },
  email_integration: null,
  measured: Object.fromEntries(['exposed', 'spam', 'dnsbl', 'cms', 'certs', 'takeover', 'script_files', 'unsafe', 'libraries'].map((k) => [k, NOW])),
  scripts_scanned: true,
  resources_scanned: true,
  subdomains: 2,
  scripts_pending: 0,
  scripts_changed: 0,
  resources_pending: 0,
  certs_pending: 0,
  findings: [],
  cms_name: 'WordPress',
  cms_version: '6.8',
  cms_latest: '6.8',
  libraries: 1,
  libraries_unsure: 0,
  security_txt: 'ok',
  ...over,
});
