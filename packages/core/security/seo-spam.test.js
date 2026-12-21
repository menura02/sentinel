import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../../../test/d1.js';
import { check, CRAWLER_UA, externalLinkDomains, hiddenLinkDomains, parseKeywords, similarity, visibleText, words } from './seo-spam.js';
import { runSeoSpamJob } from '../daily.js';
import { renderAlert } from '../alerts/messages.js';
import { getSpamKeywords, setSpamKeywords, validateSpamKeywords } from '../settings.js';

const DAY = 864e5;
const t0 = Date.UTC(2026, 3, 1);
const ARTICLE = Array.from({ length: 60 }, (_, i) => `kelime${i}`).join(' ');
const page = (body) => `<!doctype html><html><head><title>Mağaza</title><style>p{color:red}</style></head><body><p>${body}</p><a href="https://twitter.com/shop">tw</a></body></html>`;

/**
 * @param {{ browser?: string | number, crawler?: string | number, browserUrl?: string, crawlerUrl?: string }} pages
 */
function server(pages) {
  return vi.fn(async (url, init) => {
    const crawler = init.headers['User-Agent'] === CRAWLER_UA;
    const body = crawler ? pages.crawler : pages.browser;
    if (body instanceof Error) throw body;
    if (typeof body === 'number') return new Response('', { status: body });
    const response = new Response(body, { headers: { 'Content-Type': 'text/html' } });
    Object.defineProperty(response, 'url', { value: (crawler ? pages.crawlerUrl : pages.browserUrl) ?? url });
    return response;
  });
}

describe('text helpers', () => {
  it('extracts visible text without scripts, styles and tags', () => {
    expect(visibleText('<script>var x="casino"</script><b>Deneme  BONUSU</b><!-- casino -->&nbsp;x')).toBe('deneme bonusu x');
  });
  it('compares word sets', () => {
    expect(similarity(words('alpha beta gamma'), words('alpha beta gamma'))).toBe(1);
    expect(similarity(words('alpha beta'), words('gamma delta'))).toBe(0);
  });
  it('finds external and hidden link domains', () => {
    const html = '<a href="https://www.shop.example/a">in</a><a href="https://BET.example.net/x">out</a><div style="position:absolute; left:-9999px"><a href="https://casino.example.org/">c</a></div><span style="display:none">x</span>';
    expect([...externalLinkDomains(html, 'shop.example')]).toEqual(['example.net', 'example.org']);
    expect([...hiddenLinkDomains(html, 'shop.example')]).toEqual(['example.org']);
    expect([...hiddenLinkDomains('<a style="display: none" href="https://spam.example.com/">x</a>', 'shop.example')]).toEqual(['example.com']);
  });
  it('parses the keyword list', () => {
    expect(parseKeywords(' Deneme Bonusu \n\n# comment\ncasino\ncasino')).toEqual(['deneme bonusu', 'casino']);
  });
});

describe('seo spam check', () => {
  it('finds nothing on a normal page', async () => {
    vi.stubGlobal('fetch', server({ browser: page(ARTICLE), crawler: page(ARTICLE) }));
    expect(await check({ url: 'https://www.shop.example/' }, {}, { keywords: ['deneme bonusu'] })).toEqual({ ok: true, metrics: { checked: true, similarity: 1, requests: 2 }, findings: [] });
  });

  it('detects a page shown only to search engines', async () => {
    const spam = '<p>Deneme bonusu veren siteler</p>' + ['bet1.example', 'bet2.example', 'bet3.example'].map((d) => `<a href="https://${d}/">x</a>`).join('');
    vi.stubGlobal('fetch', server({ browser: page(ARTICLE), crawler: page(spam) }));
    const result = await check({ url: 'https://www.shop.example/' }, {}, { keywords: ['deneme bonusu', 'viagra'] });
    expect(result.ok).toBe(false);
    expect(result.findings.map((f) => [f.subject, f.detail])).toEqual([
      ['cloaking', ['bet1.example', 'bet2.example', 'bet3.example']],
      ['spam_keywords', ['deneme bonusu']],
    ]);
  });

  it('detects a redirect to another domain', async () => {
    vi.stubGlobal('fetch', server({ browser: page(ARTICLE), crawler: page(ARTICLE), crawlerUrl: 'https://casino.example.net/landing' }));
    const { findings } = await check({ url: 'https://shop.example/' });
    expect(findings.map((f) => [f.subject, f.detail])).toEqual([['redirect', ['example.net']]]);
  });

  it('does not judge when a fetch fails', async () => {
    vi.stubGlobal('fetch', server({ browser: page(ARTICLE), crawler: 503 }));
    expect((await check({ url: 'https://shop.example/' })).metrics.checked).toBe(false);
  });
});

