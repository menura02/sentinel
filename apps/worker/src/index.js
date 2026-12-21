/**
 * Sentinel cron worker.
 *
 * One cron trigger fires every minute. Each tick picks the sites that are due,
 * runs their checks, evaluates the alert rules and sends notifications (see
 * docs/architecture.md).
 *
 * The worker has no public URL (workers_dev = false, no routes). Its fetch
 * handler is reachable only from the dashboard through the WORKER service
 * binding, which calls it after verifying the Cloudflare Access login.
 */
import { sendTestMessage } from '../../../packages/core/alerts/outbox.js';
import { runTick } from './tick.js';

/**
 * @typedef {object} Env
 * @property {D1Database} DB
 * @property {{ send: (message: object) => Promise<unknown> }} [EMAIL]  send_email binding
 * @property {string} [TELEGRAM_BOT_TOKEN]
 * @property {string} [ALERT_EMAIL_FROM]
 */

export default {
  /**
   * @param {ScheduledController} controller
   * @param {Env} env
   * @param {ExecutionContext} _ctx
   */
  async scheduled(controller, env, _ctx) {
    await runTick(env, controller.scheduledTime);
  },

  /**
   * Internal API for the dashboard: POST /channels/<id>/test sends a test notification.
   * @param {Request} request
   * @param {Env} env
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^\/channels\/(\d{1,10})\/test$/);
    if (!match) return json({ error: 'not_found' }, 404);
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const result = await sendTestMessage(env, Number(match[1]), Date.now());
    if (!result.ok && result.error === 'not_found') return json(result, 404);
    return json(result, 200);
  },
};

/**
 * @param {unknown} body
 * @param {number} status
 */
function json(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
