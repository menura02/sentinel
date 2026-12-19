/**
 * Sends a plain-text email with Cloudflare's send_email binding.
 * On the Workers Free plan the recipient must be a verified destination address
 * in the account's Email Routing settings.
 */

/** Error codes from the binding that a later attempt can fix. */
const TEMPORARY = new Set(['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED', 'E_INTERNAL_SERVER_ERROR']);

/**
 * @param {{ send: (message: object) => Promise<unknown> }} binding  env.EMAIL
 * @param {{ from: string, to: string, subject: string, text: string }} message
 * @returns {Promise<{ ok: true } | { ok: false, error: string, retry: boolean }>}
 */
export async function sendEmail(binding, { from, to, subject, text }) {
  try {
    await binding.send({ from, to, subject, text });
    return { ok: true };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err && typeof err.code === 'string' ? err.code : null;
    if (!code) return { ok: false, error: 'email_error', retry: true };
    const safe = /^E_[A-Z_]+$/.test(code) ? code : 'email_error';
    return { ok: false, error: safe.toLowerCase(), retry: TEMPORARY.has(code) };
  }
}
