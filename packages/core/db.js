/**
 * Shared D1 helpers for the worker and the dashboard API.
 * Query functions are added with the roadmap items that need them.
 */

/** Site states, matching the CHECK constraint on site_state.status. */
export const SITE_STATUSES = /** @type {const} */ (['UP', 'DOWN', 'MAINTENANCE', 'PAUSED', 'UNKNOWN']);

/** Allowed per-site check intervals in minutes, matching the CHECK constraint on sites.interval_min. */
export const CHECK_INTERVALS = /** @type {const} */ ([1, 5, 15, 30, 60]);
