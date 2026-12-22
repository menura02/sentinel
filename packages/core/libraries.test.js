import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { FakeHTMLRewriter } from '../../test/htmlrewriter.js';
import { renderAlert } from './alerts/messages.js';
import { listLibraries, MAX_DETAILS, runLibrariesJob, saveLibraries } from './libraries.js';
import { loadScoreInput } from './score.js';
import { runScriptFilesJob } from './script-files.js';
import { computeScore } from './security/score.js';
import { compareSemver, fixedVersion, parseAdvisory } from './security/osv.js';
import { getSite } from './sites.js';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const t0 = Date.UTC(2026, 5, 10);
let db;
let site;
/** Advisories of the fake database: id → { package, introduced, fixed, severity, … }. */
let osv;
/** @type {{ path: string, body: any }[]} */
let sent;
let down;

const advisory = (id, a) => ({
  id, modified: a.modified ?? '1', summary: `Problem ${id}`, aliases: ['GHSA-other', a.cve ?? 'CVE-2020-0001'], ...(a.withdrawn && { withdrawn: 'x' }),
  database_specific: { severity: a.severity ?? 'MODERATE' },
  affected: [{ package: { ecosystem: 'npm', name: a.package }, ranges: [{ type: 'SEMVER', events: [{ introduced: a.introduced ?? '0' }, ...(a.fixed ? [{ fixed: a.fixed }] : [])] }] }],
});

beforeEach(() => {
  db = createTestD1();
  site = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
  db.raw.prepare("INSERT INTO site_state (site_id, headers, updated_at) VALUES (?, '[]', 0)").run(site);
  sent = [];
  down = null;
  osv = { 'GHSA-aaaa': { package: 'jquery', introduced: '1.2.0', fixed: '3.5.0' }, 'GHSA-bbbb': { package: 'jquery', fixed: '3.4.9', severity: 'CRITICAL', cve: 'CVE-2020-0002' } };
  vi.stubGlobal('fetch', vi.fn(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://api.osv.dev');
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    sent.push({ path: url.pathname, body });
    if (down && url.pathname.includes(down)) return new Response('', { status: 503 });
    if (body) {
      return Response.json({ results: body.queries.map((q) => {
        const vulns = Object.entries(osv).filter(([, a]) => a.package === q.package.name && (!a.fixed || compareSemver(q.version, a.fixed) < 0)).map(([id, a]) => ({ id, modified: a.modified ?? '1' }));
        return vulns.length ? { vulns } : {};
      }) });
    }
    const id = url.pathname.split('/').pop();
    return Response.json(advisory(id, osv[id]));
  }));
});

const lib = (pkg, version, certainty = 'certain') => ({ package: pkg, version, certainty, source: 'url', file_key: `k/${pkg}`, url: `https://shop.example/${pkg}.js` });
const save = (libraries, now) => db.batch(saveLibraries(db, site, /** @type {any} */ (libraries), now));
const tick = (now, budget = 40) => runLibrariesJob({ DB: db }, now, budget);
const open = () => db.raw.prepare("SELECT subject || ' ' || severity AS s FROM findings WHERE resolved_at IS NULL ORDER BY 1").all().map((r) => r.s);

