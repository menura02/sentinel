import { describe, expect, it, vi } from 'vitest';
import { API, isEligible, measurementBody, secondOpinion } from './second-location.js';

const sleep = async () => {};
const finished = (statusCode, country = 'DE', city = 'Frankfurt') => ({ probe: { country, city }, result: { status: 'finished', statusCode } });
const failed = (country = 'US', city = 'Ashburn') => ({ probe: { country, city }, result: { status: 'failed' } });

/** fetch mock: POST answers 202 with an id; GETs answer the given measurements in turn. */
function globalping(measurements, postStatus = 202) {
  const queue = [...measurements];
  return vi.fn(async (url, init) => {
    if (init?.method === 'POST') return postStatus === 202 ? Response.json({ id: 'abc123', probesCount: 2 }, { status: 202 }) : new Response('', { status: postStatus });
    return Response.json(queue.shift() ?? { status: 'in-progress', results: [] });
  });
}

describe('measurement request', () => {
  it('builds an HTTP measurement for the site URL', () => {
    expect(measurementBody('https://shop.example/health?x=1', 'GET')).toEqual({
      type: 'http',
      target: 'shop.example',
      limit: 2,
      measurementOptions: { request: { path: '/health', query: 'x=1', method: 'GET' }, protocol: 'HTTPS', port: 443 },
    });
    expect(measurementBody('http://shop.example:8080/', 'HEAD').measurementOptions).toEqual({
      request: { path: '/', query: undefined, method: 'HEAD' },
      protocol: 'HTTP',
      port: 8080,
    });
  });

  it('is used only for checks that send nothing private', () => {
    expect(isEligible({ url: 'https://a.example' })).toBe(true);
    expect(isEligible({ url: 'https://a.example', http_method: 'HEAD' })).toBe(true);
    expect(isEligible({ url: 'https://a.example', http_method: 'POST' })).toBe(false);
    expect(isEligible({ url: 'https://a.example', auth_secret: 'CHECK_X' })).toBe(false);
    expect(isEligible({ url: 'https://a.example', request_headers: '{"A":"1"}' })).toBe(false);
  });
});

describe('secondOpinion', () => {
  it('says up when a probe gets an answer that counts as up, and sends the token', async () => {
    const fetchMock = globalping([{ status: 'in-progress', results: [] }, { status: 'finished', results: [failed(), finished(200)] }]);
    vi.stubGlobal('fetch', fetchMock);
    const opinion = await secondOpinion({ url: 'https://shop.example/' }, { GLOBALPING_TOKEN: 'tok' }, { sleep });
    expect(opinion).toEqual({
      verdict: 'up',
      probes: [{ country: 'US', city: 'Ashburn', status: null }, { country: 'DE', city: 'Frankfurt', status: 200 }],
      requests: 3,
    });
    expect(fetchMock.mock.calls[0][0]).toBe(API);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok');
    expect(fetchMock.mock.calls[1][0]).toBe(`${API}/abc123`);
  });

  it('says down when every probe fails or gets an error status', async () => {
    vi.stubGlobal('fetch', globalping([{ status: 'finished', results: [failed(), finished(503)] }]));
    expect((await secondOpinion({ url: 'https://shop.example/' }, {}, { sleep })).verdict).toBe('down');
  });

  it('uses the site\'s expected status', async () => {
    vi.stubGlobal('fetch', globalping([{ status: 'finished', results: [finished(404)] }]));
    expect((await secondOpinion({ url: 'https://shop.example/', expected_status: '404' }, {}, { sleep })).verdict).toBe('up');
  });

  it('is unavailable when Globalping refuses, fails or never finishes, within four requests', async () => {
    vi.stubGlobal('fetch', globalping([], 429));
    expect(await secondOpinion({ url: 'https://shop.example/' }, {}, { sleep })).toEqual({ verdict: 'unavailable', probes: [], requests: 1 });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('network'); }));
    expect((await secondOpinion({ url: 'https://shop.example/' }, {}, { sleep })).verdict).toBe('unavailable');
    const slow = globalping([]);
    vi.stubGlobal('fetch', slow);
    expect(await secondOpinion({ url: 'https://shop.example/' }, {}, { sleep })).toEqual({ verdict: 'unavailable', probes: [], requests: 4 });
  });
});
