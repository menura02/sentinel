import { beforeEach, describe, expect, it } from 'vitest';
import { createTestD1 } from '../../test/d1.js';
import { getCustomerReport, getCustomerSiteDetail, listCustomerSites, summarizeFindings } from './customer-view.js';
import {
  createCustomer, deleteCustomer, findCustomer, getShare, hashEmail, listCustomers, maskEmail, normalizeEmail,
  setCustomerSites, setShare, SHARE_DEFAULTS, validateCustomerInput, validateShareInput,
} from './customers.js';
import { createSite } from './sites.js';

const DAY = 86_400_000;
const now = Date.UTC(2026, 5, 15, 12);

describe('customer email handling', () => {
  it('normalizes, hashes and masks addresses', async () => {
    expect(normalizeEmail('  Ali@Firma.COM ')).toBe('ali@firma.com');
    for (const bad of ['', 'ali', 'ali@', '@firma.com', 'a b@firma.com', 'ali@firma', 42, null]) expect(normalizeEmail(bad)).toBeNull();
    expect(await hashEmail('ali@firma.com')).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashEmail('ali@firma.com')).toBe(await hashEmail(normalizeEmail('ALI@firma.com ')));
    expect(maskEmail('ali@firma.com')).toBe('a***@firma.com');
  });

  it('validates customer and share input', () => {
    expect(validateCustomerInput({ label: ' Firma ', email: 'Ali@Firma.com', site_ids: [2, 2, 1] })).toEqual({
      ok: true, value: { label: 'Firma', email: 'ali@firma.com', site_ids: [2, 1] },
    });
    expect(validateCustomerInput({ label: '', email: 'x', site_ids: ['1'] })).toEqual({
      ok: false, errors: { label: 'required', email: 'invalid_email', site_ids: 'invalid' },
    });
    expect(validateCustomerInput({ label: 'x', email: 'a@b.co', site_ids: Array.from({ length: 21 }, (_, i) => i + 1) }).ok).toBe(false);
    expect(validateShareInput({ grade: true, ssl: false })).toEqual({ ok: true, value: { grade: true, ssl: false } });
    expect(validateShareInput({ url: true }).ok).toBe(false);
    expect(validateShareInput({ grade: 1 }).ok).toBe(false);
  });

  it('groups findings without their subjects', () => {
    const json = JSON.stringify([
      { kind: 'exposed_file', severity: 'high' }, { kind: 'exposed_file', severity: 'high' }, { kind: 'unsafe', severity: 'critical' },
    ]);
    expect(summarizeFindings(json)).toEqual([
      { kind: 'unsafe', severity: 'critical', count: 1 },
      { kind: 'exposed_file', severity: 'high', count: 2 },
    ]);
    expect(summarizeFindings(null)).toEqual([]);
  });
});