describe('runSeoSpamJob', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let id;
  beforeEach(() => {
    db = createTestD1();
    id = Number(db.raw.prepare("INSERT INTO sites (name, url, created_at, updated_at) VALUES ('Shop', 'https://shop.example/', 0, 0)").run().lastInsertRowid);
    db.raw.prepare('INSERT INTO site_state (site_id, updated_at) VALUES (?, 0)').run(id);
  });
  const open = () => db.raw.prepare("SELECT subject FROM findings WHERE kind = 'seo_spam' AND resolved_at IS NULL ORDER BY subject").all().map((r) => r.subject);

  it('uses the stored keyword list, alerts once and resolves when clean', async () => {
    vi.stubGlobal('fetch', server({ browser: page(`${ARTICLE} kaçak bahis`), crawler: page(`${ARTICLE} kaçak bahis`) }));
    const { alerts } = await runSeoSpamJob({ DB: db }, t0, 12);
    expect(alerts).toEqual([{ dedupKey: `seo_spam:${id}:${t0}`, type: 'seo_spam', siteId: id, payload: { reasons: [{ code: 'spam_keywords', detail: ['kaçak bahis'] }] } }]);
    expect(open()).toEqual(['spam_keywords']);
    expect((await runSeoSpamJob({ DB: db }, t0 + DAY, 12)).alerts).toEqual([]);

    // a failed fetch keeps the finding
    vi.stubGlobal('fetch', server({ browser: 500, crawler: 500 }));
    await runSeoSpamJob({ DB: db }, t0 + 2 * DAY, 12);
    expect(open()).toEqual(['spam_keywords']);

    vi.stubGlobal('fetch', server({ browser: page(ARTICLE), crawler: page(ARTICLE) }));
    expect((await runSeoSpamJob({ DB: db }, t0 + 3 * DAY, 12)).alerts).toMatchObject([{ type: 'resolved', payload: { items: [{ kind: 'seo_spam', subject: 'spam_keywords' }] } }]);
    expect(open()).toEqual([]);
  });

  it('respects an edited keyword list and the budget', async () => {
    await setSpamKeywords(db, ['ourword']);
    expect(await getSpamKeywords(db)).toEqual(['ourword']);
    vi.stubGlobal('fetch', server({ browser: page(`${ARTICLE} kaçak bahis`), crawler: page(`${ARTICLE} kaçak bahis`) }));
    expect(await runSeoSpamJob({ DB: db }, t0, 11)).toEqual({ requests: 0, alerts: [] });
    expect((await runSeoSpamJob({ DB: db }, t0, 12)).alerts).toEqual([]);
  });

  it('ships a default list with Turkish betting phrases', async () => {
    const list = await getSpamKeywords(db);
    expect(list).toContain('deneme bonusu');
    expect(list).toContain('kaçak bahis');
  });
});

describe('keyword setting validation', () => {
  it('limits size', () => {
    expect(validateSpamKeywords('a\nb')).toEqual({ ok: true, value: ['a', 'b'] });
    expect(validateSpamKeywords(42).ok).toBe(false);
    expect(validateSpamKeywords('x'.repeat(101)).ok).toBe(false);
  });
});

describe('seo_spam message', () => {
  it('explains each reason in both languages', () => {
    const payload = { site_name: 'Shop', reasons: [{ code: 'cloaking', detail: ['bet.example'] }, { code: 'spam_keywords', detail: ['deneme bonusu'] }] };
    expect(renderAlert('seo_spam', payload, 'tr').text).toContain('Arama motoruna ziyaretçiden farklı sayfa gösteriliyor: bet.example');
    expect(renderAlert('seo_spam', payload, 'en').text).toContain('Spam keywords: deneme bonusu');
  });
});
