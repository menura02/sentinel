/**
 * GET /api/worker  when the cron worker last ran and its latest job error,
 * so the dashboard can warn when ticks stop.
 */
import { json, withAccess } from '../../../../packages/core/http.js';
import { workerHealth } from '../../../../packages/core/watchdog.js';

export const onRequestGet = withAccess(async ({ env }) => json(await workerHealth(env.DB, Date.now())));