describe('vulnerability scan', () => {
  it('sends names and versions only, then alerts once with the fixed version', async () => {
    await save([lib('jquery', '3.4.1'), lib('vue', '3.4.0', 'likely')], t0);
    expect(await tick(t0 + 1)).toEqual({ requests: 3, alerts: [] });
    expect(sent[0]).toEqual({ path: '/v1/querybatch', body: { queries: [
      { package: { name: 'jquery', ecosystem: 'npm' }, version: '3.4.1' }, { package: { name: 'vue', ecosystem: 'npm' }, version: '3.4.0' },
    ] } });
    const { alerts } = await tick(t0 + 2);
    expect(alerts).toEqual([{ dedupKey: `vulnerable_library:${site}:${t0 + 2}`, type: 'vulnerable_library', siteId: site, payload: {
      libraries: [{ name: 'jquery', version: '3.4.1', certainty: 'certain', severity: 'critical', fixed: '3.5.0', ids: ['CVE-2020-0002', 'CVE-2020-0001'], count: 2 }], more: 0,
    } }]);
    // A critical advisory counts as high for the grade.
    expect(open()).toEqual(['jquery@3.4.1 high']);
    expect(await tick(t0 + 3)).toEqual({ requests: 0, alerts: [] });

    // The next day: same answer, no details read again, no alert.
    expect(await tick(t0 + DAY + 1)).toEqual({ requests: 1, alerts: [] });
    expect(await tick(t0 + DAY + 2)).toEqual({ requests: 0, alerts: [] });
    expect((await getSite(db, site)).vulnerable_libraries).toBe(1);
  });

  it('reports the end once the library is updated', async () => {
    await save([lib('jquery', '3.4.1')], t0);
    await tick(t0 + 1);
    await tick(t0 + 2);
    await save([lib('jquery', '3.7.1')], t0 + DAY);
    await tick(t0 + DAY + 1);
    const { alerts } = await tick(t0 + DAY + 2);
    expect(alerts).toMatchObject([{ type: 'resolved', payload: { items: [{ kind: 'vulnerable_library', subject: 'jquery@3.4.1' }] } }]);
    expect(open()).toEqual([]);
  });

  it('alerts again when a new advisory appears for a version already reported', async () => {
    await save([lib('jquery', '3.4.1')], t0);
    await tick(t0 + 1);
    await tick(t0 + 2);
    osv['GHSA-cccc'] = { package: 'jquery', severity: 'LOW' };
    expect((await tick(t0 + DAY + 1)).requests).toBe(2);
    const { alerts } = await tick(t0 + DAY + 2);
    expect(alerts).toMatchObject([{ type: 'vulnerable_library', payload: { libraries: [{ count: 3, fixed: null }] } }]);
  });

  it('never alerts or records a finding for a guessed version, but lists it', async () => {
    await save([lib('jquery', '3.4.1', 'uncertain'), lib('vue', '3', 'uncertain')], t0);
    await tick(t0 + 1);
    expect(await tick(t0 + 2)).toEqual({ requests: 0, alerts: [] });
    expect(open()).toEqual([]);
    expect(sent[0].body.queries).toHaveLength(1);
    const { libraries } = await listLibraries(db, site);
    expect(libraries).toMatchObject([
      { package: 'jquery', certainty: 'uncertain', fixed: '3.5.0', vulnerabilities: [{ id: 'GHSA-bbbb', severity: 'critical', fixed: '3.4.9' }, { id: 'GHSA-aaaa', severity: 'medium', fixed: '3.5.0' }] },
      { package: 'vue', exact: false, checked_at: null, vulnerabilities: [] },
    ]);
  });

  it('names the most serious libraries first when the alert is cut short', async () => {
    osv = { 'GHSA-zzzz': { package: 'zepto', severity: 'HIGH' } };
    const minor = ['a1', 'a2', 'a3', 'a4', 'a5'];
    for (const name of minor) osv[`GHSA-${name}`] = { package: name, severity: 'LOW' };
    await save([...minor, 'zepto'].map((name) => lib(name, '1.0.0')), t0);
    await tick(t0 + 1);
    const { alerts } = await tick(t0 + 2);
    const payload = /** @type {any} */ (alerts[0].payload);
    expect(payload.libraries.map((l) => l.name)).toEqual(['zepto', 'a1', 'a2', 'a3', 'a4']);
    expect(payload.more).toBe(1);
  });

  it('drops an advisory that was withdrawn', async () => {
    osv = { 'GHSA-aaaa': { package: 'jquery' } };
    await save([lib('jquery', '3.4.1')], t0);
    await tick(t0 + 1);
    await tick(t0 + 2);
    osv['GHSA-aaaa'] = { package: 'jquery', withdrawn: true, modified: '2' };
    await tick(t0 + DAY + 1);
    expect((await tick(t0 + DAY + 2)).alerts).toMatchObject([{ type: 'resolved' }]);
  });

  it('knows nothing, and says nothing, while OSV is down', async () => {
    down = 'querybatch';
    await save([lib('jquery', '3.4.1')], t0);
    expect(await tick(t0 + 1)).toEqual({ requests: 1, alerts: [] });
    expect(await tick(t0 + 2)).toEqual({ requests: 0, alerts: [] });
    const item = async () => computeScore(/** @type {any} */ (await loadScoreInput(db, site, t0 + 3)))?.checks.find((c) => c.id === 'libraries');
    expect(await item()).toMatchObject({ result: 'unknown', lost: 0 });
    // Tried again after an hour; missing details keep the version undecided too.
    down = 'GHSA-aaaa';
    expect((await tick(t0 + HOUR + 2)).requests).toBe(3);
    await tick(t0 + HOUR + 3);
    expect(open()).toEqual([]);
    down = null;
    expect((await tick(t0 + 2 * HOUR + 3)).requests).toBe(2);
    await tick(t0 + 2 * HOUR + 4);
    expect(open()).toEqual(['jquery@3.4.1 high']);
    expect(await item()).toMatchObject({ result: 'fail', weight: 'high', lost: 15, details: ['jquery@3.4.1'] });
  });

  it('keeps an open finding while a later lookup fails', async () => {
    await save([lib('jquery', '3.4.1')], t0);
    await tick(t0 + 1);
    await tick(t0 + 2);
    down = 'querybatch';
    await save([lib('jquery', '3.4.1')], t0 + DAY);
    await tick(t0 + DAY + 1);
    expect((await tick(t0 + DAY + 2)).alerts).toEqual([]);
    expect(open()).toEqual(['jquery@3.4.1 high']);
  });

  it('spreads many advisories over ticks and waits for budget', async () => {
    osv = Object.fromEntries(Array.from({ length: MAX_DETAILS + 3 }, (_, i) => [`GHSA-n${i}xx`, { package: 'jquery' }]));
    await save([lib('jquery', '3.4.1')], t0);
    expect(await tick(t0 + 1, 1)).toEqual({ requests: 0, alerts: [] });
    expect((await tick(t0 + 1)).requests).toBe(1 + MAX_DETAILS);
    expect((await tick(t0 + 2)).requests).toBe(1 + 3);
    expect((await tick(t0 + 3)).alerts).toMatchObject([{ payload: { libraries: [{ count: MAX_DETAILS + 3 }] } }]);
  });

  it('charges each vulnerable library by its own severity', async () => {
    osv['GHSA-dddd'] = { package: 'vue', severity: 'LOW' };
    await save([lib('vue', '2.0.0'), lib('jquery', '3.4.1')], t0);
    await tick(t0 + 1);
    await tick(t0 + 2);
    const score = computeScore(/** @type {any} */ (await loadScoreInput(db, site, t0 + 3)));
    expect(score?.checks.find((c) => c.id === 'libraries')).toMatchObject({ weight: 'high', lost: 18, details: ['jquery@3.4.1', 'vue@2.0.0'], weights: ['high', 'low'] });
    expect(score?.issues.filter((i) => i.code === 'vulnerable_library').map((i) => i.weight)).toEqual(['high', 'low']);
  });
});

