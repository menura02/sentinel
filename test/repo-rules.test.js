/**
 * Project rules that can be checked from the files alone: one cron trigger,
 * no public worker URL, numbered migrations, git-ignored secrets, and safe
 * rendering in every browser script.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const list = (path) => readdirSync(new URL(`../${path}`, import.meta.url));

describe('worker configuration', () => {
  const toml = read('apps/worker/wrangler.toml');

  it('has exactly one cron trigger, every minute', () => {
    const crons = toml.match(/^crons\s*=\s*\[(.*)\]/m);
    expect(crons).not.toBeNull();
    expect(crons[1].split(',').map((s) => s.trim())).toEqual(['"* * * * *"']);
    expect(toml.match(/^\[triggers\]/gm)).toHaveLength(1);
  });

  it('has no public address and no routes', () => {
    expect(toml).toMatch(/^workers_dev\s*=\s*false$/m);
    expect(toml).not.toMatch(/^routes?\s*=/m);
    expect(toml).not.toMatch(/^\[\[routes\]\]/m);
  });

  it('keeps no secret values in either wrangler.toml', () => {
    for (const file of ['apps/worker/wrangler.toml', 'apps/panel/wrangler.toml']) {
      expect(read(file), file).not.toMatch(/^\[vars\]/m);
      expect(read(file), file).toMatch(/database_id = "00000000-0000-0000-0000-000000000000"/);
    }
  });
});

describe('migrations', () => {
  const files = list('migrations').filter((f) => f.endsWith('.sql')).sort();

  it('are numbered 0001, 0002, … without gaps or duplicates', () => {
    expect(files.length).toBeGreaterThan(0);
    files.forEach((file, i) => expect(file).toMatch(new RegExp(`^${String(i + 1).padStart(4, '0')}_[a-z0-9_]+\\.sql$`)));
  });

  it('never store a heartbeat token or customer email in plain text', () => {
    const sql = files.map((f) => read(`migrations/${f}`)).join('\n');
    expect(sql).not.toMatch(/\btoken\s+TEXT/i);
    expect(sql).not.toMatch(/\bemail\s+TEXT/i);
  });
});

describe('secrets', () => {
  it('git-ignores local secret files', () => {
    const ignore = read('.gitignore').split('\n').map((l) => l.trim());
    for (const entry of ['.dev.vars', '.env', '.env.*', '.dev.vars.*']) expect(ignore).toContain(entry);
  });
});

describe('browser scripts', () => {
  const scripts = [
    ...list('apps/panel/public').filter((f) => f.endsWith('.js')).map((f) => `apps/panel/public/${f}`),
    ...list('apps/panel/public/durum').filter((f) => f.endsWith('.js')).map((f) => `apps/panel/public/durum/${f}`),
    ...list('apps/panel/public/status').filter((f) => f.endsWith('.js')).map((f) => `apps/panel/public/status/${f}`),
  ];

  it('are found', () => {
    expect(scripts).toContain('apps/panel/public/app.js');
    expect(scripts).toContain('apps/panel/public/charts.js');
  });

  it.each(scripts)('%s renders without HTML strings or eval', (file) => {
    const js = read(file);
    expect(js).not.toMatch(/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/);
    expect(js).not.toMatch(/\beval\(|new Function\(/);
  });
});

describe('site URLs', () => {
  it('only http and https are accepted', async () => {
    const { validateSiteInput } = await import('../packages/core/sites.js');
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com', 'data:text/html,hi', 'gopher://x']) {
      expect(validateSiteInput({ name: 'x', url }).ok, url).toBe(false);
    }
    expect(validateSiteInput({ name: 'x', url: 'https://example.com' }).ok).toBe(true);
    expect(validateSiteInput({ name: 'x', url: 'http://example.com' }).ok).toBe(true);
  });
});
