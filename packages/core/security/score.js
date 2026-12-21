/**
 * Security grade: sums up a site's security checks as A-F.
 *
 * Start from 100 and subtract 15 per high, 5 per medium and 3 per low issue;
 * 90+ is A, 80+ B, 70+ C, 60+ D, below that F. Any critical issue makes the
 * grade F whatever the points.
 */

export const GRADES = /** @type {const} */ (['A', 'B', 'C', 'D', 'F']);
const PENALTY = { high: 15, medium: 5, low: 3 };
const OTHER_HEADERS = ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy'];
const CRITICAL_KINDS = { exposed_file: 'exposed_file', takeover: 'takeover', seo_spam: 'seo_spam', unsafe: 'flagged_unsafe' };

/**
 * @typedef {object} ScoreInput
 * @property {string} url
 * @property {string[] | null} headers       security headers present, null when never checked
 * @property {{ secure: boolean, httponly: boolean, samesite: string | null }[] | null} cookies
 * @property {unknown[] | null} version_leaks
 * @property {number | null} https_redirect_ok
 * @property {number} scripts_pending
 * @property {number} [scripts_changed]    script files whose content changed, not reviewed yet
 * @property {number} certs_pending
 * @property {{ kind: string, severity: string, subject: string }[]} findings  open findings
 * @property {string | null | undefined} dmarc_policy  from an email DNS integration for the site; undefined when there is none
 * @property {'ok' | 'missing' | 'expired' | null} security_txt
 */

/**
 * @typedef {{ weight: 'critical' | 'high' | 'medium' | 'low', code: string, detail?: string }} ScoreIssue
 */

/**
 * @param {ScoreInput} input
 * @returns {{ grade: typeof GRADES[number], points: number, issues: ScoreIssue[] } | null}  null until the page has been checked once
 */
export function computeScore(input) {
  if (!Array.isArray(input.headers)) return null;
  /** @type {ScoreIssue[]} */
  const issues = [];
  const https = input.url.startsWith('https:');

  for (const f of input.findings) {
    if (f.severity === 'critical') issues.push({ weight: 'critical', code: CRITICAL_KINDS[f.kind] ?? f.kind, detail: f.subject });
  }
  if (input.scripts_pending > 0) issues.push({ weight: 'critical', code: 'script_pending', detail: String(input.scripts_pending) });

  if (!https || input.https_redirect_ok === 0) issues.push({ weight: 'high', code: 'no_https_redirect' });
  if (!input.headers.includes('Strict-Transport-Security')) issues.push({ weight: 'high', code: 'header_missing', detail: 'Strict-Transport-Security' });
  if (!input.headers.includes('Content-Security-Policy')) issues.push({ weight: 'high', code: 'header_missing', detail: 'Content-Security-Policy' });
  for (const f of input.findings) {
    if (f.severity === 'high') issues.push({ weight: 'high', code: f.kind, detail: f.subject });
  }
  if ((input.scripts_changed ?? 0) > 0) issues.push({ weight: 'high', code: 'script_changed', detail: String(input.scripts_changed) });
  if (input.certs_pending > 0) issues.push({ weight: 'high', code: 'cert_pending', detail: String(input.certs_pending) });

  for (const name of OTHER_HEADERS) {
    if (!input.headers.includes(name)) issues.push({ weight: 'medium', code: 'header_missing', detail: name });
  }
  const weak = (input.cookies ?? []).filter((c) => !c.secure || !c.httponly || !c.samesite).length;
  if (weak > 0) issues.push({ weight: 'medium', code: 'weak_cookie', detail: String(weak) });
  if ((input.version_leaks ?? []).length > 0) issues.push({ weight: 'medium', code: 'version_leak', detail: String(input.version_leaks?.length) });
  if (input.dmarc_policy !== undefined && input.dmarc_policy !== 'quarantine' && input.dmarc_policy !== 'reject') {
    issues.push({ weight: 'medium', code: 'dmarc_weak' });
  }
  for (const f of input.findings) {
    if (f.severity === 'medium') issues.push({ weight: 'medium', code: f.kind, detail: f.subject });
  }

  if (input.security_txt === 'missing' || input.security_txt === 'expired') issues.push({ weight: 'low', code: `security_txt_${input.security_txt}` });

  const points = Math.max(0, 100 - issues.reduce((sum, i) => sum + (i.weight === 'critical' ? 0 : PENALTY[i.weight]), 0));
  const critical = issues.some((i) => i.weight === 'critical');
  const grade = critical ? 'F' : points >= 90 ? 'A' : points >= 80 ? 'B' : points >= 70 ? 'C' : points >= 60 ? 'D' : 'F';
  return { grade, points, issues };
}

/**
 * Letters the grade fell by (0 when it rose or stayed).
 * @param {string | null | undefined} from
 * @param {string} to
 */
export function gradeDrop(from, to) {
  if (!from) return 0;
  return Math.max(0, GRADES.indexOf(/** @type {any} */ (to)) - GRADES.indexOf(/** @type {any} */ (from)));
}
