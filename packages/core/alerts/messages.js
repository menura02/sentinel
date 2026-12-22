/**
 * Alert message texts in Turkish and English. Alerts are sent in the language set
 * in settings.language. Messages are plain text: site names and URLs are never
 * interpreted as markup by Telegram or email clients.
 */

import { LIST_NAMES } from '../security/dnsbl.js';

/** @typedef {'tr' | 'en'} Language */

/**
 * @typedef {object} AlertPayload
 * @property {string} site_name
 * @property {string} site_url
 * @property {string | null} [cause]       short error code, e.g. http_503, timeout, network
 * @property {number} [opened_at]          epoch ms
 * @property {number} [closed_at]          epoch ms
 * @property {number} [reminder_count]
 * @property {'missing' | 'error_word'} [reason]
 * @property {number} [response_ms]
 * @property {number} [threshold_ms]
 * @property {number} [count]
 * @property {string} [header]
 * @property {string} [domain]
 * @property {string} [cookie]
 * @property {string[]} [missing]
 * @property {string} [heartbeat_name]
 * @property {number} [interval_min]
 * @property {number | null} [since_ms]
 * @property {number} [days_left]
 */

const CAUSES = {
  tr: { timeout: 'zaman aşımı', network: 'bağlantı hatası', connect_failed: 'bağlantı kurulamadı', blocked: 'Cloudflare bu adrese bağlanmaya izin vermiyor', missing_secret: 'kimlik bilgisi sırrı tanımlı değil', invalid_json: 'yanıt geçerli JSON değil', blocked_address: 'site bir iç ağ adresine yönleniyor', private_address: 'alan adı bir iç ağ adresini gösteriyor', too_many_redirects: 'çok fazla yönlendirme', bad_redirect: 'geçersiz yönlendirme', assertion: 'yanıt doğrulaması başarısız' },
  en: { timeout: 'timeout', network: 'connection error', connect_failed: 'connection failed', blocked: 'Cloudflare does not allow connections to this address', missing_secret: 'the credential secret is not set', invalid_json: 'the response is not valid JSON', blocked_address: 'the site leads to a private network address', private_address: 'the domain points to a private network address', too_many_redirects: 'too many redirects', bad_redirect: 'invalid redirect', assertion: 'a response assertion failed' },
};

