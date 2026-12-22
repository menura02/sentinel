import { describe, expect, it } from 'vitest';
import { bannerLibraries, isExact, MAX_LIBRARIES, pageLibraries } from './libraries.js';

const short = (list) => list.map((l) => `${l.package}@${l.version} ${l.certainty}`);
const fromUrl = (url) => short(pageLibraries([url], []));

describe('libraries named by an address', () => {
  it.each([
    ['https://cdn.jsdelivr.net/npm/jquery@3.4.1/dist/jquery.min.js', ['jquery@3.4.1 certain']],
    ['https://cdn.jsdelivr.net/npm/@popperjs/core@2.11.8/dist/umd/popper.min.js', ['@popperjs/core@2.11.8 certain']],
    ['https://cdn.jsdelivr.net/npm/some-unlisted-package@1.0.0', ['some-unlisted-package@1.0.0 certain']],
    ['https://cdn.jsdelivr.net/npm/bootstrap@5/dist/js/bootstrap.min.js', ['bootstrap@5 uncertain']],
    ['https://cdn.jsdelivr.net/npm/vue', ['vue@ uncertain']],
    ['https://cdn.jsdelivr.net/combine/npm/jquery@3.4.1,npm/bootstrap@4.3.1/dist/js/bootstrap.min.js', ['jquery@3.4.1 certain', 'bootstrap@4.3.1 certain']],
    ['https://unpkg.com/axios@0.21.1/dist/axios.min.js', ['axios@0.21.1 certain']],
    ['https://unpkg.com/%E0%A4%A/x.js', []],
    ['https://cdnjs.cloudflare.com/ajax/libs/twitter-bootstrap/4.3.1/js/bootstrap.min.js', ['bootstrap@4.3.1 certain']],
    ['https://cdnjs.cloudflare.com/ajax/libs/not-known/1.0.0/x.js', []],
    ['https://ajax.googleapis.com/ajax/libs/angularjs/1.7.8/angular.min.js', ['angular@1.7.8 certain']],
    ['https://code.jquery.com/jquery-3.4.1.slim.min.js', ['jquery@3.4.1 certain']],
    ['https://code.jquery.com/ui/1.12.1/jquery-ui.min.js', ['jquery-ui@1.12.1 certain']],
    ['https://stackpath.bootstrapcdn.com/bootstrap/4.3.1/js/bootstrap.bundle.min.js', ['bootstrap@4.3.1 certain']],
    ['https://shop.example/js/jquery-3.4.1.min.js', ['jquery@3.4.1 uncertain']],
    ['https://shop.example/js/jquery.min.js?ver=3.4.1', ['jquery@3.4.1 uncertain']],
    ['https://shop.example/vendor/bootstrap/4.3.1/js/bootstrap.min.js', ['bootstrap@4.3.1 uncertain']],
    ['https://shop.example/js/jquery.min.js', ['jquery@ uncertain']],
    ['https://shop.example/js/app.js?ver=1.2.3', []],
    ['https://cdn.jsdelivr.net.evil.example/npm/jquery@3.4.1', ['jquery@3.4.1 uncertain']],
  ])('%s', (url, expected) => {
    expect(fromUrl(url)).toEqual(expected);
  });

  it('accepts only complete versions as exact', () => {
    expect(['1.2.3', '1.2.3-beta.1'].every(isExact)).toBe(true);
    expect(['1.2', '^1.2.3', 'latest', '', '1.2.3.4', '1.2.3"'].some(isExact)).toBe(false);
  });
});

