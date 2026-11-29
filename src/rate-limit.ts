/**
 * Client-side rate limiting for Trendyol product services.
 *
 * Since 14 September 2026 Trendyol counts product-service limits per SERVICE
 * GROUP instead of per endpoint. For example, product create + update +
 * delete + archive + brand create + buybox all share one
 * "Product Integration Write" budget. The budget depends on the seller's
 * product listing limit tier.
 *
 * The limiter is in-process. If you run several processes for the same
 * seller, lower `safetyFactor` so their combined traffic stays under the limit.
 */

import { TrendyolRateLimitError } from './errors.js';

export type TrendyolLimitGroup = 'product_read' | 'product_write' | 'inventory_price_write';

/** The seller's Trendyol product listing limit tier. */
export type TrendyolLimitTier = '50000' | '75000' | '150000' | '500000' | 'unlimited';

export const TRENDYOL_LIMIT_TIERS: readonly TrendyolLimitTier[] = [
  '50000',
  '75000',
  '150000',
  '500000',
  'unlimited',
];

/** Requests per minute for each group, by listing limit tier. */
export const TRENDYOL_GROUP_LIMITS: Record<
  TrendyolLimitTier,
  Record<TrendyolLimitGroup, number>
> = {
  '50000': { product_read: 1000, product_write: 200, inventory_price_write: 350 },
  '75000': { product_read: 1250, product_write: 300, inventory_price_write: 500 },
  '150000': { product_read: 1500, product_write: 400, inventory_price_write: 1000 },
  '500000': { product_read: 1750, product_write: 500, inventory_price_write: 1500 },
  unlimited: { product_read: 2000, product_write: 600, inventory_price_write: 2000 },
};

/** Price updates: requests per minute allowed for a single barcode. */
export const TRENDYOL_PRICE_BARCODE_LIMIT_PER_MIN = 30;

const MINUTE_MS = 60_000;

/** A concrete limit applied to one request. */
export interface TrendyolRateRule {
  /** Counter key part (combined with the seller id). */
  bucket: string;
  /** Requests allowed per window. */
  limit: number;
  windowMs: number;
  /** Human-readable name used in error messages. */
  label: string;
}

/** Endpoint classes, named after the services in Trendyol's documentation. */
export type TrendyolEndpointKind =
  | 'product_create'
  | 'product_update'
  | 'product_archive'
  | 'product_unlock'
  | 'product_delete'
  | 'product_filter'
  | 'batch_request_check'
  | 'product_state_check'
  | 'category_list'
  | 'category_attributes'
  | 'brand_list'
  | 'brand_create'
  | 'buybox_check'
  | 'supplier_addresses'
  | 'price_and_inventory';

const KIND_TO_GROUP: Record<TrendyolEndpointKind, TrendyolLimitGroup> = {
  product_create: 'product_write',
  product_update: 'product_write',
  product_archive: 'product_write',
  product_unlock: 'product_write',
  product_delete: 'product_write',
  brand_create: 'product_write',
  buybox_check: 'product_write',
  product_filter: 'product_read',
  batch_request_check: 'product_read',
  product_state_check: 'product_read',
  category_list: 'product_read',
  category_attributes: 'product_read',
  brand_list: 'product_read',
  supplier_addresses: 'product_read',
  price_and_inventory: 'inventory_price_write',
};

const KIND_LABELS: Record<TrendyolEndpointKind, string> = {
  product_create: 'Product Create',
  product_update: 'Product Update',
  product_archive: 'Product Archive',
  product_unlock: 'Product Unlock',
  product_delete: 'Product Delete',
  product_filter: 'Product Filter',
  batch_request_check: 'Batch Request Check',
  product_state_check: 'Product State Check',
  category_list: 'Category List',
  category_attributes: 'Category Attributes',
  brand_list: 'Brand List',
  brand_create: 'Brand Create',
  buybox_check: 'Buybox Check',
  supplier_addresses: 'Supplier Addresses',
  price_and_inventory: 'Price & Inventory Update',
};

const GROUP_LABELS: Record<TrendyolLimitGroup, string> = {
  product_read: 'Product Integration Read',
  product_write: 'Product Integration Write',
  inventory_price_write: 'Inventory & Price Write',
};

/**
 * Maps an HTTP method + path to a Trendyol product service.
 * Returns `null` for services outside the grouped product limits
 * (orders, claims, questions, finance, webhooks…).
 */
