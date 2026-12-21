/**
 * Failure and recovery confirmation (docs/monitoring.md, "Alert reliability").
 *
 * A single failed check, even after its immediate retry, does not open an
 * incident: it takes `fail_confirm_count` consecutive failures (default 2). An
 * open incident closes only after `recover_confirm_count` consecutive successes
 * (default 2), so a site that flaps does not produce a stream of messages.
 */

export const DEFAULT_FAIL_CONFIRM = 2;
export const DEFAULT_RECOVER_CONFIRM = 2;

/**
 * @typedef {object} ConfirmationState
 * @property {number} failures   consecutive failed checks before this one
 * @property {number} successes  consecutive successful checks before this one
 * @property {boolean} incidentOpen  whether a down incident is open for the site
 */

/**
 * @typedef {object} ConfirmationResult
 * @property {number} failures
 * @property {number} successes
 * @property {'down' | 'recovered' | null} transition  'down' opens an incident, 'recovered' closes it
 */

/**
 * @param {ConfirmationState} state
 * @param {boolean} ok  result of this check (after its retry)
 * @param {{ failConfirm?: number, recoverConfirm?: number }} [thresholds]
 * @returns {ConfirmationResult}
 */
export function confirm(state, ok, thresholds = {}) {
  const failConfirm = Math.max(1, thresholds.failConfirm ?? DEFAULT_FAIL_CONFIRM);
  const recoverConfirm = Math.max(1, thresholds.recoverConfirm ?? DEFAULT_RECOVER_CONFIRM);
  const failures = ok ? 0 : state.failures + 1;
  const successes = ok ? state.successes + 1 : 0;

  /** @type {'down' | 'recovered' | null} */
  let transition = null;
  if (!state.incidentOpen && failures >= failConfirm) transition = 'down';
  if (state.incidentOpen && successes >= recoverConfirm) transition = 'recovered';
  return { failures, successes, transition };
}