const TEXT = {
  tr: {
    down: (p) => [`🔴 ÇÖKTÜ: ${p.site_name}`, p.site_url, `Neden: ${cause('tr', p.cause)}`, secondLocation('tr', p.second_location)],
    recovered: (p) => [`🟢 DÜZELDİ: ${p.site_name}`, p.site_url, `Kesinti süresi: ${duration('tr', p.closed_at - p.opened_at)}`],
    still_down: (p) => [`🔴 HÂLÂ ÇÖKÜK: ${p.site_name}`, p.site_url, `${duration('tr', p.closed_at - p.opened_at)} süredir erişilemiyor.`],
    keyword: (p) => [
      `🟠 ANAHTAR KELİME: ${p.site_name}`,
      p.site_url,
      p.reason === 'error_word' ? 'Sayfada hata kelimesi görüldü.' : 'Beklenen kelime sayfada yok.',
    ],
    slow: (p) => [`🟠 YAVAŞ YANIT: ${p.site_name}`, p.site_url, `Son yanıt ${p.response_ms} ms sürdü. Üst üste ${p.count} kontrol ${p.threshold_ms} ms sınırını aştı.`],
    header_lost: (p) => [`🟠 GÜVENLİK BAŞLIĞI KAYBOLDU: ${p.site_name}`, p.site_url, `Başlık: ${p.header}`],
    ssl_expiring: (p) => [
      `🟠 SSL SERTİFİKASI BİTİYOR: ${p.site_name}`,
      p.site_url,
      p.days_left < 0 ? 'Sertifikanın süresi doldu.' : p.days_left === 0 ? 'Sertifika bugün bitiyor.' : `Sertifika ${p.days_left} gün içinde bitiyor.`,
    ],
    heartbeat_late: (p) => [
      `⏰ HEARTBEAT GECİKTİ: ${p.heartbeat_name}`,
      p.since_ms == null ? 'Henüz hiç ping gelmedi.' : `Son ping ${duration('tr', p.since_ms)} önce geldi.`,
      `Beklenen sıklık: ${duration('tr', p.interval_min * 60_000)}`,
    ],
    heartbeat_failed: (p) => [`🔴 HEARTBEAT HATA BİLDİRDİ: ${p.heartbeat_name}`, 'Görev /fail adresine ping gönderdi.'],
    heartbeat_back: (p) => [`🟢 HEARTBEAT DÜZELDİ: ${p.heartbeat_name}`, 'Gecikmeden sonra yeniden ping geldi.'],
    port_down: (p) => [`🔴 PORT KAPALI: ${p.label}`, `${p.host}:${p.port}`, `Neden: ${cause('tr', p.cause)}`],
    port_up: (p) => [`🟢 PORT AÇILDI: ${p.label}`, `${p.host}:${p.port}`, `Kesinti süresi: ${duration('tr', p.closed_at - p.opened_at)}`],
    weak_cookie: (p) => [`🟠 ZAYIF ÇEREZ: ${p.site_name}`, p.site_url, `Çerez: ${p.cookie}`, `Eksik: ${(p.missing ?? []).join(', ')}`],
    no_https_redirect: (p) => [`🟠 HTTPS YÖNLENDİRMESİ YOK: ${p.site_name}`, p.site_url, 'http:// adresi https:// adresine yönlendirmiyor.'],
    new_script: (p) => [
      `🔴 YENİ SCRIPT ALAN ADI: ${p.site_name}`,
      p.site_url,
      `Alan adı: ${p.domain}`,
      'Bu alan adını sen eklemediysen site ele geçirilmiş olabilir. Panelden onayla ya da incele.',
    ],
    script_changed: (p) => [
      `🔴 SCRIPT İÇERİĞİ DEĞİŞTİ: ${p.site_name}`,
      p.site_url,
      ...(p.files ?? []).map((f) => `- ${f}`),
      p.more ? `ve ${p.more} dosya daha` : null,
      'Uzun süredir aynı kalan bu dosyaların içeriği değişti. Bir güncelleme yapılmadıysa dosyalara zararlı kod eklenmiş olabilir. Panelden onayla ya da incele.',
    ],
    page_changed: (p) => [
      `🔴 SAYFADA YENİ KAYNAK: ${p.site_name}`,
      p.site_url,
      ...(p.items ?? []).map((i) => `- ${pageItem('tr', i)}`),
      p.more ? `ve ${p.more} kaynak daha` : null,
      'Bu değişikliği sen yapmadıysan sayfaya zararlı kod eklenmiş olabilir. Panelden onayla ya da incele.',
    ],
    search_blocked: (p) => [
      `🔴 ARAMA MOTORLARINA KAPALI: ${p.site_name}`,
      p.site_url,
      ...(p.reasons ?? []).map((r) => `- ${SEARCH_REASON.tr[r] ?? r}`),
      'Bu ayar kalırsa site Google sonuçlarından düşebilir. Bilerek yapmadıysan kaldır.',
    ],
    test: () => ['✅ Sentinel test bildirimi', 'Bu kanal çalışıyor.'],
    dns_changed: (p) => [
      `🔴 DNS DEĞİŞTİ: ${p.site_name}`,
      p.host,
      ...(p.changes ?? []).map((c) => `Yeni kayıt: ${c}`),
      'Bu değişikliği sen yapmadıysan alan adın ele geçirilmiş olabilir. Panelden onayla ya da incele.',
    ],
    exposed_file: (p) => [
      `🔴 AÇIK DOSYA: ${p.site_name}`,
      ...(p.paths ?? []).map((path) => `Herkese açık: ${path}`),
      'Bu yola erişimi sunucuda engelle ve dosyanın açığa çıkarmış olabileceği parola ve anahtarları değiştir.',
    ],
    unexpected_cert: (p) => [
      `🟠 BEKLENMEYEN SERTİFİKA: ${p.site_name}`,
      p.domain,
      ...(p.issuers ?? []).map((i) => `Yeni sertifika sağlayıcısı: ${i}`),
      ...(p.subdomains ?? []).map((d) => `Yeni alt alan adı: ${d}`),
      p.more ? `ve ${p.more} alt alan adı daha` : null,
      'Bu sertifikaları sen ya da hizmet sağlayıcın almadıysan inceleyip panelden onayla.',
    ],
    score_dropped: (p) => [
      `🟠 GÜVENLİK NOTU DÜŞTÜ: ${p.site_name}`,
      `${p.from} → ${p.to} (${p.points}/100)`,
      ...(p.issues ?? []).map((i) => `- ${scoreIssue('tr', i)}`),
    ],
    seo_spam: (p) => [
      `🔴 SEO SPAM: ${p.site_name}`,
      ...(p.reasons ?? []).map((r) => `- ${SPAM_REASON.tr[r.code] ?? r.code}${r.detail?.length ? `: ${r.detail.join(', ')}` : ''}`),
      'Site ele geçirilmiş olabilir. Sunucudaki dosyaları ve eklentileri incele, parolaları değiştir.',
    ],
    takeover: (p) => [
      `🔴 ALT ALAN ADI ELE GEÇİRİLEBİLİR: ${p.site_name}`,
      `${p.subdomain} → ${p.cname} (${p.service})`,
      'Bu kayıt artık var olmayan bir hizmeti gösteriyor; başkası bu adı alıp alt alan adında kendi içeriğini yayınlayabilir. Kullanılmıyorsa DNS kaydını sil.',
    ],
    dnsbl: (p) => [
      `🔴 KARA LİSTEDE: ${p.site_name}`,
      ...(p.listings ?? []).map((l) => `- ${l.target}: ${l.list}`),
      'Bu sunucudan giden e-postalar reddedilebilir; sunucu ya da site spam veya zararlı yazılım için kötüye kullanılmış olabilir. Nedeni bulup düzelttikten sonra listenin sitesinden kaldırma iste.',
    ],
    vulnerable_library: (p) => vulnerableLibraries('tr', p),
    outdated_cms: (p) => [
      `🟠 GÜNCEL OLMAYAN CMS: ${p.site_name}`,
      `${p.cms} ${p.version} kullanılıyor, son sürüm ${p.latest}.`,
      'Eski sürümlerdeki bilinen açıklar sık istismar edilir. Yedek alıp güncelle.',
    ],
    lookalike: (p) => [
      `🟠 BENZER ALAN ADI KAYDEDİLDİ: ${p.site_name}`,
      ...(p.domains ?? []).map((d) => `- ${d}`),
      'Bu adlar oltalama (phishing) için kullanılabilir. Kimin aldığını incele; gerekirse kayıt firmasına kötüye kullanım bildirimi yap.',
    ],
    monthly_report: (p) => monthlyReport('tr', p),
    integration: (p) => integrationAlert('tr', p),
    private_address: (p) => [
      `🔴 İÇ AĞ ADRESİ: ${p.site_name}`,
      p.host,
      ...(p.addresses ?? []).map((a) => `Adres: ${a}`),
      'Alan adı bir iç ağ adresini gösteriyor. Düzelene kadar siteye istek gönderilmeyecek. Bu değişikliği sen yapmadıysan DNS ayarlarını kontrol et.',
    ],
    resolved: (p) => resolved('tr', p),
  },
  en: {
    down: (p) => [`🔴 DOWN: ${p.site_name}`, p.site_url, `Cause: ${cause('en', p.cause)}`, secondLocation('en', p.second_location)],
    recovered: (p) => [`🟢 RECOVERED: ${p.site_name}`, p.site_url, `Downtime: ${duration('en', p.closed_at - p.opened_at)}`],
    still_down: (p) => [`🔴 STILL DOWN: ${p.site_name}`, p.site_url, `Unreachable for ${duration('en', p.closed_at - p.opened_at)}.`],
    keyword: (p) => [
      `🟠 KEYWORD: ${p.site_name}`,
      p.site_url,
      p.reason === 'error_word' ? 'An error word appeared on the page.' : 'The expected word is missing from the page.',
    ],
    slow: (p) => [`🟠 SLOW RESPONSE: ${p.site_name}`, p.site_url, `The last answer took ${p.response_ms} ms. Checks in a row over the ${p.threshold_ms} ms limit: ${p.count}.`],
    header_lost: (p) => [`🟠 SECURITY HEADER LOST: ${p.site_name}`, p.site_url, `Header: ${p.header}`],
    ssl_expiring: (p) => [
      `🟠 SSL CERTIFICATE EXPIRING: ${p.site_name}`,
      p.site_url,
      p.days_left < 0 ? 'The certificate has expired.' : p.days_left === 0 ? 'The certificate expires today.' : `The certificate expires in ${p.days_left} days.`,
    ],
    heartbeat_late: (p) => [
      `⏰ HEARTBEAT LATE: ${p.heartbeat_name}`,
      p.since_ms == null ? 'No ping has arrived yet.' : `Last ping ${duration('en', p.since_ms)} ago.`,
      `Expected every ${duration('en', p.interval_min * 60_000)}`,
    ],
    heartbeat_failed: (p) => [`🔴 HEARTBEAT REPORTED FAILURE: ${p.heartbeat_name}`, 'The job pinged its /fail address.'],
    heartbeat_back: (p) => [`🟢 HEARTBEAT BACK: ${p.heartbeat_name}`, 'Pings arrive again after the delay.'],
    port_down: (p) => [`🔴 PORT DOWN: ${p.label}`, `${p.host}:${p.port}`, `Cause: ${cause('en', p.cause)}`],
    port_up: (p) => [`🟢 PORT BACK: ${p.label}`, `${p.host}:${p.port}`, `Downtime: ${duration('en', p.closed_at - p.opened_at)}`],
    weak_cookie: (p) => [`🟠 WEAK COOKIE: ${p.site_name}`, p.site_url, `Cookie: ${p.cookie}`, `Missing: ${(p.missing ?? []).join(', ')}`],
    no_https_redirect: (p) => [`🟠 NO HTTPS REDIRECT: ${p.site_name}`, p.site_url, 'The http:// address does not redirect to https://.'],
    new_script: (p) => [
      `🔴 NEW SCRIPT DOMAIN: ${p.site_name}`,
      p.site_url,
      `Domain: ${p.domain}`,
      'If you did not add this domain, the site may be compromised. Approve or review it in the dashboard.',
    ],
    script_changed: (p) => [
      `🔴 SCRIPT CONTENT CHANGED: ${p.site_name}`,
      p.site_url,
      ...(p.files ?? []).map((f) => `- ${f}`),
      p.more ? `and ${p.more} more` : null,
      'These files had stayed the same for a while and now have different content. If nothing was updated, malicious code may have been added. Approve or review them in the dashboard.',
    ],
    page_changed: (p) => [
      `🔴 NEW ON THE PAGE: ${p.site_name}`,
      p.site_url,
      ...(p.items ?? []).map((i) => `- ${pageItem('en', i)}`),
      p.more ? `and ${p.more} more` : null,
      'If you did not make this change, malicious code may have been added to the page. Approve or review it in the dashboard.',
    ],
    search_blocked: (p) => [
      `🔴 HIDDEN FROM SEARCH ENGINES: ${p.site_name}`,
      p.site_url,
      ...(p.reasons ?? []).map((r) => `- ${SEARCH_REASON.en[r] ?? r}`),
      'If this stays, the site can drop out of Google results. Remove it unless it is intended.',
    ],
    test: () => ['✅ Sentinel test notification', 'This channel works.'],
    dns_changed: (p) => [
      `🔴 DNS CHANGED: ${p.site_name}`,
      p.host,
      ...(p.changes ?? []).map((c) => `New record: ${c}`),
      'If you did not make this change, the domain may have been hijacked. Approve or review it in the dashboard.',
    ],
    exposed_file: (p) => [
      `🔴 EXPOSED FILE: ${p.site_name}`,
      ...(p.paths ?? []).map((path) => `Publicly reachable: ${path}`),
      'Block access to this path on the server and rotate any passwords or keys the file may have exposed.',
    ],
    unexpected_cert: (p) => [
      `🟠 UNEXPECTED CERTIFICATE: ${p.site_name}`,
      p.domain,
      ...(p.issuers ?? []).map((i) => `New certificate issuer: ${i}`),
      ...(p.subdomains ?? []).map((d) => `New subdomain: ${d}`),
      p.more ? `and ${p.more} more subdomains` : null,
      'If you or your provider did not request these certificates, review them and approve them in the dashboard.',
    ],
    score_dropped: (p) => [
      `🟠 SECURITY GRADE DROPPED: ${p.site_name}`,
      `${p.from} → ${p.to} (${p.points}/100)`,
      ...(p.issues ?? []).map((i) => `- ${scoreIssue('en', i)}`),
    ],
    seo_spam: (p) => [
      `🔴 SEO SPAM: ${p.site_name}`,
      ...(p.reasons ?? []).map((r) => `- ${SPAM_REASON.en[r.code] ?? r.code}${r.detail?.length ? `: ${r.detail.join(', ')}` : ''}`),
      'The site may have been hacked. Review the files and plugins on the server and change passwords.',
    ],
    takeover: (p) => [
      `🔴 SUBDOMAIN TAKEOVER RISK: ${p.site_name}`,
      `${p.subdomain} → ${p.cname} (${p.service})`,
      'This record points to a service that no longer exists; anyone can claim it and publish their own content on the subdomain. Delete the DNS record if it is not in use.',
    ],
    dnsbl: (p) => [
      `🔴 BLOCKLISTED: ${p.site_name}`,
      ...(p.listings ?? []).map((l) => `- ${l.target}: ${l.list}`),
      'Mail sent from this server may be rejected, and the server or site may have been abused for spam or malware. Find and fix the cause, then ask the list to remove the entry on its website.',
    ],
    vulnerable_library: (p) => vulnerableLibraries('en', p),
    outdated_cms: (p) => [
      `🟠 OUTDATED CMS: ${p.site_name}`,
      `${p.cms} ${p.version} is in use; the latest release is ${p.latest}.`,
      'Known flaws in old releases are widely exploited. Take a backup and update.',
    ],
    lookalike: (p) => [
      `🟠 LOOKALIKE DOMAIN REGISTERED: ${p.site_name}`,
      ...(p.domains ?? []).map((d) => `- ${d}`),
      'Names like these are used for phishing. Find out who registered them and report abuse to the registrar if needed.',
    ],
    monthly_report: (p) => monthlyReport('en', p),
    integration: (p) => integrationAlert('en', p),
    private_address: (p) => [
      `🔴 PRIVATE ADDRESS: ${p.site_name}`,
      p.host,
      ...(p.addresses ?? []).map((a) => `Address: ${a}`),
      'The domain points to a private network address. No request is sent to the site until this is fixed. If you did not make this change, check your DNS settings.',
    ],
    resolved: (p) => resolved('en', p),
  },
};