export function classifyTrendyolEndpoint(
  method: string,
  path: string,
): TrendyolEndpointKind | null {
  const m = method.toUpperCase();
  const p = (path.split('?')[0] ?? '').replace(/\/+$/, '');

  if (p.includes('/integration/inventory/') && p.endsWith('/products/price-and-inventory')) {
    return 'price_and_inventory';
  }
  if (/\/integration\/sellers\/[^/]+\/addresses$/.test(p)) return 'supplier_addresses';
  if (!p.includes('/integration/product/')) return null;

  if (p.endsWith('/product/product-categories')) return 'category_list';
  if (/\/product-categories\/[^/]+\/attributes$/.test(p)) return 'category_attributes';
  if (/\/categories\/[^/]+\/attributes$/.test(p)) return 'category_attributes';
  if (/\/attributes\/[^/]+\/values$/.test(p)) return 'category_attributes';
  if (p.includes('/product/brands')) return m === 'POST' ? 'brand_create' : 'brand_list';

  if (/\/products\/batch-requests\/[^/]+$/.test(p)) return 'batch_request_check';
  if (p.endsWith('/products/archive-state')) return 'product_archive';
  if (p.endsWith('/products/unlock') || p.endsWith('/products/lock-state')) return 'product_unlock';
  if (p.includes('/buybox')) return 'buybox_check';
  if (/\/products\/[a-z-]+-bulk-update$/.test(p)) return 'product_update';
  if (/\/v2\/products$/.test(p)) return m === 'POST' ? 'product_create' : 'product_filter';
  if (/\/products\/(approved|unapproved)$/.test(p)) return 'product_filter';
  if (/\/sellers\/[^/]+\/product\/[^/]+$/.test(p)) return 'product_state_check';
  if (/\/products$/.test(p)) {
    if (m === 'DELETE') return 'product_delete';
    if (m === 'POST' || m === 'PUT') return 'product_update';
    return 'product_filter';
  }
  return null;
}

/**
 * Accepts `50000`, `50.000`, `50 000`, `unlimited` or `limitsiz`.
 * Anything else falls back to the narrowest tier (`50000`).
 */
export function normalizeTrendyolTier(raw: unknown): TrendyolLimitTier {
  const v = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[.\s]/g, '');
  if (v === 'unlimited' || v === 'limitsiz') return 'unlimited';
  if ((TRENDYOL_LIMIT_TIERS as readonly string[]).includes(v)) return v as TrendyolLimitTier;
  return '50000';
}

/** The rule that applies to one endpoint class for a tier. */
export function resolveTrendyolRule(
  kind: TrendyolEndpointKind,
  tier: TrendyolLimitTier,
): TrendyolRateRule {
  const group = KIND_TO_GROUP[kind];
  return {
    bucket: `group:${group}`,
    limit: TRENDYOL_GROUP_LIMITS[tier][group],
    windowMs: MINUTE_MS,
    label: `${GROUP_LABELS[group]} (${KIND_LABELS[kind]})`,
  };
}

export type SleepFn = (ms: number) => Promise<void>;

const defaultSleep: SleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

interface Bucket {
  hits: number[];
  /** Serialises reservations on one key so concurrent calls cannot overbook. */
  chain: Promise<unknown>;
  lastTouch: number;
}

