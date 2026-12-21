/**
 * Which hosts Sentinel may send a request to. Monitored sites must be on the
 * public internet: loopback, private, link-local and other special addresses,
 * and names that only resolve inside a network, are refused.
 */

const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp', '.home'];

/** @param {string} ip  dotted IPv4 */
function publicIpv4(ip) {
  const [a, b, c, d] = ip.split('.').map(Number);
  if ([a, b, c, d].some((n) => !(n >= 0 && n <= 255))) return false;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || (b === 0 && c === 0))) return false;
  return !(a === 198 && (b === 18 || b === 19));
}

/**
 * Only global unicast (2000::/3) counts, without the ranges that carry an IPv4
 * address inside (6to4 and Teredo). Mapped addresses fall outside it.
 * @param {string} ip  lower-case IPv6 without brackets
 */
function publicIpv6(ip) {
  const [first, second] = ip.split(':');
  if (!/^[23][0-9a-f]{3}$/.test(first)) return false;
  return first !== '2002' && !(first === '2001' && (second === '' || second === '0'));
}

/**
 * The host as a URL parser reads it, so other spellings of an address
 * (`127.1`, `0x7f.0.0.1`, `2130706433`) are recognised. IPv6 comes back
 * without brackets. Null when it is not a valid host.
 * @param {string} host
 */
export function canonicalHost(host) {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (!/^[^\s/?#@\\[\]]+$/.test(bare)) return null;
  try {
    const name = new URL(`http://${bare.includes(':') ? `[${bare}]` : bare}/`).hostname.toLowerCase().replace(/\.$/, '');
    return name.startsWith('[') ? name.slice(1, -1) : name || null;
  } catch {
    return null;
  }
}

/** @param {string} address  an IP address, as in a DNS answer */
export function isPublicAddress(address) {
  const ip = canonicalHost(address.trim());
  if (!ip) return false;
  return ip.includes(':') ? publicIpv6(ip) : /^\d+(\.\d+){3}$/.test(ip) && publicIpv4(ip);
}

/** @param {string} host  a host name or IP address */
export function isPublicHost(host) {
  const name = canonicalHost(host);
  if (!name) return false;
  if (name.includes(':') || /^\d+(\.\d+){3}$/.test(name)) return isPublicAddress(name);
  return name.includes('.') && !PRIVATE_SUFFIXES.some((s) => name.endsWith(s));
}

/**
 * True for http:// and https:// URLs with a public host.
 * @param {string} url
 */
export function isPublicUrl(url) {
  try {
    const { protocol, hostname } = new URL(url);
    return (protocol === 'http:' || protocol === 'https:') && isPublicHost(hostname);
  } catch {
    return false;
  }
}