const SUBJECTS = {
  tr: {
    down: 'Çöktü', recovered: 'Düzeldi', still_down: 'Hâlâ çökük', keyword: 'Anahtar kelime', slow: 'Yavaş yanıt',
    header_lost: 'Güvenlik başlığı kayboldu', new_script: 'Yeni script alan adı', script_changed: 'Script içeriği değişti', page_changed: 'Sayfada yeni kaynak', search_blocked: 'Arama motorlarına kapalı', weak_cookie: 'Zayıf çerez',
    no_https_redirect: 'HTTPS yönlendirmesi yok', ssl_expiring: 'SSL sertifikası bitiyor', heartbeat_late: 'Heartbeat gecikti', heartbeat_failed: 'Heartbeat hata bildirdi',
    heartbeat_back: 'Heartbeat düzeldi', port_down: 'Port kapalı', port_up: 'Port açıldı', test: 'Test bildirimi', monthly_report: 'Aylık rapor', dns_changed: 'DNS değişti', exposed_file: 'Açık dosya', unexpected_cert: 'Beklenmeyen sertifika', score_dropped: 'Güvenlik notu düştü', seo_spam: 'SEO spam', takeover: 'Alt alan adı ele geçirme riski', dnsbl: 'Kara listede', outdated_cms: 'Güncel olmayan CMS', lookalike: 'Benzer alan adı', integration: 'Entegrasyon uyarısı', private_address: 'İç ağ adresi', vulnerable_library: 'Açık bulunan JavaScript kütüphanesi', resolved: 'Çözüldü',
  },
  en: {
    down: 'Down', recovered: 'Recovered', still_down: 'Still down', keyword: 'Keyword', slow: 'Slow response',
    header_lost: 'Security header lost', new_script: 'New script domain', script_changed: 'Script content changed', page_changed: 'New on the page', search_blocked: 'Hidden from search engines', weak_cookie: 'Weak cookie',
    no_https_redirect: 'No HTTPS redirect', ssl_expiring: 'SSL certificate expiring', heartbeat_late: 'Heartbeat late', heartbeat_failed: 'Heartbeat failed',
    heartbeat_back: 'Heartbeat back', port_down: 'Port down', port_up: 'Port back', test: 'Test notification', monthly_report: 'Monthly report', dns_changed: 'DNS changed', exposed_file: 'Exposed file', unexpected_cert: 'Unexpected certificate', score_dropped: 'Security grade dropped', seo_spam: 'SEO spam', takeover: 'Subdomain takeover risk', dnsbl: 'Blocklisted', outdated_cms: 'Outdated CMS', lookalike: 'Lookalike domain', integration: 'Integration alert', private_address: 'Private address', vulnerable_library: 'Vulnerable JavaScript library', resolved: 'Resolved',
  },
};

