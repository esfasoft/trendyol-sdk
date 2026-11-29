import { describe, expect, it } from 'vitest';
import {
  SlidingWindowLimiter,
  TrendyolApiError,
  TrendyolClient,
  getTrendyolBatchFailures,
  type TrendyolProductCreateItem,
} from '../src/index.js';

type Call = { url: URL; method: string; body: unknown };
type Handler = (call: Call) => { status?: number; body?: unknown };

function routeFetch(routes: Record<string, Handler>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const call: Call = { url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const handler = routes[`${method} ${url.pathname}`];
    if (!handler) return new Response(JSON.stringify({ errors: [{ message: 'not found' }] }), { status: 404 });
    const { status = 200, body } = handler(call);
    return new Response(body === undefined ? '' : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

function client(fetchImpl: typeof fetch): TrendyolClient {
  return new TrendyolClient({
    apiKey: 'key',
    apiSecret: 'secret',
    sellerId: 12345,
    fetch: fetchImpl,
    sleep: async () => undefined,
    rateLimit: { limiter: new SlidingWindowLimiter(), barcodeLimiter: new SlidingWindowLimiter() },
  });
}

const P = '/integration/product/sellers/12345';
const batch = (): { body: unknown } => ({ body: { batchRequestId: 'b-1' } });

const createItem: TrendyolProductCreateItem = {
  barcode: 'ABC-1',
  title: 'Örnek Ürün',
  productMainId: 'MODEL-1',
  brandId: 7,
  categoryId: 411,
  quantity: 5,
  stockCode: 'ABC-1',
  dimensionalWeight: 1,
  description: 'Açıklama.',
  currencyType: 'TRY',
  listPrice: 249.9,
  salePrice: 199.9,
  vatRate: 20,
  images: [{ url: 'https://example.com/1.jpg' }],
  attributes: [{ attributeId: 47, attributeValueId: 1 }],
};

describe('client.products writes', () => {
  it('creates products on the v2 path and returns the batch id', async () => {
    const { fetch, calls } = routeFetch({ [`POST ${P}/v2/products`]: batch });
    await expect(client(fetch).products.create([createItem])).resolves.toEqual({ batchRequestId: 'b-1' });
    expect(calls[0]!.body).toEqual({ items: [createItem] });
  });

  it.each([
    ['updateUnapproved', 'POST', 'unapproved-bulk-update', [{ barcode: 'A', title: 'x' }]],
    ['updateContent', 'POST', 'content-bulk-update', [{ contentId: 9, title: 'x' }]],
    ['updateVariants', 'POST', 'variant-bulk-update', [{ barcode: 'A', vatRate: 10 }]],
    ['updateDeliveryInfo', 'POST', 'delivery-info-bulk-update', [{ barcode: 'A', deliveryOptions: { deliveryDuration: 2 } }]],
    ['setArchived', 'PUT', 'archive-state', [{ barcode: 'A', archived: true }]],
  ] as const)('%s sends items to %s %s', async (method, http, suffix, items) => {
    const { fetch, calls } = routeFetch({ [`${http} ${P}/products/${suffix}`]: batch });
    const api = client(fetch).products as unknown as Record<string, (i: unknown) => Promise<unknown>>;
    await expect(api[method]!(items)).resolves.toEqual({ batchRequestId: 'b-1' });
    expect(calls[0]!.body).toEqual({ items });
  });

  it('deletes by barcode with items in the body', async () => {
    const { fetch, calls } = routeFetch({ [`DELETE ${P}/products`]: batch });
    await client(fetch).products.delete(['A', 'B']);
    expect(calls[0]!.body).toEqual({ items: [{ barcode: 'A' }, { barcode: 'B' }] });
  });

  it('refuses empty and oversized batches before calling the API', async () => {
    const { fetch, calls } = routeFetch({});
    const p = client(fetch).products;
    await expect(p.create([])).rejects.toThrow(/at least one/);
    await expect(p.delete(Array.from({ length: 1001 }, (_, i) => `b${i}`))).rejects.toThrow(/at most 1000/);
    await expect(
      p.updateDeliveryInfo(Array.from({ length: 501 }, () => ({ barcode: 'A', deliveryOptions: {} }))),
    ).rejects.toThrow(/at most 500/);
    expect(calls).toHaveLength(0);
  });

  it('throws when the response has no batchRequestId', async () => {
    const { fetch } = routeFetch({ [`PUT ${P}/products/archive-state`]: () => ({ body: {} }) });
    await expect(client(fetch).products.setArchived([{ barcode: 'A', archived: false }])).rejects.toThrow(
      /batchRequestId/,
    );
  });
});

describe('batch requests', () => {
  it('reads a batch result and lists failed items with their barcode', async () => {
    const result = {
      batchRequestId: 'b-1',
      status: 'COMPLETED',
      items: [
        { status: 'SUCCESS', requestItem: { barcode: 'A' } },
        { status: 'FAILED', failureReasons: ['Geçersiz kategori'], requestItem: { barcode: 'B' } },
        { status: 'FAILED', requestItem: {} },
      ],
    };
    const { fetch } = routeFetch({ [`GET ${P}/products/batch-requests/b-1`]: () => ({ body: result }) });
    const res = await client(fetch).products.getBatchRequest('b-1');
    expect(res.status).toBe('COMPLETED');
    const failures = getTrendyolBatchFailures(res);
    expect(failures.map((f) => [f.barcode, f.reasons])).toEqual([
      ['B', ['Geçersiz kategori']],
      [undefined, []],
    ]);
  });

  it('waits until the batch leaves IN_PROGRESS', async () => {
    const statuses = ['IN_PROGRESS', 'IN_PROGRESS', 'COMPLETED'];
    const { fetch, calls } = routeFetch({
      [`GET ${P}/products/batch-requests/b-1`]: () => ({ body: { status: statuses.shift() } }),
    });
    const sleeps: number[] = [];
    const res = await client(fetch).products.waitForBatchRequest('b-1', {
      intervalMs: 10,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(res.status).toBe('COMPLETED');
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([10, 10]);
  });

  it('returns the last result when the wait times out', async () => {
    const { fetch } = routeFetch({
      [`GET ${P}/products/batch-requests/b-1`]: () => ({ body: { status: 'IN_PROGRESS' } }),
    });
    const res = await client(fetch).products.waitForBatchRequest('b-1', { intervalMs: 50, timeoutMs: 0 });
    expect(res.status).toBe('IN_PROGRESS');
  });
});

describe('client.products reads', () => {
  it('reads one product state and returns null on 404', async () => {
    const { fetch, calls } = routeFetch({
      [`GET ${P}/product/A%2F1`]: () => ({ body: { barcode: 'A/1', approved: true, contentId: 9 } }),
    });
    const p = client(fetch).products;
    await expect(p.getByBarcode('A/1')).resolves.toMatchObject({ approved: true, contentId: 9 });
    await expect(p.getByBarcode('missing')).resolves.toBeNull();
    expect(calls).toHaveLength(2);
  });

  it('rethrows non-404 errors and refuses control characters', async () => {
    const { fetch, calls } = routeFetch({ [`GET ${P}/product/A`]: () => ({ status: 500, body: {} }) });
    const p = client(fetch).products;
    await expect(p.getByBarcode('A')).rejects.toBeInstanceOf(TrendyolApiError);
    const before = calls.length;
    await expect(p.getByBarcode('A\u0007B')).rejects.toThrow(/control character/);
    expect(calls).toHaveLength(before);
  });

  it('caps filter page size and sends filters', async () => {
    const { fetch, calls } = routeFetch({
      [`GET ${P}/products/approved`]: () => ({ body: { content: [{ contentId: 1 }], totalElements: 1 } }),
      [`GET ${P}/products/unapproved`]: () => ({ body: {} }),
    });
    const p = client(fetch).products;
    const page = await p.getApproved({ size: 500, barcode: 'A', brandIds: [1, 2] });
    expect(page.content).toEqual([{ contentId: 1 }]);
    const q = calls[0]!.url.searchParams;
    expect(q.get('size')).toBe('100');
    expect(q.get('page')).toBe('0');
    expect(q.get('barcode')).toBe('A');
    expect(q.get('brandIds')).toBe('1,2');

    await expect(p.getUnapproved({ size: 5000, nextPageToken: 't1' })).resolves.toEqual({ content: [] });
    const q2 = calls[1]!.url.searchParams;
    expect(q2.get('size')).toBe('1000');
    expect(q2.get('nextPageToken')).toBe('t1');
    expect(q2.has('page')).toBe(false);
  });

  it('iterates offset pages, then follows nextPageToken', async () => {
    const { fetch, calls } = routeFetch({
      [`GET ${P}/products/approved`]: ({ url }) => {
        const token = url.searchParams.get('nextPageToken');
        const page = Number(url.searchParams.get('page'));
        if (token === 't1') return { body: { content: [{ contentId: 3 }] } };
        if (page === 0) return { body: { content: [{ contentId: 1 }], totalElements: 3 } };
        return { body: { content: [{ contentId: 2 }], totalElements: 3, nextPageToken: 't1' } };
      },
    });
    const ids: number[] = [];
    for await (const c of client(fetch).products.iterateApproved({ size: 1 })) ids.push(c.contentId!);
    expect(ids).toEqual([1, 2, 3]);
    expect(calls).toHaveLength(3);
  });

  it('stops iterating when totalElements is reached', async () => {
    const { fetch, calls } = routeFetch({
      [`GET ${P}/products/unapproved`]: ({ url }) => ({
        body: { content: [{ barcode: `b${url.searchParams.get('page')}` }], totalElements: 2 },
      }),
    });
    const rows: string[] = [];
    for await (const r of client(fetch).products.iterateUnapproved({ size: 1 })) rows.push(r.barcode!);
    expect(rows).toEqual(['b0', 'b1']);
    expect(calls).toHaveLength(2);
  });

  it('throws at the offset cap instead of silently truncating', async () => {
    const { fetch } = routeFetch({
      [`GET ${P}/products/approved`]: () => ({
        body: { content: Array.from({ length: 100 }, (_, i) => ({ contentId: i })), totalElements: 50_000 },
      }),
    });
    const run = async (): Promise<number> => {
      let n = 0;
      for await (const _ of client(fetch).products.iterateApproved()) n++;
      return n;
    };
    await expect(run()).rejects.toThrow(/offset cap/);
  });

  it('reads buybox info in any response shape and caps barcodes at 10', async () => {
    let shape = 0;
    const row = { barcode: 'A', buyboxOrder: 1, buyboxPrice: '99.9', hasMultipleSeller: true };
    const { fetch, calls } = routeFetch({
      [`POST ${P}/products/buybox-information`]: () => ({
        body: [{ buyboxInfo: [row] }, { content: [row] }, [row]][shape++],
      }),
    });
    const p = client(fetch).products;
    const expected = {
      barcode: 'A',
      buyboxOrder: 1,
      buyboxPrice: 99.9,
      hasMultipleSeller: true,
      secondBuyboxPrice: null,
      thirdBuyboxPrice: null,
    };
    for (let i = 0; i < 3; i++) await expect(p.getBuyboxInfo(['A'])).resolves.toEqual([expected]);
    expect(calls[0]!.body).toEqual({ barcodes: ['A'] });
    await expect(p.getBuyboxInfo(Array.from({ length: 11 }, () => 'A'))).rejects.toThrow(/at most 10/);
  });
});
