/**
 * Refuses a site whose name points into a private network. A name that cannot
 * be looked up is let through: the daily DNS check looks again.
 */
import { resolve, RR } from '../integrations/doh.js';
import { hostOf } from '../security/dns.js';
import { isPublicAddress } from './address.js';

/**
 * @param {string} url
 * @returns {Promise<boolean>}
 */
export async function resolvesPrivately(url) {
  const host = hostOf(url);
  if (!host) return false;
  const lookups = await Promise.all([resolve(host, 'A'), resolve(host, 'AAAA')]);
  return lookups.some((l) => l.ok && l.answers.some((a) => (a.type === RR.A || a.type === RR.AAAA) && !isPublicAddress(a.data)));
}
