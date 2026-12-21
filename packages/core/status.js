/**
 * Site states: UP, DOWN, MAINTENANCE, PAUSED and UNKNOWN.
 *
 * - PAUSED: the site is not checked (sites.active = 0).
 * - MAINTENANCE: the site is checked but no alerts are sent (sites.maintenance = 1).
 * - DOWN: a down incident is open, i.e. the failure was confirmed.
 * - UP: the last check succeeded, or the site was UP and a single failure is not
 *   yet confirmed.
 * - UNKNOWN: never checked, or failing since the first check without confirmation yet.
 *
 * The tick stores the health (UP, DOWN or UNKNOWN) in site_state.status. PAUSED
 * and MAINTENANCE come from the sites row and are applied by displayStatus() when
 * the status is shown, so toggling them takes effect at once.
 */

/** @typedef {'UP' | 'DOWN' | 'MAINTENANCE' | 'PAUSED' | 'UNKNOWN'} SiteStatus */

/**
 * The availability status from check results alone, ignoring pause and maintenance.
 * @param {{ downOpen: boolean, successes: number, previous: string | null | undefined }} state
 * @returns {'UP' | 'DOWN' | 'UNKNOWN'}
 */
export function healthStatus({ downOpen, successes, previous }) {
  if (downOpen) return 'DOWN';
  if (successes > 0) return 'UP';
  // A failure that is not confirmed yet keeps an UP site UP (docs/monitoring.md, "Alert reliability").
  if (previous === 'UP') return 'UP';
  return 'UNKNOWN';
}

/**
 * The status shown for a site: pause and maintenance take precedence over health.
 * @param {{ active: number | boolean, maintenance: number | boolean }} site
 * @param {'UP' | 'DOWN' | 'UNKNOWN' | string | null | undefined} health  stored status or healthStatus()
 * @returns {SiteStatus}
 */
export function displayStatus(site, health) {
  if (!site.active) return 'PAUSED';
  if (site.maintenance) return 'MAINTENANCE';
  if (health === 'UP' || health === 'DOWN') return health;
  return 'UNKNOWN';
}
