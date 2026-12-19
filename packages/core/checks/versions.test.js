import { describe, expect, it } from 'vitest';
import { check, findVersionLeaks } from './versions.js';

describe('version leaks', () => {
  it('flags a Server header with a version and any X-Powered-By', () => {
    const headers = new Headers({ Server: 'Apache/2.4.41 (Ubuntu)', 'X-Powered-By': 'PHP/8.1.2', 'X-AspNet-Version': '4.0.30319' });
    expect(findVersionLeaks(headers)).toEqual([
      { header: 'Server', value: 'Apache/2.4.41 (Ubuntu)' },
      { header: 'X-Powered-By', value: 'PHP/8.1.2' },
      { header: 'X-AspNet-Version', value: '4.0.30319' },
    ]);
  });

  it('accepts a bare server name', () => {
    expect(findVersionLeaks(new Headers({ Server: 'cloudflare' }))).toEqual([]);
    expect(findVersionLeaks(new Headers({ Server: 'nginx' }))).toEqual([]);
  });

  it('clips long values', () => {
    expect(findVersionLeaks(new Headers({ 'X-Powered-By': 'x'.repeat(500) }))[0].value).toHaveLength(100);
  });

  it('is not evaluated without a response', async () => {
    expect(await check({ url: 'https://a.example' }, {}, { page: { status: null, responseMs: 0, fetchError: 'network', headers: null, body: null } }))
      .toEqual({ ok: true, metrics: { leaks: null }, findings: [] });
  });
});