/** Sliding-window limiter keyed by string. Concurrent `acquire` calls on one key run in order. */
export class SlidingWindowLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  constructor(
    private readonly sleep: SleepFn = defaultSleep,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Waits until a slot is free, then reserves it.
   * Throws `TrendyolRateLimitError` if that would take longer than `maxWaitMs`.
   */
  async acquire(key: string, limit: number, windowMs: number, maxWaitMs: number): Promise<void> {
    if (!Number.isFinite(limit) || limit <= 0) return;
    this.sweep();
    const bucket = this.bucket(key);
    const run = bucket.chain.then(
      () => this.reserve(bucket, limit, windowMs, maxWaitMs),
      () => this.reserve(bucket, limit, windowMs, maxWaitMs),
    );
    bucket.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Reserves a slot only if one is free right now. */
  tryAcquire(key: string, limit: number, windowMs: number): boolean {
    if (!Number.isFinite(limit) || limit <= 0) return true;
    const bucket = this.bucket(key);
    const now = this.now();
    this.prune(bucket, now, windowMs);
    if (bucket.hits.length >= limit) return false;
    bucket.hits.push(now);
    return true;
  }

  reset(): void {
    this.buckets.clear();
  }

  private bucket(key: string): Bucket {
    let b = this.buckets.get(key);
    if (!b) {
      b = { hits: [], chain: Promise.resolve(), lastTouch: this.now() };
      this.buckets.set(key, b);
    }
    b.lastTouch = this.now();
    return b;
  }

  private prune(bucket: Bucket, now: number, windowMs: number): void {
    while (bucket.hits.length > 0 && now - (bucket.hits[0] as number) >= windowMs) {
      bucket.hits.shift();
    }
  }

  private async reserve(
    bucket: Bucket,
    limit: number,
    windowMs: number,
    maxWaitMs: number,
  ): Promise<void> {
    let waited = 0;
    for (;;) {
      const now = this.now();
      bucket.lastTouch = now;
      this.prune(bucket, now, windowMs);
      if (bucket.hits.length < limit) {
        bucket.hits.push(now);
        return;
      }
      const wait = Math.max(0, windowMs - (now - (bucket.hits[0] as number)) + 50);
      if (waited + wait > maxWaitMs) {
        throw new TrendyolRateLimitError(
          `Rate limit wait would exceed maxWaitMs (${waited + wait} ms > ${maxWaitMs} ms)`,
          wait,
          null,
        );
      }
      waited += wait;
      await this.sleep(wait);
    }
  }

  /** Drops long-idle empty buckets without using a timer. */
  private sweep(): void {
    const now = this.now();
    if (now - this.lastSweep < MINUTE_MS) return;
    this.lastSweep = now;
    for (const [key, b] of this.buckets) {
      if (b.hits.length === 0 && now - b.lastTouch > 10 * MINUTE_MS) this.buckets.delete(key);
    }
  }
}

/**
 * Shared by every client in the process by default, so two clients for the
 * same seller count against the same budget.
 */
export const defaultTrendyolLimiter = new SlidingWindowLimiter();

/** Separate key space for the per-barcode price limit. */
export const defaultTrendyolBarcodeLimiter = new SlidingWindowLimiter();

export interface ThrottleOptions {
  sellerId: string;
  method: string;
  path: string;
  tier: TrendyolLimitTier;
  /** Fraction of the documented limit to use (0 < x ≤ 1). Default 0.9. */
  safetyFactor: number;
  maxWaitMs: number;
  limiter: SlidingWindowLimiter;
}

/** Applies a safety margin below the documented limit. */
export function effectiveLimit(limit: number, safetyFactor: number): number {
  if (!Number.isFinite(limit)) return limit;
  const f = Number.isFinite(safetyFactor) && safetyFactor > 0 && safetyFactor <= 1 ? safetyFactor : 0.9;
  return Math.max(1, Math.floor(limit * f));
}

/**
 * Waits for a slot for this request. No-op for endpoints outside the grouped
 * product limits. Returns the applied rule, or `null`.
 */
export async function throttleTrendyolRequest(
  opts: ThrottleOptions,
): Promise<TrendyolRateRule | null> {
  const kind = classifyTrendyolEndpoint(opts.method, opts.path);
  if (!kind) return null;
  const rule = resolveTrendyolRule(kind, opts.tier);
  try {
    await opts.limiter.acquire(
      `${opts.sellerId}|${rule.bucket}`,
      effectiveLimit(rule.limit, opts.safetyFactor),
      rule.windowMs,
      opts.maxWaitMs,
    );
  } catch (err) {
    if (err instanceof TrendyolRateLimitError) {
      throw new TrendyolRateLimitError(
        `Trendyol "${rule.label}" limit is full (${rule.limit} requests / ${
          rule.windowMs / 1000
        } s). Retry in ${Math.ceil(err.retryAfterMs / 1000)} s.`,
        err.retryAfterMs,
        rule,
      );
    }
    throw err;
  }
  return rule;
}

/**
 * Enforces the per-barcode price update limit (30 requests/min per barcode).
 * Waits rather than silently dropping a barcode; throws when `maxWaitMs` would be exceeded.
 */
export async function throttleTrendyolPriceBarcodes(
  sellerId: string,
  barcodes: readonly string[],
  opts: { maxWaitMs: number; limiter?: SlidingWindowLimiter },
): Promise<void> {
  const limiter = opts.limiter ?? defaultTrendyolBarcodeLimiter;
  const unique = Array.from(new Set(barcodes.filter((b) => b && b.trim().length > 0)));
  for (const barcode of unique) {
    try {
      await limiter.acquire(
        `${sellerId}|${barcode}`,
        TRENDYOL_PRICE_BARCODE_LIMIT_PER_MIN,
        MINUTE_MS,
        opts.maxWaitMs,
      );
    } catch (err) {
      if (err instanceof TrendyolRateLimitError) {
        throw new TrendyolRateLimitError(
          `Trendyol per-barcode price limit is full (barcode=${barcode}, ` +
            `${TRENDYOL_PRICE_BARCODE_LIMIT_PER_MIN} requests/min). Retry in ${Math.ceil(
              err.retryAfterMs / 1000,
            )} s.`,
          err.retryAfterMs,
          err.rule,
        );
      }
      throw err;
    }
  }
}
