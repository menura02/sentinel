import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUD, claims, createSigner, TEAM } from '../../test/jwt.js';
import { resetKeyCache, verifyAccess } from './access.js';

const now = Date.UTC(2026, 0, 1);
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
let signer;
let other;
let fetchMock;

const request = (token) => new Request('https://panel.example/api/x', { headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {} });

beforeAll(async () => {
  signer = await createSigner('key-1');
  other = await createSigner('key-1');
});

beforeEach(() => {
  resetKeyCache();
  fetchMock = vi.fn(async () => Response.json(signer.jwks));
  vi.stubGlobal('fetch', fetchMock);
});

describe('verifyAccess', () => {
  it('accepts a valid token and returns the email', async () => {
    expect(await verifyAccess(request(await signer.sign(claims(now))), env, now)).toEqual({ ok: true, email: 'me@example.com', client_id: null });
    expect(fetchMock).toHaveBeenCalledWith(`${TEAM}/cdn-cgi/access/certs`, expect.anything());
  });

  it('accepts a team domain without scheme or with a trailing slash', async () => {
    const token = await signer.sign(claims(now));
    expect((await verifyAccess(request(token), { ...env, ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com/' }, now)).ok).toBe(true);
  });

  it('caches the keys', async () => {
    const token = await signer.sign(claims(now));
    await verifyAccess(request(token), env, now);
    await verifyAccess(request(token), env, now + 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no token', null, 'missing_token'],
    ['a malformed token', 'abc.def', 'malformed_token'],
    ['garbage parts', 'a.b.c', 'malformed_token'],
  ])('rejects %s', async (_label, token, error) => {
    expect(await verifyAccess(request(token), env, now)).toEqual({ ok: false, error });
  });

  it('rejects a token signed by another key', async () => {
    expect(await verifyAccess(request(await other.sign(claims(now))), env, now)).toEqual({ ok: false, error: 'bad_signature' });
  });

  it('rejects an unknown key id and a non-RS256 algorithm', async () => {
    expect((await verifyAccess(request(await signer.sign(claims(now), { kid: 'nope' })), env, now)).error).toBe('unknown_key');
    expect((await verifyAccess(request(await signer.sign(claims(now), { alg: 'none' })), env, now)).error).toBe('bad_algorithm');
  });

  it('rejects wrong audience, issuer, expired and not-yet-valid tokens', async () => {
    const check = async (overrides) => (await verifyAccess(request(await signer.sign(claims(now, overrides))), env, now)).error;
    expect(await check({ aud: ['other'] })).toBe('bad_audience');
    expect(await check({ iss: 'https://evil.cloudflareaccess.com' })).toBe('bad_issuer');
    expect(await check({ exp: Math.floor(now / 1000) - 120 })).toBe('expired');
    expect(await check({ nbf: Math.floor(now / 1000) + 120 })).toBe('not_yet_valid');
  });

  it('accepts a string audience', async () => {
    expect((await verifyAccess(request(await signer.sign(claims(now, { aud: AUD }))), env, now)).ok).toBe(true);
  });

  it('fails closed when Access is not configured or keys cannot be fetched', async () => {
    const token = await signer.sign(claims(now));
    expect(await verifyAccess(request(token), {}, now)).toEqual({ ok: false, error: 'access_not_configured' });
    fetchMock.mockImplementation(async () => new Response('', { status: 500 }));
    expect(await verifyAccess(request(token), env, now)).toEqual({ ok: false, error: 'unknown_key' });
  });
});
