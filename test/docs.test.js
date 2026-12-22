/**
 * Keeps the documentation in step with the code: links, anchors and images
 * exist, and every API route and database table is described.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestD1 } from './d1.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (/** @type {string} */ path) => readFileSync(join(root, path), 'utf8');
/** @param {string} dir @param {string} ext @returns {string[]} */
const walk = (dir, ext) =>
  readdirSync(join(root, dir), { recursive: true })
    .map((f) => join(dir, String(f)))
    .filter((f) => f.endsWith(ext));

const pages = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', ...walk('docs', '.md')];
const withoutCode = (/** @type {string} */ md) => md.replace(/^```[\s\S]*?^```/gm, '').replace(/`[^`\n]*`/g, (code) => code.replace(/[[\]()]/g, ''));

/** GitHub's anchor for a heading. @param {string} heading */
const slug = (heading) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
/** @param {string} path */
const anchors = (path) => [...withoutCode(read(path)).matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]));

describe('documentation', () => {
  it.each(pages)('%s has no broken links or images', (page) => {
    const text = withoutCode(read(page));
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g), ...text.matchAll(/(?:src|srcset)="([^"]+)"/g)].map((m) => m[1]);
    const broken = targets.filter((target) => {
      if (/^(https?|mailto):/.test(target)) return false;
      const [file, anchor] = target.split('#');
      const path = file ? relative(root, join(root, dirname(page), file)) : page;
      if (!existsSync(join(root, path))) return true;
      return Boolean(anchor) && !anchors(path).includes(decodeURIComponent(anchor));
    });
    expect(broken).toEqual([]);
  });

  it('lists every page in the index', () => {
    const index = read('docs/README.md');
    for (const page of walk('docs', '.md').map((p) => relative('docs', p))) {
      if (page === 'README.md' || page.startsWith('decisions/0')) continue;
      expect(index, page).toContain(`(${page})`);
    }
    const decisions = read('docs/decisions/README.md');
    for (const file of readdirSync(join(root, 'docs/decisions'))) if (file !== 'README.md') expect(decisions, file).toContain(`(${file})`);
  });

  it('describes every API route', () => {
    const api = read('docs/api.md');
    for (const dir of ['apps/panel/functions/api', 'apps/panel/functions/status/api', 'apps/panel/functions/durum/api']) {
      for (const file of walk(dir, '.js').filter((f) => !f.endsWith('.test.js') && !f.includes('_middleware'))) {
        const route = `/${relative('apps/panel/functions', file).replace(/(\/index)?\.js$/, '').replace(/\[(\w+)\]/g, ':$1')}`;
        expect(api, route).toMatch(new RegExp(`${route}[\`?]`));
      }
    }
  });

  it('describes every database table', () => {
    const page = read('docs/data-model.md');
    const tables = createTestD1().raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
    for (const { name } of tables) expect(page, String(name)).toContain(`| \`${name}\` |`);
  });
});
