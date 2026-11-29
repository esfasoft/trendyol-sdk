import { describe, expect, it } from 'vitest';
import {
  SlidingWindowLimiter,
  TrendyolRateLimitError,
  classifyTrendyolEndpoint,
  effectiveLimit,
  normalizeTrendyolTier,
  resolveTrendyolRule,
  throttleTrendyolPriceBarcodes,
  throttleTrendyolRequest,
} from '../src/index.js';

/** Fake clock: `sleep` advances time instead of waiting. */
function fakeClock(start = 1_000_000): {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  slept: number[];
} {
  let t = start;
  const slept: number[] = [];
  return {
    now: () => t,
    sleep: async (ms: number) => {
      slept.push(ms);
      t += ms;
    },
    slept,
  };
}

describe('classifyTrendyolEndpoint', () => {
  const cases: Array<[string, string, string | null]> = [
    ['POST', '/integration/inventory/sellers/1/products/price-and-inventory', 'price_and_inventory'],
    ['GET', '/integration/sellers/1/addresses', 'supplier_addresses'],
    ['GET', '/integration/product/product-categories', 'category_list'],
    ['GET', '/integration/product/product-categories/411/attributes', 'category_attributes'],
    ['GET', '/integration/product/brands?name=x', 'brand_list'],
    ['POST', '/integration/product/brands', 'brand_create'],
    ['GET', '/integration/product/sellers/1/products/batch-requests/abc', 'batch_request_check'],
    ['PUT', '/integration/product/sellers/1/products/archive-state', 'product_archive'],
    ['POST', '/integration/product/sellers/1/v2/products', 'product_create'],
    ['GET', '/integration/product/sellers/1/products/approved', 'product_filter'],
    ['DELETE', '/integration/product/sellers/1/products', 'product_delete'],
    ['PUT', '/integration/product/sellers/1/products', 'product_update'],
    ['GET', '/integration/order/sellers/1/orders', null],
  ];
  it.each(cases)('%s %s → %s', (method, path, expected) => {
    expect(classifyTrendyolEndpoint(method, path)).toBe(expected);
  });
});

describe('tiers and rules', () => {
  it('normalises tier input', () => {
    expect(normalizeTrendyolTier('150.000')).toBe('150000');
    expect(normalizeTrendyolTier('500 000')).toBe('500000');
    expect(normalizeTrendyolTier('Limitsiz')).toBe('unlimited');
    expect(normalizeTrendyolTier('garbage')).toBe('50000');
    expect(normalizeTrendyolTier(undefined)).toBe('50000');
  });

  it('shares one write budget across product write services', () => {
    const create = resolveTrendyolRule('product_create', '50000');
    const del = resolveTrendyolRule('product_delete', '50000');
    expect(create.bucket).toBe(del.bucket);
    expect(create.limit).toBe(200);
    expect(resolveTrendyolRule('price_and_inventory', 'unlimited').limit).toBe(2000);
  });

  it('applies the safety factor', () => {
    expect(effectiveLimit(200, 0.9)).toBe(180);
    expect(effectiveLimit(1, 0.5)).toBe(1);
    expect(effectiveLimit(200, 5)).toBe(180);
  });
});

describe('SlidingWindowLimiter', () => {
  it('waits for the window to slide when full', async () => {
    const clock = fakeClock();
    const limiter = new SlidingWindowLimiter(clock.sleep, clock.now);
    await limiter.acquire('k', 2, 1000, 5000);
    await limiter.acquire('k', 2, 1000, 5000);
    await limiter.acquire('k', 2, 1000, 5000);
    expect(clock.slept).toEqual([1050]);
  });

  it('throws instead of waiting past maxWaitMs', async () => {
    const clock = fakeClock();
    const limiter = new SlidingWindowLimiter(clock.sleep, clock.now);
    await limiter.acquire('k', 1, 60_000, 1000);
    await expect(limiter.acquire('k', 1, 60_000, 1000)).rejects.toBeInstanceOf(
      TrendyolRateLimitError,
    );
  });

  it('does not overbook under concurrent calls', async () => {
    const clock = fakeClock();
    const limiter = new SlidingWindowLimiter(clock.sleep, clock.now);
    await Promise.all(Array.from({ length: 5 }, () => limiter.acquire('k', 3, 1000, 10_000)));
    expect(clock.slept).toHaveLength(1);
  });

  it('keeps keys independent', () => {
    const limiter = new SlidingWindowLimiter();
    expect(limiter.tryAcquire('a', 1, 1000)).toBe(true);
    expect(limiter.tryAcquire('a', 1, 1000)).toBe(false);
    expect(limiter.tryAcquire('b', 1, 1000)).toBe(true);
  });
});

describe('throttle helpers', () => {
  it('skips endpoints outside the product limits', async () => {
    const rule = await throttleTrendyolRequest({
      sellerId: '1',
      method: 'GET',
      path: '/integration/order/sellers/1/orders',
      tier: '50000',
      safetyFactor: 0.9,
      maxWaitMs: 0,
      limiter: new SlidingWindowLimiter(),
    });
    expect(rule).toBeNull();
  });

  it('names the service in the rate limit error', async () => {
    const clock = fakeClock();
    const limiter = new SlidingWindowLimiter(clock.sleep, clock.now);
    const opts = {
      sellerId: '1',
      method: 'POST',
      path: '/integration/product/brands',
      tier: '50000' as const,
      safetyFactor: 0.005,
      maxWaitMs: 0,
      limiter,
    };
    await throttleTrendyolRequest(opts);
    const err = (await throttleTrendyolRequest(opts).catch((e: unknown) => e)) as TrendyolRateLimitError;
    expect(err).toBeInstanceOf(TrendyolRateLimitError);
    expect(err.message).toContain('Product Integration Write');
    expect(err.rule?.limit).toBe(200);
  });

  it('limits price updates per barcode and dedupes barcodes', async () => {
    const clock = fakeClock();
    const limiter = new SlidingWindowLimiter(clock.sleep, clock.now);
    for (let i = 0; i < 30; i++) {
      await throttleTrendyolPriceBarcodes('1', ['A', 'A', ''], { maxWaitMs: 0, limiter });
    }
    await expect(
      throttleTrendyolPriceBarcodes('1', ['A'], { maxWaitMs: 0, limiter }),
    ).rejects.toThrow(/barcode=A/);
    await expect(
      throttleTrendyolPriceBarcodes('1', ['B'], { maxWaitMs: 0, limiter }),
    ).resolves.toBeUndefined();
  });
});
