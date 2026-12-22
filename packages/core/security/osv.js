/**
 * The OSV vulnerability database (osv.dev): which advisories exist for exact
 * versions of npm packages, and their details. Only package names and versions
 * are sent. No key is needed.
 */
import { readText, USER_AGENT } from '../checks/page.js';
import { compareVersions } from './cms.js';

const API = 'https://api.osv.dev/v1';
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;
/** Most versions asked about in one request. */
export const MAX_QUERIES = 100;
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{2,59}$/;
const SEVERITIES = { CRITICAL: 'critical', HIGH: 'high', MODERATE: 'medium', MEDIUM: 'medium', LOW: 'low' };

/** @typedef {'critical' | 'high' | 'medium' | 'low'} Severity */
/** @typedef {{ package: string, ranges: [string, string | null][] }} Affected */
/** @typedef {{ id: string, modified: string, severity: Severity | null, summary: string, cve: string | null, affected: Affected[], withdrawn: boolean }} Advisory */

/**
 * @param {string} path
 * @param {RequestInit} [init]
 * @returns {Promise<any>}  null when there is no readable answer
 */
async function request(path, init = {}) {
  try {
    const response = await fetch(API + path, { ...init, headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    return JSON.parse(await readText(response, MAX_BYTES));
  } catch {
    return null;
  }
}

/**
 * Advisory ids for each version, in the order given. One request.
 * @param {{ package: string, version: string }[]} libraries  at most MAX_QUERIES
 * @returns {Promise<{ id: string, modified: string }[][] | null>}
 */
export async function queryVersions(libraries) {
  const data = await request('/querybatch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries: libraries.map((l) => ({ package: { name: l.package, ecosystem: 'npm' }, version: l.version })) }),
  });
  // Answers are matched by position, so a list of another length cannot be used.
  if (!Array.isArray(data?.results) || data.results.length !== libraries.length) return null;
  return data.results.map((r) =>
    (Array.isArray(r?.vulns) ? r.vulns : []).filter((v) => ID.test(String(v?.id))).map((v) => ({ id: String(v.id), modified: String(v.modified ?? '').slice(0, 40) })));
}

/**
 * Details of one advisory. One request.
 * @param {string} id
 * @returns {Promise<Advisory | null>}
 */
export async function fetchAdvisory(id) {
  const data = await request(`/vulns/${encodeURIComponent(id)}`);
  return data?.id === id ? parseAdvisory(data) : null;
}

/** @param {any} data @returns {Advisory} */
export function parseAdvisory(data) {
  const id = String(data.id);
  const malicious = id.startsWith('MAL-');
  const text = String(data.summary || data.details || '').replace(/\s+/g, ' ').trim();
  const cve = (Array.isArray(data.aliases) ? data.aliases : []).find((a) => /^CVE-\d{4}-\d{4,}$/.test(String(a)));
  return {
    id,
    modified: String(data.modified ?? '').slice(0, 40),
    severity: malicious ? 'critical' : /** @type {any} */ (SEVERITIES[String(data.database_specific?.severity).toUpperCase()] ?? null),
    summary: text.length > 200 ? `${text.slice(0, 199)}…` : text,
    cve: cve ? String(cve) : null,
    affected: (Array.isArray(data.affected) ? data.affected : [])
      .filter((a) => a?.package?.ecosystem === 'npm')
      .map((a) => ({ package: String(a.package.name).toLowerCase(), ranges: (Array.isArray(a.ranges) ? a.ranges : []).filter((r) => r?.type === 'SEMVER').flatMap((r) => ranges(r.events)) })),
    withdrawn: Boolean(data.withdrawn),
  };
}

/**
 * Pairs of the version that introduced a problem and the one that fixed it.
 * @param {any} events
 * @returns {[string, string | null][]}
 */
function ranges(events) {
  /** @type {[string, string | null][]} */
  const out = [];
  let from = null;
  for (const e of Array.isArray(events) ? events : []) {
    if (typeof e?.introduced === 'string') {
      if (from !== null) out.push([from, null]);
      from = e.introduced;
    } else if (typeof e?.fixed === 'string' && from !== null) {
      out.push([from, e.fixed]);
      from = null;
    }
  }
  if (from !== null) out.push([from, null]);
  return out;
}

/** Orders two semantic versions; a pre-release comes before its release. @param {string} a @param {string} b */
export function compareSemver(a, b) {
  const [coreA, ...preA] = a.split('+')[0].split('-');
  const [coreB, ...preB] = b.split('+')[0].split('-');
  const core = compareVersions(coreA, coreB);
  if (core !== 0 || (preA.length === 0 && preB.length === 0)) return core;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;
  return preA.join('-').localeCompare(preB.join('-'), 'en', { numeric: true });
}

/**
 * The first version without this problem, for someone on `version`. Null when
 * there is none or the advisory does not say.
 * @param {Affected[]} affected
 * @param {string} name
 * @param {string} version
 * @returns {string | null}
 */
export function fixedVersion(affected, name, version) {
  for (const a of affected) {
    if (a.package !== name) continue;
    for (const [from, fixed] of a.ranges) {
      if (compareSemver(version, from) >= 0 && fixed !== null && compareSemver(version, fixed) < 0) return fixed;
    }
  }
  return null;
}