describe('libraries named in a file', () => {
  it.each([
    ['/*! jQuery v3.4.1 | (c) JS Foundation */', ['jquery@3.4.1']],
    ['/*!\n * jQuery JavaScript Library v1.12.4\n */', ['jquery@1.12.4']],
    ['/*! jQuery UI - v1.12.1 - 2016-09-14\n* Includes: widget.js, position.js */', ['jquery-ui@1.12.1']],
    ['/*! jQuery UI - v1.12.1+CommonJS - 2018-02-10\n * Includes: widget.js\n */', []],
    ['/*! jQuery Migrate v3.3.2 | (c) OpenJS */', ['jquery-migrate@3.3.2']],
    ['/*!\n  * Bootstrap v4.3.1 (https://getbootstrap.com/)\n */', ['bootstrap@4.3.1']],
    ['/**\n * @license\n * Lodash lodash.com/license | Underscore.js 1.8.3 underscorejs.org/LICENSE\n */;An.VERSION="4.17.15"', ['lodash@4.17.15']],
    ['/**\n * @license\n * Lodash lodash.com/license | Underscore.js 1.8.3 */', []],
    ['//     Underscore.js 1.8.3\n//     http://underscorejs.org', ['underscore@1.8.3']],
    ['//! moment.js\n//! version : 2.29.1\n', ['moment@2.29.1']],
    ['/** @license React v17.0.2\n * react-dom.production.min.js\n */', ['react-dom@17.0.2']],
    ['/** @license React v16.13.1\n * react.production.min.js\n */', ['react@16.13.1']],
    ['/*! @license DOMPurify | (c) Cure53 | github.com/cure53/DOMPurify/blob/2.2.2/LICENSE */n.version="2.2.8"', ['dompurify@2.2.8']],
    ['/* @preserve\n * Leaflet 1.7.1, a JS library */', ['leaflet@1.7.1']],
    ['var a=1;/*! jQuery v3.4.1 */x;/*! Select2 4.0.13 | MIT */y', ['jquery@3.4.1', 'select2@4.0.13']],
    ['/* works with jQuery v3.4.1 */', []],
    ['no comments', []],
    ['/* never closed', []],
  ])('%j', (code, expected) => {
    expect(bannerLibraries(code).map((l) => `${l.package}@${l.version}`)).toEqual(expected);
  });

  it('stays fast on hostile input', () => {
    const start = performance.now();
    bannerLibraries('/*'.repeat(250_000));
    bannerLibraries(`/*${' '.repeat(500_000)}`);
    bannerLibraries(`/*! jQuery UI${' - '.repeat(100_000)}*/`);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('one page', () => {
  const own = 'https://shop.example/js/jquery.min.js?ver=6.4.2';
  const banner = [{ package: 'jquery', version: '3.4.1', certainty: /** @type {const} */ ('likely') }];

  it('trusts the exact address over the comment, and the comment over the name', () => {
    expect(short(pageLibraries([own], [{ url: own, libraries: banner }]))).toEqual(['jquery@3.4.1 likely']);
    const cdn = 'https://cdn.jsdelivr.net/npm/jquery@3.4.1/dist/jquery.min.js';
    expect(short(pageLibraries([cdn], [{ url: cdn, libraries: banner }]))).toEqual(['jquery@3.4.1 certain']);
    const open = 'https://cdn.jsdelivr.net/npm/jquery@3/dist/jquery.min.js';
    expect(short(pageLibraries([open], [{ url: open, libraries: banner }]))).toEqual(['jquery@3.4.1 likely']);
  });

  it('remembers a comment until the file is read again, also under a new cache buster', () => {
    const [known] = pageLibraries([own], [{ url: own, libraries: banner }]);
    const next = 'https://shop.example/js/jquery.min.js?ver=6.4.3';
    expect(short(pageLibraries([next], [], [known]))).toEqual(['jquery@3.4.1 likely']);
    expect(short(pageLibraries([next], [{ url: next, libraries: [] }], [known]))).toEqual(['jquery@6.4.3 uncertain']);
    expect(pageLibraries([], [], [known])).toEqual([]);
  });

  it('keeps a limited number', () => {
    expect(pageLibraries(Array.from({ length: 80 }, (_, i) => `https://unpkg.com/p${i}@1.0.0`), [])).toHaveLength(MAX_LIBRARIES);
  });
});
