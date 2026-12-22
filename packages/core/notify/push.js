/**
 * Phone push notifications through ntfy and Pushover.
 *
 * ntfy: the channel's secret holds the topic URL (https://ntfy.sh/<topic>, or a
 * topic on a self-hosted server). An optional <secret name>_TOKEN secret holds
 * an access token for protected topics. Messages are published as JSON to the
 * server root, so titles in Turkish need no header encoding.
 *
 * Pushover: the channel's secret holds the user or group key; the application
 * token is the PUSHOVER_APP_TOKEN secret. When <secret name>_EMERGENCY is set
 * to 1, outage alerts use emergency priority: Pushover repeats them every five
 * minutes for up to an hour until someone acknowledges one on their phone.
 *
 * Outage alerts are sent at the highest priority (they break through do not
 * disturb on most phones), security alerts at high priority, recoveries and
 * reports at normal or low priority.
 */

const TIMEOUT_MS = 10_000;
const NTFY_MAX = 4000;
const PUSHOVER_TITLE_MAX = 250;
const PUSHOVER_MAX = 1024;
const PUSHOVER_URL = 'https://api.pushover.net/1/messages.json';
const PUSHOVER_KEY = /^[A-Za-z0-9]{30}$/;

/** Alerts that mean something is down right now. */
export const URGENT = new Set(['down', 'still_down', 'port_down', 'heartbeat_late', 'heartbeat_failed']);
/** Alerts that need a look today. */
const HIGH = new Set(['exposed_file', 'takeover', 'seo_spam', 'dnsbl', 'unexpected_cert', 'dns_changed', 'new_script', 'script_changed', 'page_changed', 'search_blocked', 'ssl_expiring', 'keyword', 'header_lost', 'score_dropped', 'lookalike', 'outdated_cms', 'integration', 'private_address', 'vulnerable_library']);
/** Good news and long reads. */
const LOW = new Set(['monthly_report']);

/**
 * Priority of an alert type, on ntfy's 1-5 scale.
 * @param {string | undefined} type
 * @returns {1 | 2 | 3 | 4 | 5}
 */
export function priorityOf(type) {
  if (!type) return 3;
  if (URGENT.has(type)) return 5;
  if (HIGH.has(type)) return 4;
  if (LOW.has(type)) return 2;
  return 3;
}

/**
 * @param {string} text
 * @param {number} max
 */
function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * The server and topic of an ntfy topic URL, or null when the value is not one.
 * @param {string} value
 * @returns {{ server: string, topic: string } | null}
 */
export function ntfyTopic(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 1 || !/^[A-Za-z0-9_-]{1,64}$/.test(parts[0])) return null;
  return { server: url.origin, topic: parts[0] };
}

/**
 * @param {Response} response
 * @param {string} prefix
 * @returns {Promise<{ ok: true } | { ok: false, error: string, retry: boolean }>}
 */
async function outcome(response, prefix) {
  await response.body?.cancel().catch(() => {});
  if (response.status >= 200 && response.status < 300) return { ok: true };
  return { ok: false, error: `${prefix}_http_${response.status}`, retry: response.status === 429 || response.status >= 500 };
}

/**
 * @param {{ target: string, token?: string, message: { subject: string, text: string, alert?: { type: string } } }} input
 * @returns {Promise<{ ok: true } | { ok: false, error: string, retry: boolean }>}
 */
export async function sendNtfy({ target, token, message }) {
  const topic = ntfyTopic(target);
  if (!topic) return { ok: false, error: 'ntfy_invalid_url', retry: false };
  const priority = priorityOf(message.alert?.type);
  const body = {
    topic: topic.topic,
    title: clip(message.subject, 200),
    message: clip(message.text, NTFY_MAX),
    priority,
    tags: [priority === 5 ? 'rotating_light' : priority === 4 ? 'warning' : 'information_source'],
  };
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    response = await fetch(`${topic.server}/`, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, error: 'ntfy_network', retry: true };
  }
  return outcome(response, 'ntfy');
}

/**
 * @param {{ appToken: string, userKey: string, emergency?: boolean, message: { subject: string, text: string, alert?: { type: string } } }} input
 * @returns {Promise<{ ok: true } | { ok: false, error: string, retry: boolean }>}
 */
export async function sendPushover({ appToken, userKey, emergency = false, message }) {
  if (!PUSHOVER_KEY.test(appToken) || !PUSHOVER_KEY.test(userKey)) return { ok: false, error: 'pushover_invalid_key', retry: false };
  const level = priorityOf(message.alert?.type);
  // Pushover: -1 quiet, 0 normal, 1 high (bypasses quiet hours), 2 emergency (repeats until acknowledged).
  const priority = level === 5 ? (emergency ? 2 : 1) : level === 2 ? -1 : 0;
  const form = new URLSearchParams({
    token: appToken,
    user: userKey,
    title: clip(message.subject, PUSHOVER_TITLE_MAX),
    message: clip(message.text, PUSHOVER_MAX),
    priority: String(priority),
  });
  if (priority === 2) {
    form.set('retry', '300');
    form.set('expire', '3600');
  }
  let response;
  try {
    response = await fetch(PUSHOVER_URL, { method: 'POST', body: form, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, error: 'pushover_network', retry: true };
  }
  return outcome(response, 'pushover');
}
