import type { TrendyolClient } from './client.js';
import type { TrendyolBatchRequestRef, TrendyolBatchRequestResult } from './products.js';

/** Most items one price & inventory request accepts. */
export const TRENDYOL_PRICE_INVENTORY_MAX_ITEMS = 1000;

/**
 * One item of `POST /integration/inventory/sellers/{sellerId}/products/price-and-inventory`.
 * Products are matched by `barcode` only. Send any of `quantity`, `salePrice`, `listPrice`.
 */
export interface TrendyolPriceInventoryItem {
  barcode: string;
  quantity?: number;
  salePrice?: number;
  /** Must be greater than or equal to `salePrice`. */
  listPrice?: number;
}

/** Settled outcome of one item in a batch result. */
export interface TrendyolBatchItemResult {
  barcode: string;
  ok: boolean;
  /** Empty when `ok`. */
  reasons: string[];
}

/**
 * Per-barcode outcome of a batch result. Items still in progress (or with an
 * unknown status) are left out, so read the batch again later for them.
 * Trendyol drops batch results after a few hours; then `items` comes back empty.
 */
export function getTrendyolBatchItemResults(result: TrendyolBatchRequestResult): TrendyolBatchItemResult[] {
  const out: TrendyolBatchItemResult[] = [];
  for (const item of result.items ?? []) {
    const raw = item.requestItem?.['barcode'];
    const barcode = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
    if (barcode === '') continue;
    const status = String(item.status ?? '').toUpperCase();
    if (status === 'SUCCESS') out.push({ barcode, ok: true, reasons: [] });
    else if (status === 'FAILED') out.push({ barcode, ok: false, reasons: item.failureReasons ?? [] });
  }
  return out;
}

function validate(items: readonly TrendyolPriceInventoryItem[], max: number): void {
  if (items.length === 0) throw new TypeError('Trendyol inventory: needs at least one item');
  if (items.length > max) {
    throw new RangeError(`Trendyol inventory: accepts at most ${max} items per request (${items.length} given)`);
  }
  items.forEach((it, i) => {
    const where = `item ${i} (${JSON.stringify(it.barcode)})`;
    if (typeof it.barcode !== 'string' || it.barcode.trim() === '') {
      throw new TypeError(`Trendyol inventory: ${where} has no barcode`);
    }
    if (it.quantity === undefined && it.salePrice === undefined && it.listPrice === undefined) {
      throw new TypeError(`Trendyol inventory: ${where} has none of quantity, salePrice, listPrice`);
    }
    if (it.quantity !== undefined && (!Number.isInteger(it.quantity) || it.quantity < 0)) {
      throw new RangeError(`Trendyol inventory: ${where} quantity must be a whole number >= 0`);
    }
    for (const key of ['salePrice', 'listPrice'] as const) {
      const v = it[key];
      if (v !== undefined && (!Number.isFinite(v) || v <= 0)) {
        throw new RangeError(`Trendyol inventory: ${where} ${key} must be a positive number`);
      }
    }
    if (it.salePrice !== undefined && it.listPrice !== undefined && it.salePrice > it.listPrice) {
      throw new RangeError(`Trendyol inventory: ${where} salePrice is greater than listPrice`);
    }
  });
}

/**
 * Price & inventory endpoint. Use it as `client.inventory`.
 *
 * Updates are async: a 200 only means "accepted". Read the outcome per barcode with
 * `client.products.getBatchRequest` (or `waitForBatchRequest`) and {@link getTrendyolBatchItemResults}.
 */
export class TrendyolInventoryApi {
  constructor(private readonly client: TrendyolClient) {}

  private path(): string {
    return `/integration/inventory/sellers/${encodeURIComponent(this.client.sellerId)}/products/price-and-inventory`;
  }

  /**
   * Sends one request (max 1000 items). Items are checked first; nothing is sent when one is invalid.
   * When items carry a price, waits for the 30/min per-barcode price limit, because Trendyol
   * accepts the request but fails that barcode inside the batch when the limit is exceeded.
   */
  async update(
    items: readonly TrendyolPriceInventoryItem[],
    opts?: { signal?: AbortSignal },
  ): Promise<TrendyolBatchRequestRef> {
    validate(items, TRENDYOL_PRICE_INVENTORY_MAX_ITEMS);
    const body = items.map((it) => ({ ...it, barcode: it.barcode.trim() }));
    const priced = body.filter((it) => it.salePrice !== undefined || it.listPrice !== undefined);
    if (priced.length > 0) await this.client.throttlePriceBarcodes(priced.map((it) => it.barcode));
    const res = await this.client.post<{ batchRequestId?: unknown } | undefined>(
      this.path(),
      { items: body },
      { signal: opts?.signal },
    );
    const id = res?.batchRequestId;
    if (id === undefined || id === null || String(id).trim() === '') {
      throw new TypeError('Trendyol inventory: no batchRequestId in the response');
    }
    return { batchRequestId: String(id) };
  }

  /**
   * Splits any number of items into requests of up to `chunkSize` (default and max 1000)
   * and sends them in order. Returns every batch id, one per request.
   * All items are checked before the first request is sent.
   */
  async updateAll(
    items: readonly TrendyolPriceInventoryItem[],
    opts: { chunkSize?: number; signal?: AbortSignal } = {},
  ): Promise<TrendyolBatchRequestRef[]> {
    const size = Math.min(Math.max(1, Math.floor(opts.chunkSize ?? TRENDYOL_PRICE_INVENTORY_MAX_ITEMS)), TRENDYOL_PRICE_INVENTORY_MAX_ITEMS);
    validate(items, Number.MAX_SAFE_INTEGER);
    const refs: TrendyolBatchRequestRef[] = [];
    for (let i = 0; i < items.length; i += size) {
      refs.push(await this.update(items.slice(i, i + size), { signal: opts.signal }));
    }
    return refs;
  }
}
