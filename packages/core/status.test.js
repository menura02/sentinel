import { describe, expect, it } from 'vitest';
import { SITE_STATUSES } from './db.js';
import { displayStatus, healthStatus } from './status.js';

describe('healthStatus', () => {
  it('is DOWN while a down incident is open', () => {
    expect(healthStatus({ downOpen: true, successes: 1, previous: 'UP' })).toBe('DOWN');
  });

  it('is UP after a successful check', () => {
    expect(healthStatus({ downOpen: false, successes: 1, previous: 'UNKNOWN' })).toBe('UP');
  });

  it('keeps an UP site UP during an unconfirmed failure', () => {
    expect(healthStatus({ downOpen: false, successes: 0, previous: 'UP' })).toBe('UP');
  });

  it('is UNKNOWN for a new site that has only failed so far', () => {
    expect(healthStatus({ downOpen: false, successes: 0, previous: null })).toBe('UNKNOWN');
    expect(healthStatus({ downOpen: false, successes: 0, previous: 'UNKNOWN' })).toBe('UNKNOWN');
  });

  it('treats a site recovering from DOWN as UP only after the incident closes', () => {
    expect(healthStatus({ downOpen: true, successes: 1, previous: 'DOWN' })).toBe('DOWN');
    expect(healthStatus({ downOpen: false, successes: 2, previous: 'DOWN' })).toBe('UP');
  });
});

describe('displayStatus', () => {
  it('puts PAUSED first, then MAINTENANCE, then health', () => {
    expect(displayStatus({ active: 0, maintenance: 1 }, 'DOWN')).toBe('PAUSED');
    expect(displayStatus({ active: 1, maintenance: 1 }, 'DOWN')).toBe('MAINTENANCE');
    expect(displayStatus({ active: 1, maintenance: 0 }, 'DOWN')).toBe('DOWN');
    expect(displayStatus({ active: true, maintenance: false }, 'UP')).toBe('UP');
  });

  it('shows UNKNOWN for missing or stale stored values', () => {
    expect(displayStatus({ active: 1, maintenance: 0 }, null)).toBe('UNKNOWN');
    expect(displayStatus({ active: 1, maintenance: 0 }, 'PAUSED')).toBe('UNKNOWN');
  });

  it('only returns known states', () => {
    for (const health of ['UP', 'DOWN', 'UNKNOWN', null]) {
      for (const active of [0, 1]) for (const maintenance of [0, 1]) {
        expect(SITE_STATUSES).toContain(displayStatus({ active, maintenance }, health));
      }
    }
  });
});