/**
 * @param {string | null | undefined} language
 * @returns {Language}
 */
export function normalizeLanguage(language) {
  return language === 'en' ? 'en' : 'tr';
}

/**
 * Builds the message for an alert.
 * @param {keyof typeof SUBJECTS.en} type
 * @param {AlertPayload | Record<string, never>} payload
 * @param {string | null | undefined} language
 * @returns {{ subject: string, text: string }}
 */
export function renderAlert(type, payload, language) {
  const lang = normalizeLanguage(language);
  const lines = TEXT[lang][type](/** @type {any} */ (payload)).filter((line) => line != null);
  const label = 'heartbeat_name' in payload && payload.heartbeat_name
    ? payload.heartbeat_name
    : 'label' in payload && payload.label
      ? payload.label
      : 'site_name' in payload ? payload.site_name : '';
  const name = label ? ` ${label}` : '';
  if (type === 'monthly_report' && 'month' in payload) {
    return { subject: `[Sentinel] ${SUBJECTS[lang][type]} ${payload.month}:${name}`, text: lines.join('\n') };
  }
  return { subject: `[Sentinel] ${SUBJECTS[lang][type]}:${name}`.replace(/:$/, ''), text: lines.join('\n') };
}

/**
 * The line about the second-location confirmation of a down alert, or null.
 * @param {Language} lang
 * @param {{ verdict: string, where?: string[] } | null | undefined} s
 */
function secondLocation(lang, s) {
  if (!s) return null;
  const where = (s.where ?? []).join('; ');
  if (s.verdict === 'down') {
    return lang === 'tr' ? `Başka konumdan da erişilemedi${where ? `: ${where}` : ''}.` : `Also unreachable from elsewhere${where ? `: ${where}` : ''}.`;
  }
  return lang === 'tr' ? 'İkinci konumdan doğrulama yapılamadı.' : 'Could not confirm from a second location.';
}

/**
 * @param {Language} lang
 * @param {string | null | undefined} code
 */
function cause(lang, code) {
  if (!code) return '?';
  if (code.startsWith('http_')) return `HTTP ${code.slice(5)}`;
  if (code.startsWith('assertion:')) return `${CAUSES[lang].assertion} (${code.slice(10)})`;
  return CAUSES[lang][code] ?? code;
}

/**
 * Formats a duration as minutes, hours and days.
 * @param {Language} lang
 * @param {number} ms
 */
export function duration(lang, ms) {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  const units = lang === 'tr' ? ['g', 'sa', 'dk'] : ['d', 'h', 'min'];
  const parts = [];
  if (d) parts.push(`${d} ${units[0]}`);
  if (h) parts.push(`${h} ${units[1]}`);
  if (m || parts.length === 0) parts.push(`${m} ${units[2]}`);
  return parts.join(' ');
}

