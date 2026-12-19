/**
 * Lookalike domain variants: missing, doubled and swapped letters, common
 * homoglyphs (l → 1, o → 0, rn → m and back) and the same name under other
 * popular top-level domains. A variant counts as registered when DNS does not
 * answer NXDOMAIN for it.
 */
import { resolve } from '../integrations/doh.js';

export const MAX_VARIANTS = 300;
const HOMOGLYPHS = [['o', '0'], ['0', 'o'], ['l', '1'], ['i', '1'], ['1', 'l'], ['rn', 'm'], ['m', 'rn'], ['vv', 'w'], ['w', 'vv'], ['cl', 'd'], ['d', 'cl']];
const TLDS = ['com', 'net', 'org', 'co', 'io', 'info', 'biz', 'xyz', 'online', 'site', 'shop', 'store', 'app', 'com.tr', 'net.tr', 'org.tr', 'web.tr'];
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * @param {string} domain  registered domain, e.g. example.com or ornek.com.tr
 * @returns {string[]}
 */
export function variants(domain) {
  const dot = domain.indexOf('.');
  if (dot < 1) return [];
  const name = domain.slice(0, dot);
  const tld = domain.slice(dot + 1);
  const names = new Set();
  for (let i = 0; i < name.length; i++) {
    names.add(name.slice(0, i) + name.slice(i + 1)); // missing letter
    names.add(name.slice(0, i) + name[i] + name.slice(i)); // doubled letter
    if (i < name.length - 1 && name[i] !== name[i + 1]) names.add(name.slice(0, i) + name[i + 1] + name[i] + name.slice(i + 2)); // swapped
  }
  for (const [from, to] of HOMOGLYPHS) {
    for (let i = name.indexOf(from); i !== -1; i = name.indexOf(from, i + 1)) names.add(name.slice(0, i) + to + name.slice(i + from.length));
  }
  const out = new Set();
  for (const n of names) if (n !== name && LABEL.test(n)) out.add(`${n}.${tld}`);
  for (const t of TLDS) if (t !== tld) out.add(`${name}.${t}`);
  return [...out].slice(0, MAX_VARIANTS);
}

/**
 * @param {string} domain
 * @returns {Promise<boolean | null>}  null when DNS could not answer
 */
export async function isRegistered(domain) {
  const result = await resolve(domain, 'NS');
  if (!result.ok) return null;
  return !result.nxdomain;
}
