/**
 * Recognizes the JavaScript libraries a page loads, and how sure their version is:
 *   certain    the address on a public CDN names package and exact version
 *   likely     the file's own comment names them; a site can edit or bundle it
 *   uncertain  only a file name or ?ver= suggests them, or the version is not exact
 * Scripts are read, never run.
 */
import { resourceKey } from '../checks/resource-keys.js';
import { BANNER_START, BANNERS, packageFor } from './library-signatures.js';

const NPM_NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/;
const EXACT = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/;
const VERSION_IN_TEXT = /(?:^|[-_.@/])v?(\d{1,4}\.\d{1,4}\.\d{1,6})(?=$|[-_./])/;
const MAX_COMMENTS = 200;
const COMMENT_CHARS = 500;
/** Most libraries kept per site. */
export const MAX_LIBRARIES = 60;

/** @typedef {'certain' | 'likely' | 'uncertain'} Certainty */
/** @typedef {{ package: string, version: string, certainty: Certainty }} Library  version is empty when unknown */
/** @typedef {Library & { file_key: string, url: string, source: 'url' | 'banner' | 'name' }} FoundLibrary */

/** Whether a version can be looked up in the vulnerability database. @param {string} version */
export const isExact = (version) => EXACT.test(version);

/**
 * @param {string} name
 * @param {string} version  as written in a CDN address: 3.4.1, 3, ^3.4, latest or nothing
 * @returns {Library | null}
 */
function fromCdn(name, version) {
  const pkg = name.toLowerCase();
  if (!NPM_NAME.test(pkg) || pkg.length > 100) return null;
  if (isExact(version)) return { package: pkg, version, certainty: 'certain' };
  return { package: pkg, version: /^[\w.^~-]{1,20}$/.test(version) ? version : '', certainty: 'uncertain' };
}

/** @param {string} path  such as jquery@3.4.1/dist/jquery.min.js or @popperjs/core@2 */
function npmPath(path) {
  const m = path.match(/^((?:@[^/@]+\/)?[^/@]+)(?:@([^/]*))?(?:\/|$)/);
  return m ? fromCdn(m[1], m[2] ?? '') : null;
}

/**
 * Libraries named by the address of a script on a public CDN. Null for any other address.
 * @param {URL} url
 * @returns {Library[] | null}
 */