const REPORT = {
  tr: {
    title: (p) => `📊 Aylık rapor: ${p.site_name} (${p.month})`,
    availability: 'ERİŞİLEBİLİRLİK',
    uptime: (v) => `Çalışma oranı: ${v == null ? '—' : `%${v.toLocaleString('tr-TR')}`}`,
    downtime: (d) => `Toplam kesinti: ${d}`,
    incidents: (n, down) => `Olay sayısı: ${n} (${down} kesinti)`,
    response: (avg, p95) => `Yanıt süresi: ortalama ${avg ?? '—'} ms, p95 ${p95 ?? '—'} ms`,
    noDowntime: 'Bu ay kesinti olmadı.',
    outages: 'Kesintiler:',
    outage: (when, d, c) => `- ${when}, ${d}${c ? ` (${c})` : ''}`,
    security: 'GÜVENLİK',
    grade: (g, pts) => `Güvenlik notu: ${g} (${pts}/100)`,
    headers: (n) => `Güvenlik başlıkları: ${n}/6`,
    https: (ok) => `HTTP'den HTTPS'e yönlendirme: ${ok ? 'var' : 'yok'}`,
    ssl: (days) => (days < 0 ? 'SSL sertifikası: süresi dolmuş' : `SSL sertifikası: ${days} gün kaldı`),
    cookies: (n) => (n ? `Zayıf çerez: ${n}` : 'Çerezler: sorun yok'),
    leaks: (n) => (n ? `Sürüm bilgisi sızdıran başlık: ${n}` : 'Sürüm sızıntısı: yok'),
    links: (n) => (n ? `Kırık link: ${n}` : 'Kırık link: yok'),
    scripts: (n) => `İnceleme bekleyen script alan adı: ${n}`,
    footer: 'Bu rapor Sentinel tarafından otomatik gönderildi.',
    locale: 'tr-TR',
  },
  en: {
    title: (p) => `📊 Monthly report: ${p.site_name} (${p.month})`,
    availability: 'AVAILABILITY',
    uptime: (v) => `Uptime: ${v == null ? '—' : `${v.toLocaleString('en-US')}%`}`,
    downtime: (d) => `Total downtime: ${d}`,
    incidents: (n, down) => `Incidents: ${n} (${down} outages)`,
    response: (avg, p95) => `Response time: average ${avg ?? '—'} ms, p95 ${p95 ?? '—'} ms`,
    noDowntime: 'No downtime this month.',
    outages: 'Outages:',
    outage: (when, d, c) => `- ${when}, ${d}${c ? ` (${c})` : ''}`,
    security: 'SECURITY',
    grade: (g, pts) => `Security grade: ${g} (${pts}/100)`,
    headers: (n) => `Security headers: ${n}/6`,
    https: (ok) => `HTTP to HTTPS redirect: ${ok ? 'yes' : 'no'}`,
    ssl: (days) => (days < 0 ? 'SSL certificate: expired' : `SSL certificate: ${days} days left`),
    cookies: (n) => (n ? `Weak cookies: ${n}` : 'Cookies: no issues'),
    leaks: (n) => (n ? `Headers leaking versions: ${n}` : 'Version leaks: none'),
    links: (n) => (n ? `Broken links: ${n}` : 'Broken links: none'),
    scripts: (n) => `Script domains awaiting review: ${n}`,
    footer: 'This report was sent automatically by Sentinel.',
    locale: 'en-GB',
  },
};

/**
 * @param {Language} lang
 * @param {Record<string, any>} p  payload from reports/monthly.js plus site_name and site_url
 */
