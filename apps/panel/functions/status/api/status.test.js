import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetKeyCache } from '../../../../../packages/core/access.js';
import { createTestD1 } from '../../../../../test/d1.js';
import { AUD, claims, createSigner, TEAM } from '../../../../../test/jwt.js';
import * as customersRoute from '../../api/customers/index.js';
import * as customerRoute from '../../api/customers/[id]/index.js';
import * as shareRoute from '../../api/sites/[id]/share.js';
import * as sitesRoute from '../../api/sites/index.js';
import * as statusSites from './sites/index.js';
import * as statusSite from './sites/[id]/index.js';
import * as statusReport from './sites/[id]/report.js';

const STATUS_AUD = 'status-aud-456';
let signer;

beforeAll(async () => {
  signer = await createSigner();
});

describe('customer status page', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let owner;
  let customer;
  let stranger;
  let ownerOnStatus;

  beforeEach(async () => {
    resetKeyCache();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(signer.jwks)));
    db = createTestD1();
    const now = Date.now();
    owner = await signer.sign(claims(now));
    customer = await signer.sign(claims(now, { aud: [STATUS_AUD], email: 'Ali@Firma.com' }));
    stranger = await signer.sign(claims(now, { aud: [STATUS_AUD], email: 'veli@firma.com' }));
    ownerOnStatus = await signer.sign(claims(now, { aud: [STATUS_AUD] }));
  });

  function call(handler, { token, method = 'GET', body, params = {} } = {}) {
    const headers = { 'Content-Type': 'application/json', ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}) };
    const init = { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) };
    return handler({
      request: new Request('https://panel.example/x?tz=0', init),
      env: { DB: db, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, STATUS_ACCESS_AUD: STATUS_AUD },
      params,
      data: {},
    });
  }

  async function addSite(name) {
    const response = await call(sitesRoute.onRequestPost, { token: owner, method: 'POST', body: { name, url: `https://${name.toLowerCase()}.example` } });
    return (await response.json()).site;
  }

  it('lets the owner manage customers and share settings, and shows a customer only their sites', async () => {
    const shop = await addSite('Shop');
    const other = await addSite('Other');

    const created = await call(customersRoute.onRequestPost, { token: owner, method: 'POST', body: { label: 'Firma', email: 'ali@firma.com', site_ids: [shop.id] } });
    expect(created.status).toBe(201);
    const { customer: c } = await created.json();
    expect(c.email_hint).toBe('a***@firma.com');
    const listed = await (await call(customersRoute.onRequestGet, { token: owner })).json();
    expect(JSON.stringify(listed)).not.toContain('ali@firma.com');

    const duplicate = await call(customersRoute.onRequestPost, { token: owner, method: 'POST', body: { label: 'X', email: 'ALI@firma.com', site_ids: [] } });
    expect(await duplicate.json()).toEqual({ error: 'validation', fields: { email: 'duplicate' } });

    const sites = await (await call(statusSites.onRequestGet, { token: customer })).json();
    expect(sites.customer).toEqual({ label: 'Firma' });
    expect(sites.sites.map((s) => s.name)).toEqual(['Shop']);
    expect(JSON.stringify(sites)).not.toContain('shop.example');

    expect((await call(statusSite.onRequestGet, { token: customer, params: { id: String(shop.id) } })).status).toBe(200);
    expect((await call(statusSite.onRequestGet, { token: customer, params: { id: String(other.id) } })).status).toBe(404);
    expect((await call(statusReport.onRequestGet, { token: customer, params: { id: String(shop.id) } })).status).toBe(404);

    const share = await call(shareRoute.onRequestPut, { token: owner, method: 'PUT', params: { id: String(shop.id) }, body: { report: true } });
    expect((await share.json()).share.report).toBe(true);
    expect((await call(shareRoute.onRequestPut, { token: owner, method: 'PUT', params: { id: String(shop.id) }, body: { url: true } })).status).toBe(400);
    expect((await call(statusReport.onRequestGet, { token: customer, params: { id: String(shop.id) } })).status).toBe(200);

    expect((await call(customerRoute.onRequestPut, { token: owner, method: 'PUT', params: { id: String(c.id) }, body: { site_ids: [other.id] } })).status).toBe(200);
    expect((await (await call(statusSites.onRequestGet, { token: customer })).json()).sites.map((s) => s.name)).toEqual(['Other']);

    expect((await call(customerRoute.onRequestDelete, { token: owner, method: 'DELETE', params: { id: String(c.id) } })).status).toBe(200);
    expect((await call(statusSites.onRequestGet, { token: customer })).status).toBe(403);
  });

  it('keeps the dashboard and status page tokens apart', async () => {
    // A customer token never opens the dashboard API.
    expect((await call(customersRoute.onRequestGet, { token: customer })).status).toBe(401);
    expect((await call(shareRoute.onRequestGet, { token: customer, params: { id: '1' } })).status).toBe(401);
    // A dashboard token never opens the status API.
    expect((await call(statusSites.onRequestGet, { token: owner })).status).toBe(401);
    expect((await call(statusSites.onRequestGet, {})).status).toBe(401);
    // A valid status token for an email that is not a customer gets nothing.
    expect((await call(statusSites.onRequestGet, { token: stranger })).status).toBe(403);
    expect((await call(statusSites.onRequestGet, { token: ownerOnStatus })).status).toBe(403);
  });

  it('refuses the status API when its audience is not configured', async () => {
    const response = await statusSites.onRequestGet({
      request: new Request('https://panel.example/x', { headers: { 'Cf-Access-Jwt-Assertion': customer } }),
      env: { DB: db, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD },
      params: {},
      data: {},
    });
    expect(response.status).toBe(401);
  });
});
