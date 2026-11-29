import { describe, expect, it } from 'vitest';
import {
  TRENDYOL_ORDERS_MAX_RANGE_MS,
  TrendyolClient,
  parseTrendyolOrderDate,
  trendyolCargoProviderName,
  trendyolTrackingNumber,
} from '../src/index.js';

type Call = { url: URL; method: string; body: unknown };

function mockFetch(replies: unknown[] = []): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const r = replies.length ? replies.shift() : {};
    return new Response(r === undefined ? '' : JSON.stringify(r), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

const client = (f: typeof fetch) =>
  new TrendyolClient({ apiKey: 'k', apiSecret: 's', sellerId: 12345, fetch: f, sleep: async () => undefined, rateLimit: false });

const BASE = '/integration/order/sellers/12345';
const DAY = 24 * 60 * 60 * 1000;

describe('client.orders.list', () => {
  it('sends dates as epoch ms, joins ids and caps size at 200', async () => {
    const { fetch, calls } = mockFetch([{ totalPages: 1, content: [{ id: 1, orderNumber: '10' }] }]);
    const start = new Date('2026-11-01T00:00:00Z');
    const res = await client(fetch).orders.list({
      startDate: start,
      endDate: start.getTime() + DAY,
      status: 'Created',
      shipmentPackageIds: [5, 6],
      size: 500,
    });
    expect(res.content).toHaveLength(1);
    const q = calls[0]!.url.searchParams;
    expect(calls[0]!.url.pathname).toBe(`${BASE}/orders`);
    expect(q.get('startDate')).toBe(String(start.getTime()));
    expect(q.get('endDate')).toBe(String(start.getTime() + DAY));
    expect(q.get('status')).toBe('Created');
    expect(q.get('shipmentPackageIds')).toBe('5,6');
    expect(q.get('size')).toBe('200');
    expect(q.get('page')).toBe('0');
  });

  it('refuses a range longer than 14 days and returns empty content on an empty body', async () => {
    const { fetch, calls } = mockFetch([undefined]);
    await expect(client(fetch).orders.list({ startDate: 0, endDate: TRENDYOL_ORDERS_MAX_RANGE_MS + 1 })).rejects.toThrow(
      /14 days/,
    );
    expect(calls).toHaveLength(0);
    await expect(client(fetch).orders.list()).resolves.toEqual({ content: [] });
  });
});

describe('client.orders.iterate', () => {
  it('walks pages and splits long ranges into 14-day windows', async () => {
    const { fetch, calls } = mockFetch([
      { totalPages: 2, content: [{ id: 1 }] },
      { totalPages: 2, content: [{ id: 2 }] },
      { totalPages: 1, content: [{ id: 3 }] },
    ]);
    const ids: number[] = [];
    for await (const p of client(fetch).orders.iterate({ startDate: 0, endDate: 20 * DAY })) ids.push(p.id);
    expect(ids).toEqual([1, 2, 3]);
    const q = calls.map((c) => [c.url.searchParams.get('startDate'), c.url.searchParams.get('endDate'), c.url.searchParams.get('page')]);
    expect(q).toEqual([
      ['0', String(14 * DAY), '0'],
      ['0', String(14 * DAY), '1'],
      [String(14 * DAY), String(20 * DAY), '0'],
    ]);
  });

  it('rejects endDate before startDate', async () => {
    const { fetch } = mockFetch();
    const it = client(fetch).orders.iterate({ startDate: 10, endDate: 5 });
    await expect(it.next()).rejects.toThrow(/before/);
  });
});

describe('client.orders.stream', () => {
  it('follows nextCursor until hasMore is false', async () => {
    const { fetch, calls } = mockFetch([
      { content: [{ id: 1 }], hasMore: true, nextCursor: 'c1' },
      { content: [{ id: 2 }], hasMore: false, nextCursor: null },
    ]);
    const ids: number[] = [];
    for await (const p of client(fetch).orders.iterateStream({ lastModifiedStartDate: 1000 })) ids.push(p.id);
    expect(ids).toEqual([1, 2]);
    expect(calls[0]!.url.pathname).toBe(`${BASE}/orders/stream`);
    expect(calls[0]!.url.searchParams.get('lastModifiedStartDate')).toBe('1000');
    expect(calls[0]!.url.searchParams.get('nextCursor')).toBeNull();
    expect(calls[1]!.url.searchParams.get('nextCursor')).toBe('c1');
  });

  it('stops when the cursor repeats', async () => {
    const { fetch, calls } = mockFetch([
      { content: [], hasMore: true, nextCursor: 'same' },
      { content: [], hasMore: true, nextCursor: 'same' },
    ]);
    for await (const _ of client(fetch).orders.iterateStream()) void _;
    expect(calls).toHaveLength(2);
  });
});

describe('client.orders writes', () => {
  it('getByOrderNumber returns all packages', async () => {
    const { fetch, calls } = mockFetch([{ content: [{ id: 1 }, { id: 2 }] }]);
    await expect(client(fetch).orders.getByOrderNumber(' 99 ')).resolves.toHaveLength(2);
    expect(calls[0]!.url.searchParams.get('orderNumber')).toBe('99');
    await expect(client(fetch).orders.getByOrderNumber('')).rejects.toThrow(/required/);
  });

  it('markPicking and markInvoiced send status at top level with lines', async () => {
    const { fetch, calls } = mockFetch();
    const c = client(fetch);
    await c.orders.markPicking(777, [{ lineId: '11', quantity: 2 }]);
    await c.orders.markInvoiced('777', [{ lineId: 11, quantity: 2 }], ' FTR-1 ');
    expect(calls[0]!.method).toBe('PUT');
    expect(calls[0]!.url.pathname).toBe(`${BASE}/shipment-packages/777`);
    expect(calls[0]!.body).toEqual({ lines: [{ lineId: 11, quantity: 2 }], params: {}, status: 'Picking' });
    expect(calls[1]!.body).toEqual({
      lines: [{ lineId: 11, quantity: 2 }],
      params: { invoiceNumber: 'FTR-1' },
      status: 'Invoiced',
    });
  });

  it.each([
    [() => [], /needs the package lines/],
    [() => [{ lineId: 'x', quantity: 1 }], /lineId/],
    [() => [{ lineId: 1, quantity: 0 }], /quantity/],
  ] as const)('rejects bad lines before sending (%#)', async (lines, msg) => {
    const { fetch, calls } = mockFetch();
    await expect(client(fetch).orders.markPicking(1, lines())).rejects.toThrow(msg);
    expect(calls).toHaveLength(0);
  });

  it('rejects bad package ids', async () => {
    const { fetch, calls } = mockFetch();
    await expect(client(fetch).orders.markPicking('1/../2', [{ lineId: 1, quantity: 1 }])).rejects.toThrow(/package id/);
    expect(calls).toHaveLength(0);
  });

  it('updates tracking number and cargo provider', async () => {
    const { fetch, calls } = mockFetch();
    const c = client(fetch);
    await c.orders.updateTrackingNumber(5, ' TR123 ');
    await c.orders.changeCargoProvider(5, 'YKMP');
    expect(calls[0]!.url.pathname).toBe(`${BASE}/shipment-packages/5/update-tracking-number`);
    expect(calls[0]!.body).toEqual({ trackingNumber: 'TR123' });
    expect(calls[1]!.url.pathname).toBe(`${BASE}/shipment-packages/5/cargo-providers`);
    expect(calls[1]!.body).toEqual({ cargoProvider: 'YKMP' });
    await expect(c.orders.updateTrackingNumber(5, ' ')).rejects.toThrow(/required/);
  });

  it('sends the invoice link', async () => {
    const { fetch, calls } = mockFetch();
    await client(fetch).orders.sendInvoiceLink({
      packageId: '42',
      invoiceLink: 'https://example.com/f.pdf',
      invoiceNumber: 'A1',
      invoiceDate: 1000,
    });
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url.pathname).toBe('/integration/sellers/12345/seller-invoice-links');
    expect(calls[0]!.body).toEqual({
      invoiceLink: 'https://example.com/f.pdf',
      shipmentPackageId: 42,
      invoiceDateTime: 1000,
      invoiceNumber: 'A1',
    });
    await expect(client(fetch).orders.sendInvoiceLink({ packageId: 1, invoiceLink: 'ftp://x' })).rejects.toThrow(/http/);
  });
});

describe('order helpers', () => {
  it('shifts orderDate back 3 hours', () => {
    expect(parseTrendyolOrderDate(Date.UTC(2026, 10, 1, 12))?.toISOString()).toBe('2026-11-01T09:00:00.000Z');
    expect(parseTrendyolOrderDate(undefined)).toBeNull();
    expect(parseTrendyolOrderDate(0)).toBeNull();
  });

  it('treats Awaiting masks as missing', () => {
    expect(trendyolTrackingNumber(7330036419682756)).toBe('7330036419682756');
    expect(trendyolTrackingNumber(0)).toBeNull();
    expect(trendyolTrackingNumber('***')).toBeNull();
    expect(trendyolTrackingNumber(undefined)).toBeNull();
    expect(trendyolCargoProviderName('***')).toBeNull();
    expect(trendyolCargoProviderName(' Aras Kargo ')).toBe('Aras Kargo');
  });
});
