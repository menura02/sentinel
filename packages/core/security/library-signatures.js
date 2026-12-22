/**
 * How well-known browser libraries name themselves: in the comment at the top
 * of the file, and in file names and CDN folders. The names on the right are
 * npm package names, which is what the vulnerability database uses.
 */

const V = '(\\d+\\.\\d+\\.\\d+(?:-[0-9a-z.]+)?)';
/** @param {string} pattern  text before the version */
const banner = (pattern) => new RegExp(`^[^@\\w]*${pattern}\\s*[-–:|]?\\s*v?(?:ersion:?\\s*)?${V}`, 'i');

/**
 * Tested in order against the start of a comment; the first match wins.
 * code: for files whose comment has no version, where to find it in the code.
 * @type {{ package: string, comment: RegExp, code?: RegExp }[]}
 */
export const BANNERS = [
  { package: 'jquery-migrate', comment: banner('jQuery Migrate(?: -)?') },
  // The widget factory alone, shipped with many plugins, is not all of jQuery UI.
  { package: 'jquery-ui', comment: banner('jQuery UI(?: -)?(?![\\s\\S]*Includes: widget\\.js\\s)') },
  { package: 'jquery-validation', comment: banner('jQuery Validation Plugin(?: -)?') },
  { package: 'jquery', comment: banner('jQuery(?: JavaScript Library)?') },
  { package: 'bootstrap', comment: banner('Bootstrap(?:\\.js)?(?: by @fat and @mdo)?') },
  { package: 'bootstrap-table', comment: /^[^@\w]*bootstrap-table - [^\n]*\s[\s\S]{0,40}@version v?(\d+\.\d+\.\d+)/i },
  { package: 'angular', comment: banner('AngularJS') },
  { package: 'lodash', comment: /^[^@\w]*(?:@license[\s*]+)?lodash\b/i, code: new RegExp(`\\bVERSION\\s*=\\s*["']${V}["']`) },
  { package: 'underscore', comment: banner('Underscore\\.js') },
  { package: 'backbone', comment: banner('Backbone\\.js') },
  { package: 'handlebars', comment: /^[^@\w]*(?:@license\s+)?handlebars v(\d+\.\d+\.\d+)/i },
  { package: 'moment', comment: /^[^@\w]*moment\.js\s+(?:\W*version\s*:\s*)(\d+\.\d+\.\d+)/i },
  { package: 'vue', comment: banner('(?:@?vue(?:/[\\w-]+)?|Vue\\.js)') },
  { package: 'react-dom', comment: /^[^@\w]*(?:@license\s+)?React v(\d+\.\d+\.\d+)\s+\W*react-dom/i },
  { package: 'react', comment: /^[^@\w]*(?:@license\s+)?React v(\d+\.\d+\.\d+)\s+\W*react\./i },
  { package: 'axios', comment: banner('axios') },
  // The comment of some releases names the version of the licence file instead, so only the code counts then.
  { package: 'dompurify', comment: /^[^@\w]*(?:@license\s+)?DOMPurify(?:\s+(\d+\.\d+\.\d+))?\b/i, code: new RegExp(`\\.version\\s*=\\s*["']${V}["']`) },
  { package: 'select2', comment: banner('Select2') },
  { package: 'highlight.js', comment: banner('Highlight\\.js') },
  { package: 'chart.js', comment: banner('Chart\\.js') },
  { package: 'swiper', comment: banner('Swiper') },
  { package: 'knockout', comment: banner('Knockout JavaScript library') },
  { package: 'video.js', comment: /^[^@\w]*(?:@license[\s*]+)?Video\.js (\d+\.\d+\.\d+)/i },
  { package: 'datatables.net', comment: banner('DataTables') },
  { package: 'owl.carousel', comment: banner('Owl Carousel') },
  { package: 'tinymce', comment: /^[^@\w]*Copyright \(c\) Tiny Technologies[\s\S]{0,300}?Version: (\d+\.\d+\.\d+)/i },
  { package: 'jszip', comment: banner('JSZip') },
  { package: 'leaflet', comment: banner('(?:@preserve[\\s*]+)?Leaflet') },
  { package: 'socket.io-client', comment: banner('Socket\\.IO') },
  { package: 'vuetify', comment: banner('Vuetify') },
  { package: 'summernote', comment: banner('Super simple wysiwyg editor') },
  { package: 'magnific-popup', comment: banner('Magnific Popup(?: -)?') },
  { package: '@popperjs/core', comment: banner('@popperjs/core') },
  { package: 'jquery-form', comment: /^[^@\w]*jQuery Form Plugin\s+\W*version: (\d+\.\d+\.\d+)/i },
  { package: '@fancyapps/fancybox', comment: banner('fancyBox') },
  { package: 'd3', comment: banner('https://d3js\\.org') },
  { package: 'ckeditor4', comment: /^[^@\w]*Copyright \(c\) 2003-\d{4}, CKSource/i, code: /\bversion:\s*["'](4\.\d+\.\d+)/ },
  { package: 'pdfjs-dist', comment: /^[^@\w]*@licstart[\s\S]{0,140}Mozilla Foundation/i, code: /\bapiVersion:\s*["'](\d+\.\d+\.\d+)["']/ },
  { package: 'quill', comment: banner('Quill Editor') },
];

/** How every comment above begins. Most comments in a file fail this one test, which saves CPU time. */
export const BANNER_START = /^[^@\w]{0,120}(?:@lic|@preserve|@?vue|@popper|jquery|bootstrap|angular|lodash|underscore|backbone|handlebars|moment|react|axios|dompurify|select2|highlight|chart|swiper|knockout|video|datatables|owl|copyright|jszip|leaflet|socket|super|magnific|fancybox|https:\/\/d3|quill)/i;

/** File and folder names (lower case, without .min and .js) that differ from the npm name. */
const ALIASES = new Map(Object.entries({
  'twitter-bootstrap': 'bootstrap', 'bootstrap.bundle': 'bootstrap',
  'angular.js': 'angular', angularjs: 'angular',
  'jquery.slim': 'jquery', jqueryui: 'jquery-ui', 'jquery.ui': 'jquery-ui',
  'jquery-validate': 'jquery-validation', 'jquery.validate': 'jquery-validation',
  'lodash.js': 'lodash', 'underscore.js': 'underscore', 'backbone.js': 'backbone',
  'moment.js': 'moment', 'moment-with-locales': 'moment',
  'handlebars.js': 'handlebars', 'handlebars.runtime': 'handlebars',
  'react.production': 'react', 'react-dom.production': 'react-dom',
  highlight: 'highlight.js', chart: 'chart.js', 'chart.bundle': 'chart.js', purify: 'dompurify',
  'select2.full': 'select2', 'swiper-bundle': 'swiper', video: 'video.js', 'jquery.datatables': 'datatables.net', datatables: 'datatables.net',
  'socket.io': 'socket.io-client', 'jquery.magnific-popup': 'magnific-popup', 'mustache.js': 'mustache', 'knockout-min': 'knockout',
  'three.js': 'three', 'pdf.js': 'pdfjs-dist', prism: 'prismjs', 'dropzone.js': 'dropzone', fancybox: '@fancyapps/fancybox', 'jquery.fancybox': '@fancyapps/fancybox',
  ckeditor: 'ckeditor4',
}));
const NAMES = new Set([
  ...BANNERS.map((b) => b.package), ...ALIASES.values(),
  'marked', 'mustache', 'three', 'sweetalert2', 'toastr', 'dropzone', 'blueimp-file-upload', 'popper.js', 'nouislider',
]);

/**
 * The npm name behind a file or folder name, or null when it is not a known library.
 * @param {string} name
 */
export function packageFor(name) {
  const key = name.toLowerCase();
  return ALIASES.get(key) ?? (NAMES.has(key) ? key : null);
}
