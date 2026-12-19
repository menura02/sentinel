import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { allowed, parseAdmins, roleFor } from './roles.js';
import { json, withAccess } from './http.js';
import { resetKeyCache, verifyAccess } from './access.js';
import { AUD, claims, createSigner, TEAM } from '../../test/jwt.js';
import { onRequestGet as me } from '../../apps/panel/functions/api/me.js';

describe('roles', () => {
  it('parses the admin list', () => {
    expect(parseAdmins(undefined)).toBeNull();
    expect(parseAdmins('  ')).toBeNull();
    expect(parseAdmins('Ops@Example.com, dev@example.com\nabc123.access')).toEqual(new Set(['ops@example.com', 'dev@example.com', 'abc123.access']));
  });

  it('makes everyone an admin until PANEL_ADMINS is set', () => {
    expect(roleFor({ email: 'a@example.com', client_id: null }, {})).toEqual({ role: 'admin', kind: 'user' });
    expect(roleFor({ email: null, client_id: 'x.access' }, {})).toEqual({ role: 'admin', kind: 'service' });
  });

  it('gives listed people and service tokens admin and everyone else viewer', () => {
    const env = { PANEL_ADMINS: 'ops@example.com abc.access' };
    expect(roleFor({ email: 'OPS@example.com', client_id: null }, env).role).toBe('admin');
    expect(roleFor({ email: 'client@example.com', client_id: null }, env).role).toBe('viewer');
    expect(roleFor({ email: null, client_id: 'abc.access' }, env)).toEqual({ role: 'admin', kind: 'service' });
    expect(roleFor({ email: null, client_id: 'other.access' }, env)).toEqual({ role: 'viewer', kind: 'service' });
    expect(roleFor({ email: null, client_id: null }, env).role).toBe('viewer');
  });

  it('lets viewers only read', () => {
    expect(allowed('viewer', 'GET')).toBe(true);
    expect(allowed('viewer', 'head')).toBe(true);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(allowed('viewer', method)).toBe(false);
      expect(allowed('admin', method)).toBe(true);
    }
  });
});

describe('withAccess with roles', () => {
  let signer;
  beforeAll(async () => {
    signer = await createSigner();
  });
  beforeEach(() => {
    resetKeyCache();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(signer.jwks)));
  });

  const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, PANEL_ADMINS: 'ops@example.com' };
  const request = async (method, overrides) =>
    new Request('https://panel.example/api/x', { method, headers: { 'Cf-Access-Jwt-Assertion': await signer.sign(claims(Date.now(), overrides)) } });

  it('reads a service token Client ID from common_name', async () => {
    const auth = await verifyAccess(await request('GET', { email: undefined, sub: '', common_name: 'abc.access' }), env);
    expect(auth).toEqual({ ok: true, email: null, client_id: 'abc.access' });
    const user = await verifyAccess(await request('GET', { common_name: 'ignored' }), env);
    expect(user).toEqual({ ok: true, email: 'me@example.com', client_id: null });
  });

  it('refuses changes from viewers before the handler runs, and passes the role on', async () => {
    const handler = vi.fn(async ({ access }) => json({ access }));
    const route = withAccess(handler);
    const viewerPost = await route({ request: await request('POST'), env });
    expect(viewerPost.status).toBe(403);
    expect(await viewerPost.json()).toEqual({ error: 'read_only' });
    expect(handler).not.toHaveBeenCalled();

    const viewerGet = await route({ request: await request('GET'), env });
    expect(await viewerGet.json()).toEqual({ access: { role: 'viewer', kind: 'user' } });
    const adminPost = await route({ request: await request('POST', { email: 'ops@example.com' }), env });
    expect(await adminPost.json()).toEqual({ access: { role: 'admin', kind: 'user' } });
  });

  it('tells the panel the role without the email', async () => {
    const response = await me({ request: await request('GET'), env, params: {}, data: {} });
    const body = await response.json();
    expect(body).toEqual({ role: 'viewer', kind: 'user' });
    expect(JSON.stringify(body)).not.toContain('@');
  });
});
