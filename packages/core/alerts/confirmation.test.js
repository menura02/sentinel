import { describe, expect, it } from 'vitest';
import { confirm } from './confirmation.js';

const closed = (failures = 0, successes = 0) => ({ failures, successes, incidentOpen: false });
const open = (failures = 0, successes = 0) => ({ failures, successes, incidentOpen: true });

describe('confirm', () => {
  it('counts consecutive failures and successes', () => {
    expect(confirm(closed(0, 5), false)).toEqual({ failures: 1, successes: 0, transition: null });
    expect(confirm(closed(3, 0), true)).toEqual({ failures: 0, successes: 1, transition: null });
  });

  it('confirms down on the second consecutive failure', () => {
    expect(confirm(closed(1, 0), false).transition).toBe('down');
  });

  it('does not confirm down again while the incident is open', () => {
    expect(confirm(open(5, 0), false).transition).toBeNull();
  });

  it('confirms recovery on the second consecutive success', () => {
    expect(confirm(open(3, 0), true).transition).toBeNull();
    expect(confirm(open(0, 1), true).transition).toBe('recovered');
  });

  it('never reports recovery without an open incident', () => {
    expect(confirm(closed(0, 9), true).transition).toBeNull();
  });

  it('honours custom thresholds and never goes below one', () => {
    expect(confirm(closed(1, 0), false, { failConfirm: 3 }).transition).toBeNull();
    expect(confirm(closed(2, 0), false, { failConfirm: 3 }).transition).toBe('down');
    expect(confirm(closed(0, 0), false, { failConfirm: 0 }).transition).toBe('down');
    expect(confirm(open(0, 0), true, { recoverConfirm: 1 }).transition).toBe('recovered');
  });
});
