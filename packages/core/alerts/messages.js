/**
 * Alert message texts in Turkish and English. Alerts are sent in the language set
 * in settings.language. Messages are plain text: site names and URLs are never
 * interpreted as markup by Telegram or email clients.
 */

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
  tr: { timeout: 'zaman aşımı', network: 'bağlantı hatası' },
  en: { timeout: 'timeout', network: 'connection error' },
};

const TEXT = {
  tr: {
    down: (p) => [`🔴 ÇÖKTÜ: ${p.site_name}`, p.site_url, `Neden: ${cause('tr', p.cause)}`],
    recovered: (p) => [`🟢 DÜZELDİ: ${p.site_name}`, p.site_url, `Kesinti süresi: ${duration('tr', p.closed_at - p.opened_at)}`],
    still_down: (p) => [`🔴 HÂLÂ ÇÖKÜK: ${p.site_name}`, p.site_url, `${duration('tr', p.closed_at - p.opened_at)} süredir erişilemiyor.`],
    keyword: (p) => [
      `🟠 ANAHTAR KELİME: ${p.site_name}`,
      p.site_url,
      p.reason === 'error_word' ? 'Sayfada hata kelimesi görüldü.' : 'Beklenen kelime sayfada yok.',
    ],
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
    weak_cookie: (p) => [`🟠 ZAYIF ÇEREZ: ${p.site_name}`, p.site_url, `Çerez: ${p.cookie}`, `Eksik: ${(p.missing ?? []).join(', ')}`],
    no_https_redirect: (p) => [`🟠 HTTPS YÖNLENDİRMESİ YOK: ${p.site_name}`, p.site_url, 'http:// adresi https:// adresine yönlendirmiyor.'],
    new_script: (p) => [
      `🔴 YENİ SCRIPT ALAN ADI: ${p.site_name}`,
      p.site_url,
      `Alan adı: ${p.domain}`,
      'Bu alan adını sen eklemediysen site ele geçirilmiş olabilir. Panelden onayla ya da incele.',
    ],
    test: () => ['✅ Sentinel test bildirimi', 'Bu kanal çalışıyor.'],
  },
  en: {
    down: (p) => [`🔴 DOWN: ${p.site_name}`, p.site_url, `Cause: ${cause('en', p.cause)}`],
    recovered: (p) => [`🟢 RECOVERED: ${p.site_name}`, p.site_url, `Downtime: ${duration('en', p.closed_at - p.opened_at)}`],
    still_down: (p) => [`🔴 STILL DOWN: ${p.site_name}`, p.site_url, `Unreachable for ${duration('en', p.closed_at - p.opened_at)}.`],
    keyword: (p) => [
      `🟠 KEYWORD: ${p.site_name}`,
      p.site_url,
      p.reason === 'error_word' ? 'An error word appeared on the page.' : 'The expected word is missing from the page.',
    ],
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
    weak_cookie: (p) => [`🟠 WEAK COOKIE: ${p.site_name}`, p.site_url, `Cookie: ${p.cookie}`, `Missing: ${(p.missing ?? []).join(', ')}`],
    no_https_redirect: (p) => [`🟠 NO HTTPS REDIRECT: ${p.site_name}`, p.site_url, 'The http:// address does not redirect to https://.'],
    new_script: (p) => [
      `🔴 NEW SCRIPT DOMAIN: ${p.site_name}`,
      p.site_url,
      `Domain: ${p.domain}`,
      'If you did not add this domain, the site may be compromised. Approve or review it in the dashboard.',
    ],
    test: () => ['✅ Sentinel test notification', 'This channel works.'],
  },
};

const SUBJECTS = {
  tr: {
    down: 'Çöktü', recovered: 'Düzeldi', still_down: 'Hâlâ çökük', keyword: 'Anahtar kelime',
    header_lost: 'Güvenlik başlığı kayboldu', new_script: 'Yeni script alan adı', weak_cookie: 'Zayıf çerez',
    no_https_redirect: 'HTTPS yönlendirmesi yok', ssl_expiring: 'SSL sertifikası bitiyor', heartbeat_late: 'Heartbeat gecikti', heartbeat_failed: 'Heartbeat hata bildirdi',
    heartbeat_back: 'Heartbeat düzeldi', test: 'Test bildirimi',
  },
  en: {
    down: 'Down', recovered: 'Recovered', still_down: 'Still down', keyword: 'Keyword',
    header_lost: 'Security header lost', new_script: 'New script domain', weak_cookie: 'Weak cookie',
    no_https_redirect: 'No HTTPS redirect', ssl_expiring: 'SSL certificate expiring', heartbeat_late: 'Heartbeat late', heartbeat_failed: 'Heartbeat failed',
    heartbeat_back: 'Heartbeat back', test: 'Test notification',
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
  const lines = TEXT[lang][type](/** @type {any} */ (payload));
  const label = 'heartbeat_name' in payload && payload.heartbeat_name ? payload.heartbeat_name : 'site_name' in payload ? payload.site_name : '';
  const name = label ? ` ${label}` : '';
  return { subject: `[Sentinel] ${SUBJECTS[lang][type]}:${name}`.replace(/:$/, ''), text: lines.join('\n') };
}

/**
 * @param {Language} lang
 * @param {string | null | undefined} code
 */
function cause(lang, code) {
  if (!code) return '?';
  if (code.startsWith('http_')) return `HTTP ${code.slice(5)}`;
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