describe('script file scan', () => {
  it('stores the libraries of the page', async () => {
    vi.stubGlobal('HTMLRewriter', FakeHTMLRewriter);
    vi.stubGlobal('fetch', vi.fn(async (url) => String(url) === 'https://shop.example/'
      ? new Response('<script src="/app.js"></script><script src="https://unpkg.com/axios@0.21.1/dist/axios.min.js"></script>', { headers: { 'content-type': 'text/html' } })
      : new Response(String(url).includes('app.js') ? '/*! jQuery v3.4.1 */' : 'x', { headers: { 'content-type': 'text/javascript' } })));
    await runScriptFilesJob({ DB: db }, t0, 50);
    expect((await listLibraries(db, site)).libraries.map((l) => `${l.package} ${l.version} ${l.certainty} ${l.source}`)).toEqual(['axios 0.21.1 certain url', 'jquery 3.4.1 likely banner']);
    // A page that cannot be read changes nothing.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await runScriptFilesJob({ DB: db }, t0 + DAY, 50);
    expect((await listLibraries(db, site)).libraries).toHaveLength(2);
  });
});

describe('advisories', () => {
  it('orders versions and finds the fix for the range in use', () => {
    expect(['3.0.0', '3.0.0-rc.2', '3.0.0-rc.10', '2.10.0', '2.9.0'].sort(compareSemver)).toEqual(['2.9.0', '2.10.0', '3.0.0-rc.2', '3.0.0-rc.10', '3.0.0']);
    const affected = [{ package: 'x', ranges: /** @type {[string, string | null][]} */ ([['0', '1.5.0'], ['2.0.0', '2.3.1'], ['3.0.0', null]]) }];
    expect(['1.0.0', '2.1.0', '3.1.0'].map((v) => fixedVersion(affected, 'x', v))).toEqual(['1.5.0', '2.3.1', null]);
    expect(fixedVersion(affected, 'y', '1.0.0')).toBeNull();
  });

  it('reads malicious packages, missing fields and long texts', () => {
    expect(parseAdvisory({ id: 'MAL-2024-1' })).toEqual({ id: 'MAL-2024-1', modified: '', severity: 'critical', summary: '', cve: null, affected: [], withdrawn: false });
    const a = parseAdvisory({ id: 'GHSA-x', details: 'a '.repeat(300), affected: [{ package: { ecosystem: 'npm', name: 'X' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { last_affected: '1.0.0' }, { introduced: '2.0.0' }, { fixed: '2.1.0' }] }, { type: 'GIT' }] }, { package: { ecosystem: 'PyPI', name: 'x' } }] });
    expect(a.summary).toHaveLength(200);
    expect(a.severity).toBeNull();
    expect(a.affected).toEqual([{ package: 'x', ranges: [['0', null], ['2.0.0', '2.1.0']] }]);
  });

  it('writes the alert in both languages', () => {
    const libraries = [
      { name: 'jquery', version: '3.4.1', certainty: 'likely', severity: 'high', fixed: '3.5.0', ids: ['CVE-1'], count: 1 },
      { name: 'vue', version: '2.0.0', certainty: 'certain', severity: null, fixed: null, ids: ['a', 'b', 'c'], count: 5 },
    ];
    const en = renderAlert('vulnerable_library', /** @type {any} */ ({ site_name: 'Shop', libraries, more: 2 }), 'en').text;
    expect(en).toContain('- jquery 3.4.1 (likely version): high, CVE-1; fixed in 3.5.0');
    expect(en).toContain('- vue 2.0.0: severity not given, a, b, c and 2 more; no version named that fixes all of them');
    expect(en).toContain('and 2 more libraries');
    expect(renderAlert('vulnerable_library', /** @type {any} */ ({ site_name: 'Shop', libraries }), 'tr').text).toContain('düzeltilmiş sürüm: 3.5.0');
  });
});