function cdnLibraries(url) {
  const host = url.hostname.toLowerCase();
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  /** @type {(Library | null)[] | null} */
  let found = null;
  const named = (/** @type {RegExp} */ pattern) => {
    const m = path.match(pattern);
    const pkg = m && packageFor(m[1]);
    return pkg ? [fromCdn(pkg, m[2])] : null;
  };
  if (host === 'cdn.jsdelivr.net') {
    if (path.startsWith('/npm/')) found = [npmPath(path.slice(5))];
    else if (path.startsWith('/combine/')) found = path.slice(9).split(',').filter((p) => p.startsWith('npm/')).map((p) => npmPath(p.slice(4)));
  } else if (host === 'unpkg.com' || host === 'esm.sh') found = [npmPath(path.slice(1))];
  else if (host === 'cdnjs.cloudflare.com' || host === 'ajax.googleapis.com') found = named(/^\/ajax\/libs\/([^/]+)\/([^/]+)\//);
  else if (host === 'code.jquery.com') {
    const ui = path.match(/^\/ui\/([^/]+)\//);
    found = ui ? [fromCdn('jquery-ui', ui[1])] : named(/^\/(jquery(?:-migrate)?)-(\d+\.\d+\.\d+)(?=[.-])/);
  } else if (/^(maxcdn|stackpath|netdna)\.bootstrapcdn\.com$/.test(host)) found = named(/^\/(bootstrap)\/([^/]+)\//);
  return found && /** @type {Library[]} */ (found.filter(Boolean));
}

/**
 * A guess from the file name: jquery-3.4.1.min.js, jquery.min.js?ver=3.4.1, bootstrap/4.3.1/js/bootstrap.min.js.
 * @param {URL} url
 * @returns {Library | null}
 */
function fromFileName(url) {
  const segments = url.pathname.split('/');
  const file = (segments.pop() ?? '').toLowerCase().replace(/\.(m?js)$/, '').replace(/[.-](min|slim|prod|production)(?=$|\.)/g, '');
  const inFile = file.match(VERSION_IN_TEXT)?.[1];
  const name = file.replace(/[-_.@]?v?\d+\.\d+\.\d+.*$/, '');
  const pkg = packageFor(name);
  if (!pkg) return null;
  const query = ['ver', 'v', 'version'].map((k) => url.searchParams.get(k)).find((v) => v && isExact(v));
  const folder = segments.reverse().map((s) => s.match(VERSION_IN_TEXT)?.[1]).find(Boolean);
  return { package: pkg, version: inFile ?? folder ?? query ?? '', certainty: 'uncertain' };
}

/**
 * Libraries that name themselves in a comment of the file, bundles included.
 * @param {string} code
 * @returns {Library[]}
 */
export function bannerLibraries(code) {
  /** @type {Map<string, Library>} */
  const found = new Map();
  /** @param {string} comment */
  const read = (comment) => {
    if (!BANNER_START.test(comment)) return;
    for (const signature of BANNERS) {
      const m = comment.match(signature.comment);
      if (!m) continue;
      const version = m[1] ?? (signature.code && code.match(signature.code)?.[1]);
      if (version) found.set(`${signature.package}@${version}`, { package: signature.package, version, certainty: 'likely' });
      return;
    }
  };
  // Some files start with ordinary // lines instead of a comment block.
  const top = code.slice(0, COMMENT_CHARS).replace(/^[\s\ufeff\u00ef\u00bb\u00bf]+/, '');
  if (top.startsWith('//')) read(top);
  // Each kind is searched again only once passed: looking for a missing one reads the whole file.
  const next = (/** @type {string} */ mark, /** @type {number} */ from) => {
    const i = code.indexOf(mark, from);
    return i < 0 ? Infinity : i;
  };
  let at = 0;
  let block = -1;
  let line = -1;
  for (let n = 0; n < MAX_COMMENTS; n++) {
    if (block < at) block = next('/*', at);
    if (line < at) line = next('//!', at);
    const start = Math.min(block, line);
    if (start === Infinity) break;
    const end = start === block ? code.indexOf('*/', start + 2) : -1;
    read(code.slice(start, Math.min(end < 0 ? Infinity : end, start + COMMENT_CHARS)));
    at = end < 0 ? start + 3 : end + 2;
  }
  return [...found.values()];
}

/**
 * Everything recognized on a page, one entry per file and version.
 * @param {string[]} urls  addresses of all script files on the page
 * @param {{ url: string, libraries: Library[] }[]} files  files read in this scan
 * @param {{ file_key: string, package: string, version: string, certainty: string, source: string, url: string }[]} [known]
 *   entries on record; what a file's comment said counts until the file is read again
 * @returns {FoundLibrary[]}
 */
export function pageLibraries(urls, files, known = []) {
  const read = new Map(files.map((f) => [f.url, f.libraries]));
  /** @type {Map<string, FoundLibrary>} */
  const all = new Map();
  for (const address of urls) {
    const url = new URL(address);
    const key = resourceKey(url);
    const cdn = cdnLibraries(url);
    const comments = read.get(address) ?? known.filter((k) => k.file_key === key && k.source === 'banner').map((k) => ({ package: k.package, version: k.version, certainty: /** @type {const} */ ('likely') }));
    const name = cdn ? null : fromFileName(url);
    const certain = (cdn ?? []).filter((l) => l.certainty === 'certain');
    const entries = [
      ...certain.map((l) => ({ ...l, source: /** @type {const} */ ('url') })),
      // The exact address says more than the comment, and the comment more than a guess.
      ...comments.filter((l) => !certain.some((c) => c.package === l.package)).map((l) => ({ ...l, source: /** @type {const} */ ('banner') })),
      ...(cdn ?? []).filter((l) => l.certainty !== 'certain' && !comments.some((c) => c.package === l.package)).map((l) => ({ ...l, source: /** @type {const} */ ('url') })),
      ...(name && !comments.some((c) => c.package === name.package) ? [{ ...name, source: /** @type {const} */ ('name') }] : []),
    ];
    for (const entry of entries) {
      const id = `${key} ${entry.package}@${entry.version}`;
      if (!all.has(id) && all.size < MAX_LIBRARIES) all.set(id, { ...entry, file_key: key, url: address.slice(0, 500) });
    }
  }
  return [...all.values()];
}
