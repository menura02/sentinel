/**
 * Slow response rule (docs/monitoring.md, "Alert rules").
 *
 * A successful check that takes longer than `slow_threshold_ms` is slow. An
 * incident opens after `slow_confirm_count` slow checks in a row and closes
 * after as many fast ones. A failed check says nothing about speed (an outage
 * has its own alert), so it changes nothing.
 */

export const DEFAULT_SLOW_MS = 1500;
export const DEFAULT_SLOW_CONFIRM = 3;

/**
 * The threshold in milliseconds; 0 means the alert is off.
 * @param {Record<string, string>} settings
 */
export function slowThreshold(settings) {
  const value = String(settings.slow_threshold_ms ?? '').trim();
  return /^\d{1,6}$/.test(value) ? Number(value) : DEFAULT_SLOW_MS;
}

/**
 * @param {{ slow: number, fast: number, open: boolean }} state  counts before this check, and whether an incident is open
 * @param {{ ok: boolean, responseMs: number }} result
 * @param {{ slowMs: number, slowConfirm: number }} thresholds
 * @returns {{ slow: number, fast: number, change: 'open' | 'close' | null }}
 */
export function evaluateSpeed(state, result, thresholds) {
  if (thresholds.slowMs === 0) return { slow: 0, fast: 0, change: state.open ? 'close' : null };
  if (!result.ok) return { slow: state.slow, fast: state.fast, change: null };
  const isSlow = result.responseMs > thresholds.slowMs;
  const slow = isSlow ? state.slow + 1 : 0;
  const fast = isSlow ? 0 : state.fast + 1;
  if (!state.open && slow >= thresholds.slowConfirm) return { slow, fast, change: 'open' };
  if (state.open && fast >= thresholds.slowConfirm) return { slow, fast, change: 'close' };
  return { slow, fast, change: null };
}
