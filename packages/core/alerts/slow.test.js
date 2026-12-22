import { describe, expect, it } from 'vitest';
import { evaluateSpeed, slowThreshold } from './slow.js';

const rule = { slowMs: 1500, slowConfirm: 3 };
/** Runs response times in order (null is a failed check) and returns the changes. */
function run(times, thresholds = rule, open = false) {
  let state = { slow: 0, fast: 0, open };
  return times.map((ms) => {
    const r = evaluateSpeed(state, { ok: ms !== null, responseMs: ms ?? 10_000 }, thresholds);
    state = { slow: r.slow, fast: r.fast, open: r.change === 'open' || (state.open && r.change !== 'close') };
    return r.change;
  });
}

describe('slow response rule', () => {
  it('opens after three slow checks in a row and closes after three fast ones', () => {
    expect(run([1501, 1501, 1501, 1501, 200, 200, 200, 200])).toEqual([null, null, 'open', null, null, null, 'close', null]);
  });

  it('counts only checks in a row, and exactly the limit is not slow', () => {
    expect(run([2000, 2000, 1500, 2000, 2000])).toEqual([null, null, null, null, null]);
    expect(run([2000, 2000, 2000, 100, 100, 2000, 100, 100])).toEqual([null, null, 'open', null, null, null, null, null]);
  });

  it('ignores failed checks', () => {
    expect(run([2000, null, 2000, null, 2000])).toEqual([null, null, null, null, 'open']);
  });

  it('is off at 0 and closes what was open', () => {
    expect(run([9000, 9000, 9000], { slowMs: 0, slowConfirm: 1 })).toEqual([null, null, null]);
    expect(run([9000, 9000], { slowMs: 0, slowConfirm: 1 }, true)).toEqual(['close', null]);
  });

  it('reads the limit from the settings', () => {
    expect(slowThreshold({ slow_threshold_ms: '800' })).toBe(800);
    expect(slowThreshold({ slow_threshold_ms: '0' })).toBe(0);
    for (const bad of ['', 'x', '-5']) expect(slowThreshold({ slow_threshold_ms: bad })).toBe(1500);
    expect(slowThreshold({})).toBe(1500);
  });
});
