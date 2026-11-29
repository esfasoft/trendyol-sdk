import { describe, expect, it } from 'vitest';
import {
  SlidingWindowLimiter,
  TrendyolClient,
  flattenTrendyolCategories,
  type TrendyolCategory,
} from '../src/index.js';

type Call = { url: URL; init: RequestInit };

function routeFetch(routes: Record<string, (url: URL) => unknown>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init: init ?? {} });
    const handler = routes[url.pathname];
    if (!handler) return new Response('not found', { status: 404 });
    return new Response(JSON.stringify(handler(url)), {
      status: 200,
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

const tree: TrendyolCategory[] = [
  {
    id: 1,
    name: 'Giyim',
    subCategories: [
      { id: 2, name: 'Elbise', parentId: 1, subCategories: [] },
      { id: 3, name: 'Üst Giyim', parentId: 1, subCategories: [{ id: 4, name: 'Tişört', parentId: 3 }] },
    ],
  },
  { id: 9, name: 'Ev' },
];

describe('flattenTrendyolCategories', () => {
  it('lists parents before children with paths and leaf flags', () => {
    expect(flattenTrendyolCategories(tree)).toEqual([
      { id: 1, name: 'Giyim', parentId: null, path: ['Giyim'], leaf: false },
      { id: 2, name: 'Elbise', parentId: 1, path: ['Giyim', 'Elbise'], leaf: true },
      { id: 3, name: 'Üst Giyim', parentId: 1, path: ['Giyim', 'Üst Giyim'], leaf: false },
      { id: 4, name: 'Tişört', parentId: 3, path: ['Giyim', 'Üst Giyim', 'Tişört'], leaf: true },
      { id: 9, name: 'Ev', parentId: null, path: ['Ev'], leaf: true },
    ]);
  });

  it('handles an empty tree', () => {
    expect(flattenTrendyolCategories([])).toEqual([]);
  });
});

describe('client.catalog', () => {
  it('reads the category tree and its flat form', async () => {
    const { fetch, calls } = routeFetch({
      '/integration/product/product-categories': () => ({ categories: tree }),
    });
    const c = client(fetch);
    await expect(c.catalog.getCategoryTree()).resolves.toEqual(tree);
    const flat = await c.catalog.getCategories();
    expect(flat.filter((x) => x.leaf).map((x) => x.id)).toEqual([2, 4, 9]);
    expect(calls).toHaveLength(2);
    expect(c.catalog).toBe(c.catalog);
  });

  it('returns an empty tree when the body has no categories', async () => {
    const { fetch } = routeFetch({ '/integration/product/product-categories': () => ({}) });
    await expect(client(fetch).catalog.getCategoryTree()).resolves.toEqual([]);
  });

  it('reads category attributes from the v2 path', async () => {
    const attrs = [
      {
        attribute: { id: 47, name: 'Renk' },
        required: true,
        allowCustom: false,
        allowMultipleAttributeValues: false,
        varianter: false,
        slicer: true,
      },
    ];
    const { fetch, calls } = routeFetch({
      '/integration/product/categories/590/attributes': () => ({ id: 590, name: 'Elbise', categoryAttributes: attrs }),
    });
    const res = await client(fetch).catalog.getCategoryAttributes(590);
    expect(res.categoryAttributes).toEqual(attrs);
    expect(res.name).toBe('Elbise');
    expect(calls[0]!.init.method).toBe('GET');
  });

  it('defaults categoryAttributes to an empty list', async () => {
    const { fetch } = routeFetch({ '/integration/product/categories/1/attributes': () => ({}) });
    const res = await client(fetch).catalog.getCategoryAttributes('1');
    expect(res.categoryAttributes).toEqual([]);
  });

  it('rejects an empty id without calling the API', async () => {
    const { fetch, calls } = routeFetch({});
    await expect(client(fetch).catalog.getCategoryAttributes(' ')).rejects.toThrow(/categoryId/);
    await expect(client(fetch).catalog.getAttributeValues(1, '')).rejects.toThrow(/attributeId/);
    expect(calls).toHaveLength(0);
  });

  it('reads one page of attribute values with page and size', async () => {
    const { fetch, calls } = routeFetch({
      '/integration/product/categories/590/attributes/47/values': () => ({
        content: [{ attributeValueId: 1, attributeValue: 'Bordo' }],
        totalElements: 1,
      }),
    });
    const res = await client(fetch).catalog.getAttributeValues(590, 47, { page: 2, size: 100 });
    expect(res.content).toEqual([{ attributeValueId: 1, attributeValue: 'Bordo' }]);
    expect(calls[0]!.url.searchParams.get('page')).toBe('2');
    expect(calls[0]!.url.searchParams.get('size')).toBe('100');
  });

  it('collects all attribute value pages until totalElements', async () => {
    const pages = [
      [
        { attributeValueId: 1, attributeValue: 'Bordo' },
        { attributeValueId: 2, attributeValue: 'Siyah' },
      ],
      [{ attributeValueId: 3, attributeValue: 'Beyaz' }],
    ];
    const { fetch, calls } = routeFetch({
      '/integration/product/categories/590/attributes/47/values': (url) => ({
        content: pages[Number(url.searchParams.get('page'))] ?? [],
        totalElements: 3,
      }),
    });
    const all = await client(fetch).catalog.getAllAttributeValues(590, 47);
    expect(all.map((v) => v.attributeValue)).toEqual(['Bordo', 'Siyah', 'Beyaz']);
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url.searchParams.get('size')).toBe('1000');
  });

  it('stops on an empty page when totals are missing, and honours maxPages', async () => {
    let n = 0;
    const { fetch, calls } = routeFetch({
      '/integration/product/categories/1/attributes/2/values': () => {
        n++;
        return { content: n <= 2 ? [{ attributeValueId: n, attributeValue: `v${n}` }] : [] };
      },
    });
    const c = client(fetch);
    await expect(c.catalog.getAllAttributeValues(1, 2)).resolves.toHaveLength(2);
    expect(calls).toHaveLength(3);

    n = 0;
    calls.length = 0;
    await expect(c.catalog.getAllAttributeValues(1, 2, { maxPages: 1 })).resolves.toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('lists brands with paging', async () => {
    const { fetch, calls } = routeFetch({
      '/integration/product/brands': () => ({ brands: [{ id: 7, name: 'Acme' }] }),
    });
    await expect(client(fetch).catalog.getBrands({ page: 3 })).resolves.toEqual([{ id: 7, name: 'Acme' }]);
    expect(calls[0]!.url.searchParams.get('page')).toBe('3');
    expect(calls[0]!.url.searchParams.get('size')).toBe('1000');
  });

  it('searches brands by name (bare array or wrapped)', async () => {
    let wrapped = false;
    const { fetch, calls } = routeFetch({
      '/integration/product/brands/by-name': () =>
        wrapped ? { brands: [{ id: 2, name: 'Acme Kids' }] } : [{ id: 1, name: 'Acme' }],
    });
    const c = client(fetch);
    await expect(c.catalog.searchBrandsByName(' Acme ')).resolves.toEqual([{ id: 1, name: 'Acme' }]);
    expect(calls[0]!.url.searchParams.get('name')).toBe('Acme');
    wrapped = true;
    await expect(c.catalog.searchBrandsByName('Acme')).resolves.toEqual([{ id: 2, name: 'Acme Kids' }]);
    await expect(c.catalog.searchBrandsByName('  ')).rejects.toThrow(/name/);
  });
});
