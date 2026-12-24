import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (f) => readFileSync(new URL(`./public/${f.replace(/^\.\//, '')}`, import.meta.url), 'utf8');

describe('dashboard static files', () => {
  it.each(['./index.html', './status/index.html', './durum/index.html'])('%s allows the inline theme script by its hash and nothing else inline', (page) => {
    const html = read(page);
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(inline).toHaveLength(1);
    const hash = createHash('sha256').update(inline[0]).digest('base64');
    const headers = read('./_headers');
    expect(headers).toContain(`'sha256-${hash}'`);
    expect(headers).not.toContain("'unsafe-inline'");
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it('sends all six security headers Sentinel checks for', () => {
    const headers = read('./_headers');
    for (const name of ['Strict-Transport-Security', 'Content-Security-Policy', 'X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy', 'Permissions-Policy']) {
      expect(headers).toContain(`${name}:`);
    }
  });

  it('has the same keys in both languages', () => {
    const tr = JSON.parse(read('./i18n/tr.json'));
    const en = JSON.parse(read('./i18n/en.json'));
    expect(Object.keys(tr).sort()).toEqual(Object.keys(en).sort());
  });

  it('translates every key the page and script use', () => {
    const en = JSON.parse(read('./i18n/en.json'));
    const html = read('./index.html') + read('./status/index.html') + read('./durum/index.html');
    const js = read('./app.js') + read('./status/status.js') + read('./durum/durum.js');
    const keys = new Set([
      ...[...html.matchAll(/data-i18n(?:-label)?="([^"]+)"/g)].map((m) => m[1]),
      ...[...js.matchAll(/\bt\('([a-zA-Z]+\.[a-zA-Z_.]+)'/g)].map((m) => m[1]),
    ]);
    for (const key of keys) expect(en, key).toHaveProperty([key]);
    for (const s of ['UP', 'DOWN', 'MAINTENANCE', 'PAUSED', 'UNKNOWN']) expect(en).toHaveProperty([`status.${s}`]);
    for (const code of ['required', 'too_long', 'invalid_url', 'invalid_interval', 'invalid', 'invalid_secret_name', 'duplicate']) {
      expect(en).toHaveProperty([`error.${code}`]);
    }
  });

  it('has a jump menu that lists every section of the overview, in order', () => {
    const html = read('./index.html');
    const menu = html.match(/<nav class="jump-menu"[\s\S]*?<\/nav>/)[0];
    const links = [...menu.matchAll(/href="#([^"]+)" data-i18n="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    const overview = html.slice(html.indexOf('<div id="overview">'), html.indexOf('</main>'));
    const sections = [...overview.matchAll(/<section id="([^"]+)"[\s\S]*?<h2 [^>]*data-i18n="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(sections).toHaveLength(overview.match(/<section /g).length);
    expect(links).toEqual(sections);
  });

  it('never renders with innerHTML', () => {
    for (const file of ['./app.js', './status/status.js', './durum/durum.js']) {
      expect(read(file)).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    }
  });

  it('defines colors only as theme custom properties', () => {
    const css = read('./styles.css');
    const outsideRoot = css.replace(/:root \{[\s\S]*?\n\}/, '');
    expect(outsideRoot).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
  });
});
