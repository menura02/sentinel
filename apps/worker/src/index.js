/**
 * Sentinel cron worker.
 *
 * One cron trigger fires every minute. Each tick picks the sites that are due,
 * runs their checks and stores the results (see README.md). Alert rules and
 * notifications are added with their roadmap items.
 */
import { runTick } from './tick.js';

/**
 * @typedef {object} Env
 * @property {D1Database} DB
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
};
