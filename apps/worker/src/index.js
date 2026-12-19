/**
 * Sentinel cron worker.
 *
 * One cron trigger fires every minute. Each tick will pick the sites that are due,
 * run their checks, evaluate alert rules and send notifications (see README.md).
 * The logic is added roadmap item by roadmap item; this file is only the entry point.
 */

/**
 * @typedef {object} Env
 * @property {D1Database} DB
 */

export default {
  /**
   * @param {ScheduledController} controller
   * @param {Env} env
   * @param {ExecutionContext} ctx
   */
  async scheduled(controller, env, ctx) {},
};