describe('customers and their view', () => {
  /** @type {ReturnType<typeof createTestD1>} */
  let db;
  let shop;
  let blog;
  let other;
  beforeEach(async () => {
    db = createTestD1();
    shop = await createSite(db, { name: 'Shop', url: 'https://shop.example/', interval_min: 5 }, now - 60 * DAY);
    blog = await createSite(db, { name: 'Blog', url: 'https://blog.example/', interval_min: 5 }, now - 60 * DAY);
    other = await createSite(db, { name: 'Other', url: 'https://other.example/', interval_min: 5 }, now - 60 * DAY);
  });

  async function addCustomer(siteIds, email = 'ali@firma.com') {
    const result = await createCustomer(db, { label: 'Firma', email, site_ids: siteIds }, now);
    if (!result.ok) throw new Error(result.error);
    return result.customer;
  }

  it('stores only a hash and a masked hint of the email', async () => {
    const customer = await addCustomer([shop.id]);
    expect(customer).toEqual({ id: customer.id, label: 'Firma', email_hint: 'a***@firma.com', site_ids: [shop.id] });
    const row = await db.prepare('SELECT * FROM customers').first();
    expect(JSON.stringify(row)).not.toContain('ali@firma.com');
    expect(row.email_hash).toBe(await hashEmail('ali@firma.com'));
    expect(await listCustomers(db)).toEqual([customer]);
  });

  it('rejects duplicates and unknown sites, and edits and removes customers', async () => {
    const customer = await addCustomer([shop.id]);
    expect(await createCustomer(db, { label: 'X', email: 'ali@firma.com', site_ids: [] }, now)).toEqual({ ok: false, error: 'duplicate' });
    expect(await createCustomer(db, { label: 'X', email: 'veli@firma.com', site_ids: [999] }, now)).toEqual({ ok: false, error: 'unknown_site' });
    expect(await setCustomerSites(db, customer.id, [blog.id, shop.id])).toBe('ok');
    expect((await listCustomers(db))[0].site_ids).toEqual([shop.id, blog.id].sort((a, b) => a - b));
    expect(await setCustomerSites(db, customer.id, [999])).toBe('unknown_site');
    expect(await setCustomerSites(db, 999, [])).toBe('not_found');
    expect(await deleteCustomer(db, customer.id)).toBe(true);
    expect(await db.prepare('SELECT COUNT(*) AS n FROM site_customers').first('n')).toBe(0);
  });

  it('finds a customer only by an exact (normalized) email', async () => {
    const customer = await addCustomer([shop.id]);
    expect(await findCustomer(db, 'ALI@firma.com')).toEqual({ id: customer.id, label: 'Firma' });
    expect(await findCustomer(db, 'veli@firma.com')).toBeNull();
    expect(await findCustomer(db, null)).toBeNull();
  });

  it('keeps share defaults until changed', async () => {
    expect(await getShare(db, shop.id)).toEqual(SHARE_DEFAULTS);
    expect(await setShare(db, shop.id, { grade: true, ssl: false })).toEqual({ ...SHARE_DEFAULTS, grade: true, ssl: false });
    expect(await setShare(db, shop.id, { report: true })).toEqual({ ...SHARE_DEFAULTS, grade: true, ssl: false, report: true });
    expect(await setShare(db, 999, { grade: true })).toBeNull();
  });

  async function seed() {
    const checks = db.prepare('INSERT INTO checks (site_id, ts, ok, status_code, response_ms) VALUES (?1, ?2, ?3, 200, ?4)');
    await db.batch([
      checks.bind(shop.id, now - 60_000, 1, 120),
      checks.bind(shop.id, now - 120_000, 0, null),
      checks.bind(shop.id, now - 3 * DAY, 1, 100),
      checks.bind(shop.id, now - 20 * DAY, 1, 100),
      checks.bind(other.id, now - 60_000, 1, 90),
    ]);
    await db
      .prepare(
        `INSERT INTO site_state (site_id, status, ssl_not_after, updated_at) VALUES (?1, 'UP', ?2, ?3)
         ON CONFLICT (site_id) DO UPDATE SET status = 'UP', ssl_not_after = excluded.ssl_not_after`,
      )
      .bind(shop.id, now + 40 * DAY + 1000, now)
      .run();
    await db
      .prepare("INSERT INTO integrations (type, site_id, config, metrics, created_at) VALUES ('domain_expiry', ?1, '{}', ?2, ?3)")
      .bind(shop.id, JSON.stringify({ expires_at: now + 200 * DAY + 1000, days_left: 200 }), now)
      .run();
    await db.prepare("INSERT INTO scores (site_id, day, grade, points, issues) VALUES (?1, '2026-06-15', 'B', 85, '[]')").bind(shop.id).run();
    await db
      .prepare("INSERT INTO findings (site_id, kind, subject, severity, first_seen, last_seen) VALUES (?1, 'exposed_file', '/.env', 'high', ?2, ?2)")
      .bind(shop.id, now)
      .run();
    await db
      .prepare("INSERT INTO incidents (site_id, kind, cause, opened_at, closed_at) VALUES (?1, 'down', 'HTTP 500', ?2, ?3)")
      .bind(shop.id, now - 2 * DAY, now - 2 * DAY + 600_000)
      .run();
  }

  it('lists only the customer’s sites with the shared fields', async () => {
    await seed();
    const customer = await addCustomer([shop.id]);
    let [site] = await listCustomerSites(db, customer.id, now);
    expect(site).toEqual({
      id: shop.id, name: 'Shop', status: 'UP', uptime_24h: 50, uptime_7d: 66.66, uptime_30d: 75,
      share: { uptime: true, response: true, incidents: true, report: false }, ssl_days: 40, domain_days: 200,
    });
    expect(JSON.stringify(site)).not.toContain('shop.example');

    await setShare(db, shop.id, { ssl: false, domain: false, grade: true, findings: true });
    [site] = await listCustomerSites(db, customer.id, now);
    expect(site.ssl_days).toBeUndefined();
    expect(site.domain_days).toBeUndefined();
    expect(site.grade).toBe('B');
    expect(site.findings).toEqual([{ kind: 'exposed_file', severity: 'high', count: 1 }]);
    expect(JSON.stringify(site)).not.toContain('.env');

    await setShare(db, shop.id, { uptime: false });
    [site] = await listCustomerSites(db, customer.id, now);
    expect(site).not.toHaveProperty('uptime_24h');
    expect(site).not.toHaveProperty('uptime_30d');

    expect(await listCustomerSites(db, 999, now)).toEqual([]);
  });

  it('serves detail and report only for the customer’s own sites and shared parts', async () => {
    await seed();
    const customer = await addCustomer([shop.id]);
    expect(await getCustomerSiteDetail(db, customer.id, other.id, now, 0)).toBeNull();

    let detail = await getCustomerSiteDetail(db, customer.id, shop.id, now, 0);
    expect(detail.uptime).toHaveLength(30);
    expect(detail.response.length).toBeGreaterThan(0);
    expect(detail.incidents).toEqual([{ opened_at: now - 2 * DAY, closed_at: now - 2 * DAY + 600_000, duration_ms: 600_000 }]);
    expect(JSON.stringify(detail)).not.toContain('HTTP 500');

    await setShare(db, shop.id, { uptime: false, response: false, incidents: false });
    detail = await getCustomerSiteDetail(db, customer.id, shop.id, now, 0);
    expect(detail).toEqual({});
    await setShare(db, shop.id, { uptime: true });

    expect(await getCustomerReport(db, customer.id, shop.id, now)).toBe('not_shared');
    expect(await getCustomerReport(db, customer.id, other.id, now)).toBe('not_found');
    await setShare(db, shop.id, { report: true });
    const report = await getCustomerReport(db, customer.id, shop.id, now);
    expect(report).toMatchObject({ month: '2026-05' });
    expect(report.security).toBeUndefined();
    expect(report.grade).toBeUndefined();
    expect(report).toHaveProperty('uptime');
    await setShare(db, shop.id, { grade: true, uptime: false });
    const limited = await getCustomerReport(db, customer.id, shop.id, now);
    expect(limited).toHaveProperty('grade');
    expect(limited).not.toHaveProperty('uptime');
    expect(limited).not.toHaveProperty('downtime_ms');
  });
});
