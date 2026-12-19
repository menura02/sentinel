import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findDatabaseId, hasPagesProject, parseSecrets, setDatabaseId } from './setup.mjs';

const ID = '3f2a9c1e-1111-4222-8333-944455556666';

describe('findDatabaseId', () => {
  it('finds the database by name', () => {
    expect(findDatabaseId([{ uuid: 'x', name: 'other' }, { uuid: ID, name: 'sentinel' }])).toBe(ID);
    expect(findDatabaseId([{ uuid: 'x', name: 'other' }])).toBeNull();
    expect(findDatabaseId(null)).toBeNull();
  });
});

describe('setDatabaseId', () => {
  it('replaces the placeholder in both real wrangler.toml files', () => {
    for (const file of ['apps/worker/wrangler.toml', 'apps/panel/wrangler.toml']) {
      const toml = readFileSync(file, 'utf8');
      const updated = setDatabaseId(toml, ID);
      expect(updated).toContain(`database_id = "${ID}"`);
      expect(updated.replace(ID, '00000000-0000-0000-0000-000000000000')).toBe(toml);
    }
  });

  it('refuses ids that are not UUIDs', () => {
    expect(() => setDatabaseId('database_name = "sentinel"\ndatabase_id = ""', '"; rm -rf /')).toThrow();
  });
});

describe('hasPagesProject', () => {
  it('reads both output shapes', () => {
    expect(hasPagesProject([{ 'Project Name': 'sentinel-panel' }])).toBe(true);
    expect(hasPagesProject([{ name: 'sentinel-panel' }])).toBe(true);
    expect(hasPagesProject([{ name: 'other' }])).toBe(false);
  });
});

describe('parseSecrets', () => {
  it('accepts an object of string values and drops empty ones', () => {
    expect(parseSecrets('{"TELEGRAM_BOT_TOKEN":"1:abc","ALERT_EMAIL_FROM":""}', 'X')).toEqual({ TELEGRAM_BOT_TOKEN: '1:abc' });
    expect(parseSecrets('', 'X')).toBeNull();
    expect(parseSecrets(undefined, 'X')).toBeNull();
    expect(parseSecrets('{}', 'X')).toBeNull();
  });

  it('rejects bad input without echoing values', () => {
    expect(() => parseSecrets('{bad', 'X')).toThrow('X is not valid JSON');
    expect(() => parseSecrets('[]', 'X')).toThrow('must be a JSON object');
    expect(() => parseSecrets('{"lower":"v"}', 'X')).toThrow('invalid secret name');
    try {
      parseSecrets('{"TOKEN":123456}', 'X');
    } catch (err) {
      expect(String(err)).not.toContain('123456');
    }
  });
});
