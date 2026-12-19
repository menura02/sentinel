/**
 * Sends one message to one channel. Channel rows hold only the name of the secret
 * with the chat id or address; the value is read from env here and never leaves
 * this function.
 */
import { sendEmail } from './email.js';
import { sendTelegram } from './telegram.js';
import { sendWebhook } from './webhook.js';

/**
 * @typedef {object} Channel
 * @property {number} id
 * @property {'telegram' | 'email' | 'slack' | 'discord' | 'webhook'} type
 * @property {string} name
 * @property {string} secret_name
 */

/**
 * @param {Channel} channel
 * @param {{ subject: string, text: string, alert?: import('./webhook.js').AlertInfo }} message
 *   alert: structured details, sent only to generic webhooks
 * @param {Record<string, any>} env
 * @returns {Promise<{ ok: true } | { ok: false, error: string, retry: boolean }>}
 */
export async function sendToChannel(channel, message, env) {
  const target = typeof env[channel.secret_name] === 'string' ? env[channel.secret_name].trim() : '';
  if (!target) return { ok: false, error: 'missing_secret', retry: false };

  if (channel.type === 'telegram') {
    const token = typeof env.TELEGRAM_BOT_TOKEN === 'string' ? env.TELEGRAM_BOT_TOKEN.trim() : '';
    if (!token) return { ok: false, error: 'missing_secret', retry: false };
    return sendTelegram({ token, chatId: target, text: message.text });
  }
  if (channel.type === 'email') {
    const from = typeof env.ALERT_EMAIL_FROM === 'string' ? env.ALERT_EMAIL_FROM.trim() : '';
    if (!from || !env.EMAIL) return { ok: false, error: 'missing_secret', retry: false };
    return sendEmail(env.EMAIL, { from, to: target, subject: message.subject, text: message.text });
  }
  if (channel.type === 'slack' || channel.type === 'discord' || channel.type === 'webhook') {
    // A generic webhook is signed when <secret name>_SIGNING_KEY is set.
    const key = env[`${channel.secret_name}_SIGNING_KEY`];
    return sendWebhook({ type: channel.type, target, message, signingKey: typeof key === 'string' && key ? key : undefined });
  }
  return { ok: false, error: 'unknown_channel', retry: false };
}

/** Whether sending to this channel uses an outbound fetch (counted against the 50-subrequest limit). */
export function usesExternalRequest(channel) {
  return channel.type !== 'email';
}
