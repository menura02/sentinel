/**
 * Slack, Discord and generic webhook notifications. The channel's secret holds
 * the webhook URL, which is itself a credential: it is never logged or returned.
 */

const TIMEOUT_MS = 10_000;
/** Discord rejects messages longer than 2,000 characters. */
const DISCORD_MAX = 2000;
/** Slack recommends keeping a message under 4,000 characters. */
const SLACK_MAX = 4000;

/**
 * @typedef {object} AlertInfo
 * @property {string} type
 * @property {{ name: string, url: string } | null} site
 * @property {number | null} incident_id
 * @property {Record<string, unknown>} data
 */

/**
 * The URL a channel of this type may post to, or null when the secret does not hold one.
 * Slack and Discord URLs must be on their own webhook hosts; a generic webhook must use https.
 * @param {'slack' | 'discord' | 'webhook'} type
 * @param {string} value
 */
export function webhookUrl(type, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  if (type === 'slack') return url.hostname === 'hooks.slack.com' && url.pathname.startsWith('/services/') ? url : null;
  if (type === 'discord') {
    const host = url.hostname === 'discord.com' || url.hostname === 'discordapp.com' || url.hostname === 'ptb.discord.com' || url.hostname === 'canary.discord.com';
    return host && url.pathname.startsWith('/api/webhooks/') ? url : null;
  }
  return url;
}

/**
 * @param {string} text
 * @param {number} max
 */
function clip(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * The JSON body for each channel type.
 * @param {'slack' | 'discord' | 'webhook'} type
 * @param {{ subject: string, text: string, alert?: AlertInfo }} message
 * @param {number} now
 */
export function webhookBody(type, message, now) {
  if (type === 'slack') return { text: clip(message.text, SLACK_MAX), unfurl_links: false, unfurl_media: false };
  // allowed_mentions keeps a site name such as "@everyone" from pinging the server.
  if (type === 'discord') return { content: clip(message.text, DISCORD_MAX), allowed_mentions: { parse: [] } };
  const alert = message.alert ?? { type: 'test', site: null, incident_id: null, data: {} };
  return {
    source: 'sentinel',
    type: alert.type,
    subject: message.subject,
    text: message.text,
    site: alert.site,
    incident_id: alert.incident_id,
    data: alert.data,
    sent_at: new Date(now).toISOString(),
  };
}

/**
 * HMAC-SHA256 of `<timestamp>.<body>`, hex encoded.
 * @param {string} key
 * @param {string} timestamp
 * @param {string} body
 */
export async function signature(key, timestamp, body) {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', cryptoKey, enc.encode(`${timestamp}.${body}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {{ type: 'slack' | 'discord' | 'webhook', target: string, message: { subject: string, text: string, alert?: AlertInfo }, signingKey?: string, now?: number }} input
 * @returns {Promise<{ ok: true } | { ok: false, error: string, retry: boolean }>}
 */
export async function sendWebhook({ type, target, message, signingKey, now = Date.now() }) {
  const url = webhookUrl(type, target);
  if (!url) return { ok: false, error: `${type}_invalid_url`, retry: false };
  const body = JSON.stringify(webhookBody(type, message, now));
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  if (type === 'webhook' && signingKey) {
    const timestamp = String(Math.floor(now / 1000));
    headers['X-Sentinel-Timestamp'] = timestamp;
    headers['X-Sentinel-Signature'] = `sha256=${await signature(signingKey, timestamp, body)}`;
  }
  let response;
  try {
    response = await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, error: `${type}_network`, retry: true };
  }
  await response.body?.cancel().catch(() => {});
  if (response.status >= 200 && response.status < 300) return { ok: true };
  // 429 and 5xx are temporary; other answers (a deleted webhook, a bad URL) will not fix themselves.
  const retry = response.status === 429 || response.status >= 500;
  return { ok: false, error: `${type}_http_${response.status}`, retry };
}
