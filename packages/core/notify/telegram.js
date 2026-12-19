/**
 * Sends a plain-text message to a Telegram chat through the Bot API.
 * The bot token comes from the TELEGRAM_BOT_TOKEN secret; the chat id from the
 * channel's own secret. Neither is ever logged or returned.
 */

const TIMEOUT_MS = 10_000;

/**
 * @param {{ token: string, chatId: string, text: string }} message
 * @returns {Promise<{ ok: true } | { ok: false, error: string, retry: boolean }>}
 */
export async function sendTelegram({ token, chatId, text }) {
  let response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { ok: false, error: 'telegram_network', retry: true };
  }
  await response.body?.cancel().catch(() => {});
  if (response.ok) return { ok: true };
  // 429 and 5xx are temporary; other 4xx (bad token, unknown chat) will not fix themselves.
  const retry = response.status === 429 || response.status >= 500;
  return { ok: false, error: `telegram_http_${response.status}`, retry };
}
