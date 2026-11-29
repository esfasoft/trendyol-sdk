import { describe, expect, it, vi } from 'vitest';
import {
  SlidingWindowLimiter,
  TrendyolApiError,
  TrendyolClient,
  TrendyolNetworkError,
  TrendyolTimeoutError,
  TRENDYOL_STAGE_BASE_URL,
  parseRetryAfterMs,
  type TrendyolClientOptions,
} from '../src/index.js';

type Call = { url: string; init: RequestInit };

function mockFetch(responses: Array<Response | Error>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...responses];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const next = queue.shift();
    if (!next) throw new Error('no more mock responses');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetch: fn, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function client(fetchImpl: typeof fetch, extra: Partial<TrendyolClientOptions> = {}): TrendyolClient {
  return new TrendyolClient({
    apiKey: 'key',
    apiSecret: 'secret',
    sellerId: 12345,
    fetch: fetchImpl,
    sleep: async () => undefined,
    rateLimit: { limiter: new SlidingWindowLimiter(), barcodeLimiter: new SlidingWindowLimiter() },
    ...extra,
  });
}

describe('TrendyolClient', () => {
  it('requires credentials', () => {
    expect(() => new TrendyolClient({ apiKey: '', apiSecret: 's', sellerId: 1 })).toThrow(/apiKey/);
  });

  it('sends Basic auth, User-Agent and JSON headers', async () => {
    const { fetch, calls } = mockFetch([json({ ok: true })]);
    const c = client(fetch, { integrationName: 'MyShop' });
    await expect(c.get('/integration/product/brands')).resolves.toEqual({ ok: true });

    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe(`Basic ${Buffer.from('key:secret').toString('base64')}`);
    expect(headers['User-Agent']).toBe('12345 - MyShop');
    expect(headers['Accept']).toBe('application/json');
    expect(calls[0]!.url).toBe('https://apigw.trendyol.com/integration/product/brands');
  });

  it('defaults integration name to SelfIntegration', async () => {
    const { fetch, calls } = mockFetch([json({})]);
    await client(fetch).get('/x');
    expect((calls[0]!.init.headers as Record<string, string>)['User-Agent']).toBe(
      '12345 - SelfIntegration',
    );
  });

  it('builds query strings, joins arrays and skips empty values', async () => {
    const { fetch, calls } = mockFetch([json({})]);
    await client(fetch, { baseUrl: TRENDYOL_STAGE_BASE_URL }).get('/orders', {
      query: { page: 0, size: 50, status: ['Created', 'Picking'], missing: undefined, nil: null },
    });
    const url = new URL(calls[0]!.url);
    expect(url.origin).toBe(TRENDYOL_STAGE_BASE_URL);
    expect(url.searchParams.get('page')).toBe('0');
    expect(url.searchParams.get('status')).toBe('Created,Picking');
    expect(url.searchParams.has('missing')).toBe(false);
    expect(url.searchParams.has('nil')).toBe(false);
  });

  it('serialises JSON bodies', async () => {
    const { fetch, calls } = mockFetch([json({ batchRequestId: 'b1' })]);
    await client(fetch).post('/integration/inventory/sellers/12345/products/price-and-inventory', {
      items: [{ barcode: 'A', quantity: 1 }],
    });
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.body).toBe('{"items":[{"barcode":"A","quantity":1}]}');
    expect((calls[0]!.init.headers as Record<string, string>)['Content-Type']).toBe(
      'application/json',
    );
  });

  it('returns undefined for an empty body', async () => {
    const { fetch } = mockFetch([new Response(null, { status: 204 })]);
    await expect(client(fetch).delete('/x')).resolves.toBeUndefined();
  });

  it('throws TrendyolApiError with the Trendyol error message', async () => {
    const { fetch } = mockFetch([
      json({ errors: [{ key: 'x', message: 'Barcode not found' }] }, 400),
    ]);
    const err = await client(fetch).get('/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TrendyolApiError);
    const e = err as TrendyolApiError;
    expect(e.status).toBe(400);
    expect(e.message).toContain('Barcode not found');
    expect(e.isAuthError).toBe(false);
  });

  it('flags auth and User-Agent errors', async () => {
    const { fetch } = mockFetch([json({}, 401), new Response('bad agent', { status: 556 })]);
    const c = client(fetch);
    const a = (await c.get('/x').catch((e: unknown) => e)) as TrendyolApiError;
    const b = (await c.get('/x').catch((e: unknown) => e)) as TrendyolApiError;
    expect(a.isAuthError).toBe(true);
    expect(b.isUserAgentError).toBe(true);
    expect(b.body).toBe('bad agent');
  });

  it('retries 429 using Retry-After, then succeeds', async () => {
    const sleep = vi.fn(async () => undefined);
    const { fetch, calls } = mockFetch([
      json({}, 429, { 'retry-after': '3' }),
      json({ ok: 1 }),
    ]);
    await expect(client(fetch, { sleep }).get('/x')).resolves.toEqual({ ok: 1 });
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledWith(3000);
  });

  it('gives up after max429Retries', async () => {
    const { fetch, calls } = mockFetch([json({}, 429), json({}, 429), json({}, 429)]);
    const err = (await client(fetch, { max429Retries: 2 })
      .get('/x')
      .catch((e: unknown) => e)) as TrendyolApiError;
    expect(err.status).toBe(429);
    expect(calls).toHaveLength(3);
  });

  it('wraps network failures', async () => {
    const { fetch } = mockFetch([new Error('ECONNRESET')]);
    await expect(client(fetch).get('/x')).rejects.toBeInstanceOf(TrendyolNetworkError);
  });

  it('times out slow requests', async () => {
    const slow = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as typeof fetch;
    await expect(client(slow, { timeoutMs: 20 }).get('/x')).rejects.toBeInstanceOf(
      TrendyolTimeoutError,
    );
  });

  it('passes through caller aborts without wrapping them as timeouts', async () => {
    const slow = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted by caller')));
      })) as typeof fetch;
    const ac = new AbortController();
    const p = client(slow).get('/x', { signal: ac.signal });
    ac.abort();
    const err = await p.catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(TrendyolTimeoutError);
    expect(err).not.toBeInstanceOf(TrendyolNetworkError);
  });
});

describe('parseRetryAfterMs', () => {
  it('parses seconds, dates and caps long waits', () => {
    expect(parseRetryAfterMs('5')).toBe(5000);
    expect(parseRetryAfterMs('9999')).toBe(120_000);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:10 GMT', now)).toBe(10_000);
    expect(parseRetryAfterMs(null)).toBeNull();
    expect(parseRetryAfterMs('soon')).toBeNull();
  });
});
