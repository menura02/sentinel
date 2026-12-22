/**
 * Security grade: sums up a site's security checks as A-F.
 *
 * Start from 100 and subtract 15 per high, 5 per medium and 3 per low issue;
 * 90+ is A, 80+ B, 70+ C, 60+ D, below that F. Any critical issue makes the
 * grade F whatever the points. Items that could not be measured cost nothing;
 * how many were measured is shown next to the grade. The items are in
 * score-rules.js.
 */
import { evaluateChecks } from './score-rules.js';

export const GRADES = /** @type {const} */ (['A', 'B', 'C', 'D', 'F']);
const WEIGHTS = /** @type {const} */ (['critical', 'high', 'medium', 'low']);

/**
 * @typedef {object} ScoreInput
 * @property {string} url
 * @property {number} now
 * @property {string[] | null} headers       security headers present, null when never checked
 * @property {Record<string, string> | null} header_values  their values, null when not read yet
 * @property {{ secure: boolean, httponly: boolean, samesite: string | null }[] | null} cookies
 * @property {unknown[] | null} version_leaks
 * @property {number | null} https_redirect_ok
 * @property {boolean} checked               the site has been requested at least once
 * @property {number | null} status_code     HTTP status of the last check, null when no answer arrived
 * @property {boolean} ssl_checked
 * @property {number | null} ssl_not_after
 * @property {{ domain: string, spf: string, dmarc: string, checked_at: number } | null} email_auth
 * @property {{ spf: string, dmarc: string } | null} email_integration  result of an email DNS integration for the site
 * @property {Record<string, number> | null} measured  last conclusive run of the daily checks
 * @property {string[]} [switched_off]  daily checks the owner switched off for this site
 * @property {boolean} scripts_scanned
 * @property {boolean} resources_scanned
 * @property {number} subdomains             subdomains known from certificate logs
 * @property {number} scripts_pending
 * @property {number} scripts_changed    script files whose content changed, not reviewed yet
 * @property {number} resources_pending  other page resources waiting for review
 * @property {number} certs_pending
 * @property {{ kind: string, severity: string, subject: string }[]} findings  open findings
 * @property {string | null} cms_name
 * @property {string | null} cms_version
 * @property {string | null} cms_latest
 * @property {number} libraries          libraries on the page whose version is known
 * @property {number} libraries_unsure   libraries whose version is only a guess
 * @property {'ok' | 'missing' | 'expired' | null} security_txt
 */

/**
 * @typedef {{ weight: import('./score-rules.js').Weight, code: string, detail?: string }} ScoreIssue
 */

/**
 * @param {ScoreInput} input
 * @returns {{ grade: typeof GRADES[number], points: number, issues: ScoreIssue[], checks: import('./score-rules.js').ScoreCheck[] } | null}  null until the page has been checked once
 */
export function computeScore(input) {
  if (!Array.isArray(input.headers)) return null;
  const checks = evaluateChecks(input);
  /** @type {ScoreIssue[]} */
  const issues = checks
    .flatMap((c) => {
      if (c.result !== 'fail') return [];
      const issue = { weight: c.weight, code: String(c.code) };
      return c.details?.length ? c.details.map((detail, i) => ({ ...issue, weight: c.weights?.[i] ?? c.weight, detail })) : [issue];
    })
    .sort((a, b) => WEIGHTS.indexOf(a.weight) - WEIGHTS.indexOf(b.weight));

  const points = Math.max(0, 100 - checks.reduce((sum, c) => sum + c.lost, 0));
  const critical = issues.some((i) => i.weight === 'critical');
  const grade = critical ? 'F' : points >= 90 ? 'A' : points >= 80 ? 'B' : points >= 70 ? 'C' : points >= 60 ? 'D' : 'F';
  return { grade, points, issues, checks };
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
