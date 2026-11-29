import { TrendyolCatalogApi } from './catalog.js';
import { TrendyolInventoryApi } from './inventory.js';
import { TrendyolOrdersApi } from './orders.js';
import { TrendyolProductsApi } from './products.js';
import {
  TrendyolApiError,
  TrendyolNetworkError,
  TrendyolTimeoutError,
} from './errors.js';
import {
  SlidingWindowLimiter,
  defaultTrendyolBarcodeLimiter,
  defaultTrendyolLimiter,
  normalizeTrendyolTier,
  throttleTrendyolPriceBarcodes,
  throttleTrendyolRequest,
  type SleepFn,
  type TrendyolLimitTier,
  type TrendyolRateRule,
} from './rate-limit.js';

export const TRENDYOL_BASE_URL = 'https://apigw.trendyol.com';
export const TRENDYOL_STAGE_BASE_URL = 'https://stageapigw.trendyol.com';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

export type QueryValue = string | number | boolean | null | undefined;
/** Arrays are sent comma-separated (`a,b,c`), as Trendyol list filters expect. */
export type Query = Record<string, QueryValue | readonly QueryValue[]>;

export interface TrendyolLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
  debug?(message: string, meta?: Record<string, unknown>): void;
}

export interface TrendyolClientOptions {
  apiKey: string;
  apiSecret: string;
  /** Seller id (a.k.a. supplier id) shown in the Trendyol seller panel. */
  sellerId: string | number;
  /**
   * Integration name used in the `User-Agent` (`{sellerId} - {integrationName}`).
   * Use the exact value from the seller panel. Default `SelfIntegration`.
   */
  integrationName?: string;
  /** Default {@link TRENDYOL_BASE_URL}. Use {@link TRENDYOL_STAGE_BASE_URL} for the test environment. */
  baseUrl?: string;
  /** Product listing limit tier; sets the product rate limits. Default `50000` (narrowest). */
  tier?: TrendyolLimitTier | string | number;
  /** Per-request timeout. Default 30 000 ms. */
  timeoutMs?: number;
  /** How many times to retry after HTTP 429. Default 2. */
  max429Retries?: number;
  /**
   * Client-side rate limiting. `false` turns it off.
   * - `safetyFactor`: share of the documented limit to use (default 0.9)
   * - `maxWaitMs`: longest wait before throwing `TrendyolRateLimitError` (default 65 000)
   * - `limiter` / `barcodeLimiter`: custom limiter instances (default: shared per process)
   */
  rateLimit?:
    | false
    | {
        safetyFactor?: number;
        maxWaitMs?: number;
        limiter?: SlidingWindowLimiter;
        barcodeLimiter?: SlidingWindowLimiter;
      };
  /** Custom fetch (tests, proxies). Default: global `fetch`. */
  fetch?: typeof fetch;
  logger?: TrendyolLogger;
  /** Overrides how the client waits between retries. Mainly for tests. */
  sleep?: SleepFn;
}

export interface RequestOptions {
  query?: Query;
  /** Serialised as JSON. */
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Overrides the client timeout for this call. */
  timeoutMs?: number;
}

const RETRY_AFTER_CAP_MS = 120_000;

/**
 * Low-level Trendyol Seller API client: auth, `User-Agent`, rate limits,
 * 429 retries, timeouts and typed errors. Endpoint helpers build on `request`.
 */
export class TrendyolClient {
  readonly sellerId: string;
  readonly baseUrl: string;
  readonly tier: TrendyolLimitTier;

  private readonly authHeader: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly max429Retries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly logger: TrendyolLogger | undefined;
  private readonly sleep: SleepFn;
  private readonly rate:
    | null
    | {
        safetyFactor: number;
        maxWaitMs: number;
        limiter: SlidingWindowLimiter;
        barcodeLimiter: SlidingWindowLimiter;
      };