function monthlyReport(lang, p) {
  const r = REPORT[lang];
  const s = p.security ?? {};
  const when = (ms) => new Date(ms).toLocaleString(r.locale, { timeZone: 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' UTC';
  const lines = [r.title(p), p.site_url, '', r.availability, r.uptime(p.uptime)];
  if (p.downtime_ms > 0) lines.push(r.downtime(duration(lang, p.downtime_ms)));
  lines.push(r.incidents(p.incidents ?? 0, p.down_incidents ?? 0));
  if (p.checks > 0) lines.push(r.response(p.avg_ms, p.p95_ms));
  if ((p.incident_list ?? []).length === 0) lines.push(r.noDowntime);
  else {
    lines.push(r.outages);
    for (const i of p.incident_list) lines.push(r.outage(when(i.opened_at), duration(lang, i.duration_ms), i.cause ? cause(lang, i.cause) : ''));
  }
  lines.push('', r.security);
  if (s.grade) lines.push(r.grade(s.grade.grade, s.grade.points));
  if (s.headers != null) lines.push(r.headers(s.headers));
  if (s.https_redirect != null) lines.push(r.https(s.https_redirect));
  if (s.ssl_days != null) lines.push(r.ssl(s.ssl_days));
  if (s.weak_cookies != null) lines.push(r.cookies(s.weak_cookies));
  if (s.version_leaks != null) lines.push(r.leaks(s.version_leaks));
  if (s.broken_links != null) lines.push(r.links(s.broken_links));
  if (s.scripts_pending > 0) lines.push(r.scripts(s.scripts_pending));
  lines.push('', r.footer);
  return lines;
}

const INTEGRATION = {
  tr: {
    names: { email_dns: 'E-posta DNS', domain_expiry: 'Alan adı', brevo: 'Brevo', gsc: 'Search Console', hibp: 'Have I Been Pwned', safe_browsing: 'Google Safe Browsing' },
    codes: {
      spf_missing: () => 'SPF kaydı yok. Alan adın adına sahte e-posta gönderilebilir.',
      spf_multiple: () => 'Birden fazla SPF kaydı var. SPF bu durumda geçersiz sayılır.',
      spf_permissive: () => 'SPF kaydı "+all" ile bitiyor: herkes alan adın adına e-posta gönderebilir.',
      dmarc_missing: () => 'DMARC kaydı yok.',
      dmarc_none: () => 'DMARC politikası "none": sahte e-postalar engellenmiyor.',
      dkim_missing: (p) => `DKIM anahtarı bulunamadı (seçici: ${p.selector}).`,
      domain_expiring: (p) => (Number(p.days) < 0 ? 'Alan adının kaydı sona erdi.' : `Alan adının kaydı ${p.days} gün içinde sona eriyor.`),
      credits_low: (p) => `Brevo e-posta kredisi azaldı: ${p.credits} kaldı.`,
      flagged_unsafe: (p) => `Google "${p.site}" sitesini güvenli değil olarak işaretledi (${p.threats}). Ziyaretçiler uyarı görüyor olabilir; site ele geçirilmiş olabilir.`,
      hibp_breach: (p) => `Alan adındaki ${p.count} e-posta adresi "${p.breach}" veri sızıntısında yer alıyor. Bu adreslerin parolalarını değiştirt ve iki adımlı doğrulamayı aç.`,
      brevo_unverified: (p) => `Brevo gönderici alan adı doğrulanmamış: ${p.domain}`,
      brevo_unauthenticated: (p) => `Brevo gönderici alan adının kimlik doğrulaması (DKIM/DMARC) tamamlanmamış: ${p.domain}`,
      brevo_domain_missing: (p) => `Brevo hesabında bu gönderici alan adı yok: ${p.domain}`,
      sitemap_errors: (p) => `Site haritasında ${p.n} hata var: ${p.path}`,
      clicks_drop: (p) => `Google'dan gelen tıklamalar geçen haftaya göre %${p.percent} düştü.`,
      impressions_drop: (p) => `Google'daki gösterimler geçen haftaya göre %${p.percent} düştü.`,
      page_not_indexed: (p) => `Sayfa Google dizininde değil: ${p.url} (${p.coverage})`,
    },
  },
  en: {
    names: { email_dns: 'Email DNS', domain_expiry: 'Domain', brevo: 'Brevo', gsc: 'Search Console', hibp: 'Have I Been Pwned', safe_browsing: 'Google Safe Browsing' },
    codes: {
      spf_missing: () => 'No SPF record. Anyone can send email that claims to be from your domain.',
      spf_multiple: () => 'More than one SPF record. SPF treats this as invalid.',
      spf_permissive: () => 'The SPF record ends in "+all": anyone may send email for your domain.',
      dmarc_missing: () => 'No DMARC record.',
      dmarc_none: () => 'DMARC policy is "none": spoofed email is not blocked.',
      dkim_missing: (p) => `No DKIM key found (selector: ${p.selector}).`,
      domain_expiring: (p) => (Number(p.days) < 0 ? 'The domain registration has expired.' : `The domain registration expires in ${p.days} days.`),
      credits_low: (p) => `Brevo email credits are running low: ${p.credits} left.`,
      flagged_unsafe: (p) => `Google flags "${p.site}" as unsafe (${p.threats}). Visitors may see a warning; the site may have been hacked.`,
      hibp_breach: (p) => `${p.count} email addresses on the domain appear in the "${p.breach}" data breach. Have their passwords changed and turn on two-step verification.`,
      brevo_unverified: (p) => `Brevo sender domain is not verified: ${p.domain}`,
      brevo_unauthenticated: (p) => `Brevo sender domain is not authenticated (DKIM/DMARC): ${p.domain}`,
      brevo_domain_missing: (p) => `This sender domain is not in the Brevo account: ${p.domain}`,
      sitemap_errors: (p) => `The sitemap has ${p.n} errors: ${p.path}`,
      clicks_drop: (p) => `Clicks from Google fell ${p.percent}% against the previous week.`,
      impressions_drop: (p) => `Impressions on Google fell ${p.percent}% against the previous week.`,
      page_not_indexed: (p) => `Page is not indexed by Google: ${p.url} (${p.coverage})`,
    },
  },
};

/**
 * @param {Language} lang
 * @param {Record<string, any>} p  { integration, label, code, params }
 */
function integrationAlert(lang, p) {
  const t = INTEGRATION[lang];
  const name = t.names[p.integration] ?? p.integration;
  const text = t.codes[p.code]?.(p.params ?? {}) ?? p.code;
  return [`🟠 ${name.toLocaleUpperCase(lang === 'tr' ? 'tr-TR' : 'en-US')}: ${p.label || p.site_name}`, text];
}

/**
 * "<ip or domain> <list id>" as "<ip or domain> (<list name>)".
 * @param {string} subject
 */
function dnsblDetail(subject) {
  const [target, list] = String(subject).split(' ');
  return list ? `${target} (${LIST_NAMES[list] ?? list})` : target;
}

const LIBRARY_TEXT = {
  tr: {
    title: (name) => `🔴 AÇIK BULUNAN KÜTÜPHANE: ${name}`,
    severity: { critical: 'kritik', high: 'yüksek', medium: 'orta', low: 'düşük' }, unknown: 'önem derecesi belirtilmemiş',
    likely: ' (olası sürüm)', fixed: (v) => `düzeltilmiş sürüm: ${v}`, noFix: 'tümünü düzelten bir sürüm belirtilmemiş', others: (n) => ` ve ${n} açık daha`,
    more: (n) => `ve ${n} kütüphane daha`,
    advice: 'Kütüphaneyi güncelle ve siteyi dene. "Olası" sürüm dosyanın kendi açıklamasından okundu; önce doğrula. Ayrıntılar sitenin sayfasında. Kaynak: OSV.dev',
  },
  en: {
    title: (name) => `🔴 VULNERABLE LIBRARY: ${name}`,
    severity: { critical: 'critical', high: 'high', medium: 'medium', low: 'low' }, unknown: 'severity not given',
    likely: ' (likely version)', fixed: (v) => `fixed in ${v}`, noFix: 'no version named that fixes all of them', others: (n) => ` and ${n} more`,
    more: (n) => `and ${n} more libraries`,
    advice: 'Update the library and test the site. A "likely" version was read from the file\'s own comment, so confirm it first. Details are on the site\'s page. Source: OSV.dev',
  },
};

/**
 * @param {Language} lang
 * @param {Record<string, any>} p  { site_name, libraries, more }
 */
function vulnerableLibraries(lang, p) {
  const t = LIBRARY_TEXT[lang];
  return [
    t.title(p.site_name),
    ...(p.libraries ?? []).map((l) => {
      const ids = (l.ids ?? []).join(', ') + (l.count > (l.ids ?? []).length ? t.others(l.count - l.ids.length) : '');
      return `- ${l.name} ${l.version}${l.certainty === 'likely' ? t.likely : ''}: ${t.severity[l.severity] ?? t.unknown}, ${ids}; ${l.fixed ? t.fixed(l.fixed) : t.noFix}`;
    }),
    ...(p.more > 0 ? [t.more(p.more)] : []),
    t.advice,
  ];
}

const SCORE_ISSUES = {
  tr: {
    exposed_file: (d) => `Herkese açık dosya: ${d}`,
    takeover: (d) => `Ele geçirilebilir alt alan adı: ${d}`,
    dnsbl: (d) => `Kara listede: ${dnsblDetail(d)}`,
    seo_spam: (d) => `SEO spam: ${SPAM_REASON.tr[d] ?? d}`,
    flagged_unsafe: () => 'Güvenli olmayan site olarak işaretli',
    script_pending: (d) => `Onaylanmamış script alan adı: ${d}`,
    script_changed: (d) => `İçeriği değişen, onaylanmamış script: ${d}`,
    no_https_redirect: () => "HTTP'den HTTPS'e yönlendirme yok",
    header_missing: (d) => `Eksik başlık: ${d}`,
    vulnerable_library: (d) => `Bilinen açığı olan kütüphane: ${d}`,
    outdated_cms: (d) => `Güncel olmayan CMS: ${d}`,
    cert_pending: (d) => `Onaylanmamış sertifika sağlayıcısı: ${d}`,
    weak_cookie: (d) => `Zayıf çerez: ${d}`,
    version_leak: (d) => `Sürüm bilgisi sızdıran başlık: ${d}`,
    dmarc_weak: () => 'DMARC politikası zayıf ya da yok',
    resource_pending: (d) => `Onay bekleyen sayfa kaynağı: ${d}`,
    cert_invalid: () => 'SSL sertifikası geçersiz',
    cert_expiring: (d) => `SSL sertifikasının bitmesine kalan gün: ${d}`,
    hsts_weak: (d) => `HSTS süresi kısa (gün): ${d}`,
    csp_weak: (d) => `Content-Security-Policy her scripte izin veriyor: ${d}`,
    csp_no_script_src: () => 'Content-Security-Policy scriptleri sınırlamıyor',
    xfo_weak: (d) => `X-Frame-Options değeri geçersiz: ${d}`,
    xcto_weak: (d) => `X-Content-Type-Options değeri geçersiz: ${d}`,
    referrer_weak: (d) => `Referrer-Policy zayıf: ${d}`,
    spf_missing: () => 'SPF kaydı yok',
    spf_multiple: () => 'Birden fazla SPF kaydı var',
    spf_permissive: () => 'SPF kaydı herkese izin veriyor',
    dmarc_missing: () => 'DMARC kaydı yok',
    dmarc_none: () => 'DMARC politikası hiçbir şeyi engellemiyor',
    security_txt_missing: () => 'security.txt yok',
    security_txt_expired: () => 'security.txt süresi dolmuş',
  },
  en: {
    exposed_file: (d) => `Publicly reachable file: ${d}`,
    takeover: (d) => `Subdomain open to takeover: ${d}`,
    dnsbl: (d) => `Blocklisted: ${dnsblDetail(d)}`,
    seo_spam: (d) => `SEO spam: ${SPAM_REASON.en[d] ?? d}`,
    flagged_unsafe: () => 'Flagged as unsafe',
    script_pending: (d) => `Unapproved script domains: ${d}`,
    script_changed: (d) => `Changed scripts awaiting review: ${d}`,
    no_https_redirect: () => 'No HTTP to HTTPS redirect',
    header_missing: (d) => `Missing header: ${d}`,
    vulnerable_library: (d) => `Library with known vulnerabilities: ${d}`,
    outdated_cms: (d) => `Outdated CMS: ${d}`,
    cert_pending: (d) => `Unapproved certificate issuers: ${d}`,
    weak_cookie: (d) => `Weak cookies: ${d}`,
    version_leak: (d) => `Headers leaking versions: ${d}`,
    dmarc_weak: () => 'DMARC policy weak or missing',
    resource_pending: (d) => `Page resources awaiting review: ${d}`,
    cert_invalid: () => 'Invalid SSL certificate',
    cert_expiring: (d) => `Days until the SSL certificate expires: ${d}`,
    hsts_weak: (d) => `HSTS lasts too short (days): ${d}`,
    csp_weak: (d) => `Content-Security-Policy lets any script run: ${d}`,
    csp_no_script_src: () => 'Content-Security-Policy does not limit scripts',
    xfo_weak: (d) => `Invalid X-Frame-Options value: ${d}`,
    xcto_weak: (d) => `Invalid X-Content-Type-Options value: ${d}`,
    referrer_weak: (d) => `Weak Referrer-Policy: ${d}`,
    spf_missing: () => 'No SPF record',
    spf_multiple: () => 'More than one SPF record',
    spf_permissive: () => 'The SPF record allows anyone',
    dmarc_missing: () => 'No DMARC record',
    dmarc_none: () => 'The DMARC policy blocks nothing',
    security_txt_missing: () => 'No security.txt',
    security_txt_expired: () => 'security.txt expired',
  },
};

/**
 * @param {Language} lang
 * @param {{ code: string, detail?: string }} issue
 */
export function scoreIssue(lang, issue) {
  const text = SCORE_ISSUES[lang][issue.code];
  return text ? text(issue.detail ?? '') : issue.code;
}

const RESOLVED = {
  tr: {
    title: 'ÇÖZÜLDÜ',
    more: (n) => `ve ${n} sorun daha`,
    kinds: {
      keyword: () => 'Anahtar kelime kuralı yeniden sağlanıyor',
      slow: () => 'Yanıt süresi normale döndü',
      header_lost: (s) => `Güvenlik başlığı geri geldi: ${s}`,
      weak_cookie: (s) => `Çerez artık zayıf değil: ${s}`,
      script_domain: (s) => `Onaylanmamış script alan adı sayfadan kalktı: ${s}`,
      script_changed: (s) => `Script eski içeriğine döndü: ${s}`,
      page_resource: (s) => `Onaylanmamış kaynak sayfadan kalktı ya da eski haline döndü: ${resourceSubject('tr', s)}`,
      no_https_redirect: () => 'HTTPS yönlendirmesi çalışıyor',
      ssl_expiring: () => 'SSL sertifikası yenilendi',
      dns_record: (s) => `Onaylanmamış DNS kaydı kalktı: ${s}`,
      private_address: () => 'Alan adı yeniden internete açık bir adresi gösteriyor',
      exposed_file: (s) => `Dosya artık herkese açık değil: ${s}`,
      seo_spam: (s) => `SEO spam belirtisi kalktı: ${SPAM_REASON.tr[s] ?? s}`,
      takeover: (s) => `Alt alan adı artık ele geçirilemez: ${s}`,
      dnsbl: (s) => `Kara listeden çıktı: ${dnsblDetail(s)}`,
      vulnerable_library: (s) => `Kütüphanenin bu sürümü sayfadan kalktı ya da açık kaydı geri çekildi: ${s}`,
      outdated_cms: (s) => `CMS güncellendi: ${s}`,
      search_blocked: (s) => `Arama motorlarını engelleyen ayar kalktı: ${SEARCH_REASON.tr[s] ?? s}`,
      unsafe: () => 'Google siteyi artık güvenli değil olarak işaretlemiyor',
    },
    problems: {
      spf_missing: 'SPF kaydı eksikliği', spf_multiple: 'birden fazla SPF kaydı', spf_permissive: 'herkese izin veren SPF kaydı', dmarc_missing: 'DMARC kaydı eksikliği',
      dmarc_none: 'engellemeyen DMARC politikası', dkim_missing: 'DKIM anahtarı eksikliği', domain_expiring: 'alan adı süresinin bitmesi', credits_low: 'azalan e-posta kredisi',
      domain_missing: 'Brevo hesabında olmayan gönderici alan adı', unverified: 'doğrulanmamış gönderici alan adı', unauthenticated: 'kimliği doğrulanmamış gönderici alan adı', breach: 'veri sızıntısı',
      sitemap_errors: 'site haritası hataları', clicks_drop: 'tıklama düşüşü', impressions_drop: 'gösterim düşüşü', not_indexed: 'dizine eklenmemiş sayfa',
    },
    integration: (name, problem, detail) => `${name}: ${problem}${detail ? ` (${detail})` : ''} artık görülmüyor`,
  },
  en: {
    title: 'RESOLVED',
    more: (n) => `and ${n} more`,
    kinds: {
      keyword: () => 'The keyword rule passes again',
      slow: () => 'The response time is back to normal',
      header_lost: (s) => `Security header is back: ${s}`,
      weak_cookie: (s) => `Cookie is no longer weak: ${s}`,
      script_domain: (s) => `Unapproved script domain is gone from the page: ${s}`,
      script_changed: (s) => `Script has its previous content again: ${s}`,
      page_resource: (s) => `Unapproved item is gone from the page or as it was before: ${resourceSubject('en', s)}`,
      no_https_redirect: () => 'The HTTPS redirect works',
      ssl_expiring: () => 'The SSL certificate was renewed',
      dns_record: (s) => `Unapproved DNS record is gone: ${s}`,
      private_address: () => 'The domain points to a public address again',
      exposed_file: (s) => `File is no longer public: ${s}`,
      seo_spam: (s) => `Sign of SEO spam is gone: ${SPAM_REASON.en[s] ?? s}`,
      takeover: (s) => `Subdomain can no longer be taken over: ${s}`,
      dnsbl: (s) => `No longer blocklisted: ${dnsblDetail(s)}`,
      vulnerable_library: (s) => `This library version is gone from the page, or its advisory was withdrawn: ${s}`,
      outdated_cms: (s) => `CMS updated: ${s}`,
      search_blocked: (s) => `No longer hidden from search engines: ${SEARCH_REASON.en[s] ?? s}`,
      unsafe: () => 'Google no longer flags the site as unsafe',
    },
    problems: {
      spf_missing: 'missing SPF record', spf_multiple: 'more than one SPF record', spf_permissive: 'SPF record that allows anyone', dmarc_missing: 'missing DMARC record',
      dmarc_none: 'DMARC policy that blocks nothing', dkim_missing: 'missing DKIM key', domain_expiring: 'domain about to expire', credits_low: 'low email credits',
      domain_missing: 'sender domain missing from Brevo', unverified: 'unverified sender domain', unauthenticated: 'unauthenticated sender domain', breach: 'data breach',
      sitemap_errors: 'sitemap errors', clicks_drop: 'drop in clicks', impressions_drop: 'drop in impressions', not_indexed: 'page not indexed',
    },
    integration: (name, problem, detail) => `${name}: no longer seen: ${problem}${detail ? ` (${detail})` : ''}`,
  },
};

/**
 * @param {Language} lang
 * @param {Record<string, any>} p  { items: { kind, subject }[], more, label? }
 */
function resolved(lang, p) {
  const t = RESOLVED[lang];
  const lines = (p.items ?? []).map(({ kind, subject }) => {
    if (kind !== 'integration') return `- ${t.kinds[kind]?.(subject) ?? kind}`;
    // "<integration type>:<problem>" with an optional ":<detail>", which may hold colons itself.
    const [type, code, ...detail] = String(subject).split(':');
    return `- ${t.integration(INTEGRATION[lang].names[type] ?? type, t.problems[code] ?? code, detail.join(':'))}`;
  });
  return [`🟢 ${t.title}: ${p.label || p.site_name}`, p.site_url || null, ...lines, p.more ? t.more(p.more) : null];
}

const RESOURCE_KIND = {
  tr: { script: 'Script', inline_script: 'Satır içi script', iframe: 'Iframe', style: 'Stil dosyası', form: 'Form hedefi', embed: 'Gömülü nesne' },
  en: { script: 'Script', inline_script: 'Inline script', iframe: 'Iframe', style: 'Stylesheet', form: 'Form target', embed: 'Embedded object' },
};

/** @param {Language} lang @param {string} subject  "<kind> <name>" */
function resourceSubject(lang, subject) {
  const [kind, ...name] = subject.split(' ');
  return `${RESOURCE_KIND[lang][kind] ?? kind} ${name.join(' ')}`;
}

/** @param {Language} lang @param {Record<string, any>} i  an item of a page_changed alert */
function pageItem(lang, i) {
  const t = {
    tr: { changed: 'içeriği değişti', host: 'yeni alan adı', nth: (n) => `sayfadaki ${n}. script`, hosts: 'geçen adresler' },
    en: { changed: 'content changed', host: 'new domain', nth: (n) => `script ${n} on the page`, hosts: 'addresses in it' },
  }[lang];
  const notes = [
    i.changed && t.changed,
    i.new_host && t.host,
    i.kind === 'inline_script' && i.position && t.nth(i.position),
    i.hosts && `${t.hosts}: ${i.hosts}`,
  ].filter(Boolean);
  return `${RESOURCE_KIND[lang][i.kind] ?? i.kind}: ${i.label}${notes.length ? ` (${notes.join(', ')})` : ''}`;
}

const SEARCH_REASON = {
  tr: {
    noindex_meta: 'Sayfada "noindex" robots etiketi var',
    noindex_header: 'Sunucu "noindex" içeren X-Robots-Tag başlığı gönderiyor',
    robots_txt: 'robots.txt ana sayfanın taranmasını engelliyor',
  },
  en: {
    noindex_meta: 'The page has a "noindex" robots tag',
    noindex_header: 'The server sends an X-Robots-Tag header with "noindex"',
    robots_txt: 'robots.txt blocks crawling of the homepage',
  },
};

const SPAM_REASON = {
  tr: {
    cloaking: 'Arama motoruna ziyaretçiden farklı sayfa gösteriliyor',
    redirect: 'Sayfa başka bir alan adına yönlendiriyor',
    hidden_links: 'Gizlenmiş dış linkler',
    spam_keywords: 'Spam kelimeleri',
  },
  en: {
    cloaking: 'Search engines see a different page than visitors',
    redirect: 'The page redirects to another domain',
    hidden_links: 'Hidden links to other sites',
    spam_keywords: 'Spam keywords',
  },
};
