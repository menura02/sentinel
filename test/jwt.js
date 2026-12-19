/**
 * Test helpers for Cloudflare Access JWTs: an RSA key pair, its JWKS document and
 * a token signer. Used only in tests.
 */
export const TEAM = 'https://team.cloudflareaccess.com';
export const AUD = 'aud-tag-123';

const b64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = (text) => b64url(new TextEncoder().encode(text));

/** @param {string} kid */
export async function createSigner(kid = 'key-1') {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    jwks: { keys: [{ kid, kty: 'RSA', alg: 'RS256', use: 'sig', n: jwk.n, e: jwk.e }] },
    /** @param {Record<string, unknown>} claims @param {Record<string, unknown>} [header] */
    async sign(claims, header = {}) {
      const head = b64urlText(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT', ...header }));
      const body = b64urlText(JSON.stringify(claims));
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
      return `${head}.${body}.${b64url(sig)}`;
    },
  };
}

/** Valid claims for the given time (epoch ms). */
export function claims(now, overrides = {}) {
  const s = Math.floor(now / 1000);
  return { aud: [AUD], iss: TEAM, email: 'me@example.com', iat: s, nbf: s, exp: s + 3600, ...overrides };
}