  constructor(options: TrendyolClientOptions) {
    for (const key of ['apiKey', 'apiSecret', 'sellerId'] as const) {
      const v = options[key];
      if (v === undefined || v === null || String(v).trim() === '') {
        throw new TypeError(`TrendyolClient: "${key}" is required`);
      }
    }
    this.sellerId = String(options.sellerId).trim();
    this.baseUrl = (options.baseUrl ?? TRENDYOL_BASE_URL).replace(/\/+$/, '');
    this.tier = normalizeTrendyolTier(options.tier ?? '50000');
    this.authHeader =
      'Basic ' + Buffer.from(`${options.apiKey}:${options.apiSecret}`).toString('base64');
    const integrationName = options.integrationName?.trim() || 'SelfIntegration';
    this.userAgent = `${this.sellerId} - ${integrationName}`;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.max429Retries = Math.max(0, options.max429Retries ?? 2);
    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== 'function') {
      throw new TypeError('TrendyolClient: no fetch implementation (Node 18.17+ or pass options.fetch)');
    }
    this.fetchImpl = f;
    this.logger = options.logger;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.rate =
      options.rateLimit === false
        ? null
        : {
            safetyFactor: options.rateLimit?.safetyFactor ?? 0.9,
            maxWaitMs: options.rateLimit?.maxWaitMs ?? 65_000,
            limiter: options.rateLimit?.limiter ?? defaultTrendyolLimiter,
            barcodeLimiter: options.rateLimit?.barcodeLimiter ?? defaultTrendyolBarcodeLimiter,
          };
  }

  private catalogApi: TrendyolCatalogApi | undefined;

  /** Catalog endpoints: categories, category attributes, attribute values, brands. */
  get catalog(): TrendyolCatalogApi {
    this.catalogApi ??= new TrendyolCatalogApi(this);
    return this.catalogApi;
  }

  private productsApi: TrendyolProductsApi | undefined;

  /** Product endpoints: create, bulk updates, archive, delete, filters, batch results, buybox. */
  get products(): TrendyolProductsApi {
    this.productsApi ??= new TrendyolProductsApi(this);
    return this.productsApi;
  }

  private inventoryApi: TrendyolInventoryApi | undefined;

  /** Price & inventory (stock) updates. */
  get inventory(): TrendyolInventoryApi {
    this.inventoryApi ??= new TrendyolInventoryApi(this);
    return this.inventoryApi;
  }

  private ordersApi: TrendyolOrdersApi | undefined;

  /** Order (shipment package) endpoints: list, stream, Picking / Invoiced, tracking number, carrier, invoice link. */
  get orders(): TrendyolOrdersApi {
    this.ordersApi ??= new TrendyolOrdersApi(this);
    return this.ordersApi;
  }

  /** Sends one request. `path` is relative to `baseUrl`, e.g. `/integration/product/brands`. */
  async request<T = unknown>(method: HttpMethod, path: string, opts: RequestOptions = {}): Promise<T> {
    const url = this.buildUrl(path, opts.query);
    let rule: TrendyolRateRule | null = null;
    if (this.rate) {
      rule = await throttleTrendyolRequest({
        sellerId: this.sellerId,
        method,
        path,
        tier: this.tier,
        safetyFactor: this.rate.safetyFactor,
        maxWaitMs: this.rate.maxWaitMs,
        limiter: this.rate.limiter,
      });
    }

    for (let attempt = 0; ; attempt++) {
      const res = await this.send(method, path, url, opts);
      if (res.ok) return (await readBody(res)) as T;

      const body = await readBody(res);
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      if (res.status === 429 && attempt < this.max429Retries) {
        const wait = retryAfterMs ?? (attempt + 1) * 10_000;
        this.logger?.warn('Trendyol 429, retrying', {
          method,
          path,
          attempt: attempt + 1,
          waitMs: wait,
          service: rule?.label,
        });
        await this.sleep(wait);
        continue;
      }
      throw new TrendyolApiError({ status: res.status, method, path, body, retryAfterMs });
    }
  }

  get<T = unknown>(path: string, opts?: Omit<RequestOptions, 'body'>): Promise<T> {
    return this.request<T>('GET', path, opts);
  }

  post<T = unknown>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>): Promise<T> {
    return this.request<T>('POST', path, { ...opts, body });
  }

  put<T = unknown>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>): Promise<T> {
    return this.request<T>('PUT', path, { ...opts, body });
  }

  delete<T = unknown>(path: string, body?: unknown, opts?: Omit<RequestOptions, 'body'>): Promise<T> {
    return this.request<T>('DELETE', path, { ...opts, body });
  }

  /**
   * Waits for the per-barcode price limit (30/min per barcode) before a price
   * update. Endpoint helpers call this; use it if you send price updates via `request`.
   */
  async throttlePriceBarcodes(barcodes: readonly string[]): Promise<void> {
    if (!this.rate) return;
    await throttleTrendyolPriceBarcodes(this.sellerId, barcodes, {
      maxWaitMs: this.rate.maxWaitMs,
      limiter: this.rate.barcodeLimiter,
    });
  }

  private buildUrl(path: string, query?: Query): string {
    const p = path.startsWith('/') ? path : `/${path}`;
    const url = new URL(this.baseUrl + p);
    if (query) {
      for (const [key, raw] of Object.entries(query)) {
        if (Array.isArray(raw)) {
          const parts = raw.filter((v) => v !== undefined && v !== null).map(String);
          if (parts.length > 0) url.searchParams.set(key, parts.join(','));
        } else if (raw !== undefined && raw !== null) {
          url.searchParams.set(key, String(raw));
        }
      }
    }
    return url.toString();
  }

  private async send(
    method: HttpMethod,
    path: string,
    url: string,
    opts: RequestOptions,
  ): Promise<Response> {
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = (): void => controller.abort();
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    const headers: Record<string, string> = {
      Authorization: this.authHeader,
      'User-Agent': this.userAgent,
      Accept: 'application/json',
      ...opts.headers,
    };
    const init: RequestInit = { method, headers, signal: controller.signal };
    if (opts.body !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
      init.body = JSON.stringify(opts.body);
    }

    try {
      if (opts.signal?.aborted) throw opts.signal.reason ?? new Error('Aborted');
      return await this.fetchImpl(url, init);
    } catch (err) {
      if (controller.signal.aborted && !opts.signal?.aborted) {
        throw new TrendyolTimeoutError(method, path, timeoutMs);
      }
      if (opts.signal?.aborted) throw err;
      throw new TrendyolNetworkError(method, path, err);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }
}

/** JSON when it parses, raw text otherwise, `undefined` for an empty body. */
async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** `Retry-After` may be seconds or an HTTP date. Capped at 120 s. */
export function parseRetryAfterMs(raw: string | null, now: number = Date.now()): number | null {
  if (raw === null || raw.trim() === '') return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, RETRY_AFTER_CAP_MS);
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) return Math.min(Math.max(0, date - now), RETRY_AFTER_CAP_MS);
  return null;
}
