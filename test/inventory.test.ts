import { describe, expect, it } from 'vitest';
import {
  SlidingWindowLimiter,
  TrendyolClient,
  TrendyolRateLimitError,
  getTrendyolBatchItemResults,
  type TrendyolPriceInventoryItem,
  type TrendyolClientOptions,
} from '../src/index.js';

type Call = { url: URL; method: string; body: { items: TrendyolPriceInventoryItem[] } };

function mockFetch(): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
      body: JSON.parse(String(init?.body ?? '{}')),
    });
    return new Response(JSON.stringify({ batchRequestId: `b-${calls.length}` }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

function client(fetchImpl: typeof fetch, rate: TrendyolClientOptions['rateLimit'] = {}): TrendyolClient {
  return new TrendyolClient({
    apiKey: 'key',
    apiSecret: 'secret',
    sellerId: 12345,
    fetch: fetchImpl,
    sleep: async () => undefined,
    rateLimit:
      rate === false
        ? false
        : { limiter: new SlidingWindowLimiter(), barcodeLimiter: new SlidingWindowLimiter(), ...rate },
  });
}

const PATH = '/integration/inventory/sellers/12345/products/price-and-inventory';

describe('client.inventory.update', () => {
  it('posts items to price-and-inventory and returns the batch id', async () => {
    const { fetch, calls } = mockFetch();
    const items = [
      { barcode: ' A ', quantity: 3 },
      { barcode: 'B', salePrice: 99.9, listPrice: 120 },
    ];
    await expect(client(fetch).inventory.update(items)).resolves.toEqual({ batchRequestId: 'b-1' });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.pathname).toBe(PATH);
    expect(calls[0]!.body.items).toEqual([
      { barcode: 'A', quantity: 3 },
      { barcode: 'B', salePrice: 99.9, listPrice: 120 },
    ]);
  });

  it.each([
    [[], /at least one/],
    [[{ barcode: '', quantity: 1 }], /no barcode/],
    [[{ barcode: 'A' }], /none of quantity/],
    [[{ barcode: 'A', quantity: -1 }], /whole number/],
    [[{ barcode: 'A', quantity: 1.5 }], /whole number/],
    [[{ barcode: 'A', salePrice: 0 }], /positive/],
    [[{ barcode: 'A', listPrice: Number.NaN }], /positive/],
    [[{ barcode: 'A', salePrice: 200, listPrice: 100 }], /greater than listPrice/],
  ] as const)('rejects invalid items before sending (%j)', async (items, message) => {
    const { fetch, calls } = mockFetch();
    await expect(client(fetch).inventory.update(items as unknown as TrendyolPriceInventoryItem[])).rejects.toThrow(
      message,
    );
    expect(calls).toHaveLength(0);
  });

  it('refuses more than 1000 items in one request', async () => {
    const { fetch, calls } = mockFetch();
    const items = Array.from({ length: 1001 }, (_, i) => ({ barcode: `b${i}`, quantity: 1 }));
    await expect(client(fetch).inventory.update(items)).rejects.toThrow(/at most 1000/);
    expect(calls).toHaveLength(0);
  });

  it('applies the per-barcode price limit to priced items only', async () => {
    const { fetch, calls } = mockFetch();
    const c = client(fetch, { maxWaitMs: 0 });
    for (let i = 0; i < 40; i++) await c.inventory.update([{ barcode: 'S', quantity: i }]);
    for (let i = 0; i < 30; i++) await c.inventory.update([{ barcode: 'P', salePrice: 10 }]);
    await expect(c.inventory.update([{ barcode: 'P', salePrice: 10 }])).rejects.toBeInstanceOf(
      TrendyolRateLimitError,
    );
    expect(calls).toHaveLength(70);
  });
});

describe('client.inventory.updateAll', () => {
  it('splits into requests and returns every batch id', async () => {
    const { fetch, calls } = mockFetch();
    const items = Array.from({ length: 2500 }, (_, i) => ({ barcode: `b${i}`, quantity: 1 }));
    const refs = await client(fetch).inventory.updateAll(items);
    expect(refs).toEqual([{ batchRequestId: 'b-1' }, { batchRequestId: 'b-2' }, { batchRequestId: 'b-3' }]);
    expect(calls.map((c) => c.body.items.length)).toEqual([1000, 1000, 500]);
  });

  it('honours a smaller chunk size and caps it at 1000', async () => {
    const { fetch, calls } = mockFetch();
    const items = Array.from({ length: 5 }, (_, i) => ({ barcode: `b${i}`, quantity: 1 }));
    await client(fetch).inventory.updateAll(items, { chunkSize: 2 });
    expect(calls.map((c) => c.body.items.length)).toEqual([2, 2, 1]);

    calls.length = 0;
    const many = Array.from({ length: 1500 }, (_, i) => ({ barcode: `b${i}`, quantity: 1 }));
    await client(fetch).inventory.updateAll(many, { chunkSize: 5000 });
    expect(calls.map((c) => c.body.items.length)).toEqual([1000, 500]);
  });

  it('validates every item before the first request', async () => {
    const { fetch, calls } = mockFetch();
    const items = [
      ...Array.from({ length: 1500 }, (_, i) => ({ barcode: `b${i}`, quantity: 1 })),
      { barcode: 'bad', quantity: -5 },
    ];
    await expect(client(fetch).inventory.updateAll(items)).rejects.toThrow(/whole number/);
    expect(calls).toHaveLength(0);
  });
});

describe('getTrendyolBatchItemResults', () => {
  it('returns settled items per barcode and skips unknown or in-progress ones', () => {
    expect(
      getTrendyolBatchItemResults({
        items: [
          { status: 'SUCCESS', requestItem: { barcode: 'A' } },
          { status: 'FAILED', failureReasons: ['Stok negatif olamaz'], requestItem: { barcode: 'B' } },
          { status: 'IN_PROGRESS', requestItem: { barcode: 'C' } },
          { status: 'SUCCESS', requestItem: {} },
        ],
      }),
    ).toEqual([
      { barcode: 'A', ok: true, reasons: [] },
      { barcode: 'B', ok: false, reasons: ['Stok negatif olamaz'] },
    ]);
    expect(getTrendyolBatchItemResults({})).toEqual([]);
  });
});
