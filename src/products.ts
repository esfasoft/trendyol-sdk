import type { TrendyolClient } from './client.js';
import { TrendyolApiError } from './errors.js';

/** Most items one create / bulk update / archive / delete request accepts. */
export const TRENDYOL_PRODUCT_BULK_MAX_ITEMS = 1000;
/** Most items one `delivery-info-bulk-update` request accepts. */
export const TRENDYOL_DELIVERY_INFO_BULK_MAX_ITEMS = 500;
/** Largest page size of the approved products filter. */
export const TRENDYOL_APPROVED_PAGE_MAX_SIZE = 100;
/** Largest page size of the unapproved products filter. */
export const TRENDYOL_UNAPPROVED_PAGE_MAX_SIZE = 1000;
/** `page × size` cap of the product filters; past it only `nextPageToken` works. */
export const TRENDYOL_PRODUCT_FILTER_OFFSET_CAP = 10_000;
/** Most barcodes one buybox information request accepts. */
export const TRENDYOL_BUYBOX_MAX_BARCODES = 10;

// ── Shared ──────────────────────────────────────────────────────────────────

/** Attribute on a create / update item. Send either `attributeValueId` or `customAttributeValue`. */
export interface TrendyolProductAttributeInput {
  attributeId: number;
  attributeValueId?: number;
  /** Free text, only for attributes with `allowCustom: true`. */
  customAttributeValue?: string;
}

export interface TrendyolDeliveryOption {
  /** Days until the order is handed to the carrier. */
  deliveryDuration?: number;
  /** e.g. `FAST_DELIVERY`. */
  fastDeliveryType?: string;
  [key: string]: unknown;
}

/** Async write result: read it with {@link TrendyolProductsApi.getBatchRequest}. */
export interface TrendyolBatchRequestRef {
  batchRequestId: string;
}

export interface TrendyolBatchRequestItem {
  /** `SUCCESS` | `FAILED` | … */
  status?: string;
  failureReasons?: string[];
  requestItem?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface TrendyolBatchRequestResult {
  batchRequestId?: string;
  /** `IN_PROGRESS` | `COMPLETED` | … */
  status?: string;
  creationDate?: number;
  lastModification?: number;
  sourceType?: string;
  itemCount?: number;
  failedItemCount?: number;
  items?: TrendyolBatchRequestItem[];
  [key: string]: unknown;
}

export interface TrendyolBatchFailure {
  /** `barcode` (or `stockCode`) of the request item, when Trendyol echoes it. */
  barcode?: string;
  reasons: string[];
  item: TrendyolBatchRequestItem;
}

/**
 * Items whose status is `FAILED`. A batch can be `COMPLETED` while some items failed,
 * so check this, not only the batch status.
 */
export function getTrendyolBatchFailures(result: TrendyolBatchRequestResult): TrendyolBatchFailure[] {
  const out: TrendyolBatchFailure[] = [];
  for (const item of result.items ?? []) {
    if (String(item.status ?? '').toUpperCase() !== 'FAILED') continue;
    const ri = item.requestItem ?? {};
    const raw = ri['barcode'] ?? ri['stockCode'];
    const barcode = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
    out.push({ ...(barcode ? { barcode } : {}), reasons: item.failureReasons ?? [], item });
  }
  return out;
}

// ── Write payloads ──────────────────────────────────────────────────────────

/** One item of `POST /integration/product/sellers/{sellerId}/v2/products`. */
export interface TrendyolProductCreateItem {
  barcode: string;
  title: string;
  /** Model code; variants of one model share it. */
  productMainId: string;
  brandId: number;
  /** Must be a leaf category. */
  categoryId: number;
  quantity: number;
  stockCode: string;
  dimensionalWeight: number;
  description: string;
  currencyType?: 'TRY' | string;
  listPrice: number;
  salePrice: number;
  vatRate: number;
  images: Array<{ url: string }>;
  attributes: TrendyolProductAttributeInput[];
  cargoCompanyId?: number;
  shipmentAddressId?: number;
  returningAddressId?: number;
  deliveryOption?: TrendyolDeliveryOption;
  origin?: string;
  lotNumber?: string;
  locationBasedDelivery?: string;
  [key: string]: unknown;
}

/** `unapproved-bulk-update`: products not approved yet (pending or rejected); all fields may change. */
export type TrendyolUnapprovedUpdateItem = Partial<TrendyolProductCreateItem> & { barcode: string };

/** `content-bulk-update`: approved products, content fields only. */
export interface TrendyolContentUpdateItem {
  contentId: number;
  title?: string;
  description?: string;
  images?: Array<{ url: string }>;
  /** Values of varianter / slicer attributes cannot change on approved products. */
  attributes?: TrendyolProductAttributeInput[];
  [key: string]: unknown;
}

/**
 * `variant-bulk-update`: approved products, per-barcode fields.
 * `barcode`, `productMainId`, `brandId` and `categoryId` cannot change once approved.
 */
export interface TrendyolVariantUpdateItem {
  barcode: string;
  stockCode?: string;
  origin?: string;
  vatRate?: number;
  shipmentAddressId?: number;
  returningAddressId?: number;
  dimensionalWeight?: number;
  lotNumber?: string;
  locationBasedDelivery?: string;
  [key: string]: unknown;
}

/** `delivery-info-bulk-update`: delivery options of approved products. */
export interface TrendyolDeliveryInfoUpdateItem {
  barcode: string;
  deliveryOptions: TrendyolDeliveryOption;
}

export interface TrendyolArchiveItem {
  barcode: string;
  archived: boolean;
}

// ── Read payloads ───────────────────────────────────────────────────────────

export interface TrendyolFilterAttribute {
  attributeId: number;
  attributeName?: string;
  attributeValueId?: number;
  attributeValue?: string;
}

/** One barcode under an approved content. Price, stock and flags live here. */
export interface TrendyolApprovedVariant {
  variantId?: number;
  barcode?: string;
  stockCode?: string;
  attributes?: TrendyolFilterAttribute[];
  productUrl?: string;
  onSale?: boolean;
  stock?: { quantity?: number; lastModifiedDate?: number };
  price?: { salePrice?: number; listPrice?: number; priceSeenByCustomer?: number };
  vatRate?: number;
  locked?: boolean;
  archived?: boolean;
  blacklisted?: boolean;
  [key: string]: unknown;
}

/** One product page (content) from the approved filter, with its variants. */
export interface TrendyolApprovedContent {
  contentId?: number;
  productMainId?: string;
  brand?: { id?: number; name?: string };
  category?: { id?: number; name?: string };
  title?: string;
  description?: string;
  images?: Array<{ url: string }>;
  attributes?: TrendyolFilterAttribute[];
  variants?: TrendyolApprovedVariant[];
  [key: string]: unknown;
}

/** One barcode row from the unapproved filter. */
export interface TrendyolUnapprovedProduct {
  barcode?: string;
  title?: string;
  description?: string;
  productMainId?: string;
  /** `pendingApproval` | `rejected` */
  status?: string;
  listPrice?: number;
  salePrice?: number;
  quantity?: number;
  stockCode?: string;
  vatRate?: number;
  brand?: { id?: number; name?: string };
  category?: { id?: number; name?: string };
  attributes?: TrendyolFilterAttribute[];
  images?: Array<{ url: string }>;
  [key: string]: unknown;
}

export interface TrendyolFilterPage<T> {
  content: T[];
  page?: number;
  size?: number;
  totalElements?: number;
  totalPages?: number;
  /** Present when more results exist past the offset cap; send it back instead of `page`. */
  nextPageToken?: string;
}

/**
 * Product filter query. Known keys are typed; any other filter Trendyol documents
 * (dates, `archived`, `onSale`, …) can be passed as well.
 */
export interface TrendyolProductFilterParams {
  page?: number;
  size?: number;
  nextPageToken?: string;
  barcode?: string;
  stockCode?: string;
  productMainId?: string;
  brandIds?: readonly number[];
  [key: string]: string | number | boolean | null | undefined | readonly (string | number)[];
}

/** `GET .../product/{barcode}`: basic state of one product. */
export interface TrendyolProductState {
  barcode?: string;
  approved?: boolean;
  approvedDate?: number;
  archived?: boolean;
  listingId?: string;
  contentId?: number;
  [key: string]: unknown;
}

export interface TrendyolBuyboxInfo {
  barcode: string;
  buyboxOrder: number | null;
  buyboxPrice: number | null;
  hasMultipleSeller: boolean | null;
  secondBuyboxPrice: number | null;
  thirdBuyboxPrice: number | null;
}

type Signal = { signal?: AbortSignal };

// ── Helpers ─────────────────────────────────────────────────────────────────

function checkItems(name: string, items: readonly unknown[], max: number): void {
  if (items.length === 0) throw new TypeError(`Trendyol products: ${name} needs at least one item`);
  if (items.length > max) {
    throw new RangeError(`Trendyol products: ${name} accepts at most ${max} items (${items.length} given)`);
  }
}

/**
 * Barcode as a path segment. Control characters are refused: they end up as
 * `%0D%0A` in the URL and Trendyol's edge answers with a 403 block page.
 */
function barcodeSegment(barcode: string): string {
  const b = String(barcode).trim();
  if (b === '') throw new TypeError('Trendyol products: "barcode" is required');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(b)) {
    throw new TypeError(`Trendyol products: barcode contains a control character (${JSON.stringify(b)})`);
  }
  return encodeURIComponent(b);
}

function batchRef(res: unknown, path: string): TrendyolBatchRequestRef {
  const id = (res as { batchRequestId?: unknown } | undefined)?.batchRequestId;
  if (id === undefined || id === null || String(id).trim() === '') {
    throw new TypeError(`Trendyol products: no batchRequestId in the response of ${path}`);
  }
  return { batchRequestId: String(id) };
}

const num = (v: unknown): number | null =>
  v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v);

// ── API ─────────────────────────────────────────────────────────────────────

/**
 * Product endpoints (v2): create, the three bulk updates, delivery info, archive,
 * delete, approved / unapproved filters, single product state, batch results, buybox.
 * Use it as `client.products`.
 *
 * Price and stock are not updated here; use the price & inventory endpoint.
 */
export class TrendyolProductsApi {
  constructor(private readonly client: TrendyolClient) {}

  private base(): string {
    return `/integration/product/sellers/${encodeURIComponent(this.client.sellerId)}`;
  }

  private async write(
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    items: readonly unknown[],
    opts?: Signal,
  ): Promise<TrendyolBatchRequestRef> {
    const res = await this.client.request(method, path, { body: { items }, signal: opts?.signal });
    return batchRef(res, path);
  }

  /** `POST .../v2/products`: creates products. Async; returns the batch id. */
  async create(items: readonly TrendyolProductCreateItem[], opts?: Signal): Promise<TrendyolBatchRequestRef> {
    checkItems('create', items, TRENDYOL_PRODUCT_BULK_MAX_ITEMS);
    return this.write('POST', `${this.base()}/v2/products`, items, opts);
  }

  /** `POST .../products/unapproved-bulk-update`: updates products that are not approved yet. */
  async updateUnapproved(
    items: readonly TrendyolUnapprovedUpdateItem[],
    opts?: Signal,
  ): Promise<TrendyolBatchRequestRef> {
    checkItems('updateUnapproved', items, TRENDYOL_PRODUCT_BULK_MAX_ITEMS);
    return this.write('POST', `${this.base()}/products/unapproved-bulk-update`, items, opts);
  }

  /** `POST .../products/content-bulk-update`: title, description, images, attributes of approved products. */
  async updateContent(items: readonly TrendyolContentUpdateItem[], opts?: Signal): Promise<TrendyolBatchRequestRef> {
    checkItems('updateContent', items, TRENDYOL_PRODUCT_BULK_MAX_ITEMS);
    return this.write('POST', `${this.base()}/products/content-bulk-update`, items, opts);
  }

  /** `POST .../products/variant-bulk-update`: per-barcode fields of approved products. */
  async updateVariants(items: readonly TrendyolVariantUpdateItem[], opts?: Signal): Promise<TrendyolBatchRequestRef> {
    checkItems('updateVariants', items, TRENDYOL_PRODUCT_BULK_MAX_ITEMS);
    return this.write('POST', `${this.base()}/products/variant-bulk-update`, items, opts);
  }

  /** `POST .../products/delivery-info-bulk-update`: delivery options of approved products (max 500). */
  async updateDeliveryInfo(
    items: readonly TrendyolDeliveryInfoUpdateItem[],
    opts?: Signal,
  ): Promise<TrendyolBatchRequestRef> {
    checkItems('updateDeliveryInfo', items, TRENDYOL_DELIVERY_INFO_BULK_MAX_ITEMS);
    return this.write('POST', `${this.base()}/products/delivery-info-bulk-update`, items, opts);
  }

  /** `PUT .../products/archive-state`: archives or unarchives. Not a delete; it can be undone. */
  async setArchived(items: readonly TrendyolArchiveItem[], opts?: Signal): Promise<TrendyolBatchRequestRef> {
    checkItems('setArchived', items, TRENDYOL_PRODUCT_BULK_MAX_ITEMS);
    return this.write('PUT', `${this.base()}/products/archive-state`, items, opts);
  }

  /** `DELETE .../products` with `items[]` in the body. */
  async delete(barcodes: readonly string[], opts?: Signal): Promise<TrendyolBatchRequestRef> {
    checkItems('delete', barcodes, TRENDYOL_PRODUCT_BULK_MAX_ITEMS);
    return this.write('DELETE', `${this.base()}/products`, barcodes.map((barcode) => ({ barcode })), opts);
  }

  /**
   * `GET .../products/batch-requests/{id}`: result of an async write.
   * The same endpoint serves price & inventory batches.
   */
  async getBatchRequest(batchRequestId: string, opts?: Signal): Promise<TrendyolBatchRequestResult> {
    const id = String(batchRequestId).trim();
    if (id === '') throw new TypeError('Trendyol products: "batchRequestId" is required');
    const res = await this.client.get<TrendyolBatchRequestResult | undefined>(
      `${this.base()}/products/batch-requests/${encodeURIComponent(id)}`,
      { signal: opts?.signal },
    );
    return res ?? {};
  }

  /**
   * Polls {@link getBatchRequest} until the status is no longer `IN_PROGRESS`
   * (or `items` are all settled), or `timeoutMs` passes. Returns the last result.
   */
  async waitForBatchRequest(
    batchRequestId: string,
    opts: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal; sleep?: (ms: number) => Promise<void> } = {},
  ): Promise<TrendyolBatchRequestResult> {
    const intervalMs = opts.intervalMs ?? 5_000;
    const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
    const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    for (;;) {
      const res = await this.getBatchRequest(batchRequestId, opts);
      const status = String(res.status ?? '').toUpperCase();
      if (status !== '' && status !== 'IN_PROGRESS') return res;
      if (Date.now() + intervalMs > deadline) return res;
      await sleep(intervalMs);
    }
  }

  /**
   * `GET .../product/{barcode}`: approval / archive state, `contentId`, `listingId`.
   * Returns `null` when Trendyol has no product with that barcode (404).
   */
  async getByBarcode(barcode: string, opts?: Signal): Promise<TrendyolProductState | null> {
    try {
      const res = await this.client.get<TrendyolProductState | undefined>(
        `${this.base()}/product/${barcodeSegment(barcode)}`,
        { signal: opts?.signal },
      );
      return res ?? null;
    } catch (err) {
      if (err instanceof TrendyolApiError && err.status === 404) return null;
      throw err;
    }
  }

  /** `GET .../products/approved`: one page, grouped by content. `size` is capped at 100. */
  getApproved(params: TrendyolProductFilterParams = {}, opts?: Signal): Promise<TrendyolFilterPage<TrendyolApprovedContent>> {
    return this.filter('approved', TRENDYOL_APPROVED_PAGE_MAX_SIZE, params, opts);
  }

  /** `GET .../products/unapproved`: one page of barcode rows. `size` is capped at 1000. */
  getUnapproved(
    params: TrendyolProductFilterParams = {},
    opts?: Signal,
  ): Promise<TrendyolFilterPage<TrendyolUnapprovedProduct>> {
    return this.filter('unapproved', TRENDYOL_UNAPPROVED_PAGE_MAX_SIZE, params, opts);
  }

  /** Every approved content, page by page (offset first, then `nextPageToken`). `page` / `nextPageToken` are ignored. */
  iterateApproved(
    params: TrendyolProductFilterParams = {},
    opts?: Signal,
  ): AsyncGenerator<TrendyolApprovedContent> {
    return this.iterate('approved', TRENDYOL_APPROVED_PAGE_MAX_SIZE, params, opts);
  }

  /** Every unapproved product row, page by page. */
  iterateUnapproved(
    params: TrendyolProductFilterParams = {},
    opts?: Signal,
  ): AsyncGenerator<TrendyolUnapprovedProduct> {
    return this.iterate('unapproved', TRENDYOL_UNAPPROVED_PAGE_MAX_SIZE, params, opts);
  }

  /**
   * `POST .../products/buybox-information`: buybox order and prices, max 10 barcodes.
   * Accepts the `{ buyboxInfo }`, `{ content }` and bare array response shapes.
   */
  async getBuyboxInfo(barcodes: readonly string[], opts?: Signal): Promise<TrendyolBuyboxInfo[]> {
    checkItems('getBuyboxInfo', barcodes, TRENDYOL_BUYBOX_MAX_BARCODES);
    const res = await this.client.post<unknown>(
      `${this.base()}/products/buybox-information`,
      { barcodes },
      { signal: opts?.signal },
    );
    const wrapped = res as { buyboxInfo?: unknown; content?: unknown } | undefined;
    const rows: unknown[] = Array.isArray(res)
      ? res
      : Array.isArray(wrapped?.buyboxInfo)
        ? wrapped.buyboxInfo
        : Array.isArray(wrapped?.content)
          ? wrapped.content
          : [];
    return rows
      .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
      .filter((r) => typeof r['barcode'] === 'string')
      .map((r) => ({
        barcode: String(r['barcode']),
        buyboxOrder: num(r['buyboxOrder']),
        buyboxPrice: num(r['buyboxPrice']),
        hasMultipleSeller: typeof r['hasMultipleSeller'] === 'boolean' ? r['hasMultipleSeller'] : null,
        secondBuyboxPrice: num(r['secondBuyboxPrice']),
        thirdBuyboxPrice: num(r['thirdBuyboxPrice']),
      }));
  }

  private async filter<T>(
    stream: 'approved' | 'unapproved',
    maxSize: number,
    params: TrendyolProductFilterParams,
    opts?: Signal,
  ): Promise<TrendyolFilterPage<T>> {
    const { nextPageToken, page, size, ...rest } = params;
    const query: Record<string, TrendyolProductFilterParams[string]> = {
      ...rest,
      size: Math.min(Math.max(1, size ?? maxSize), maxSize),
    };
    if (nextPageToken) query['nextPageToken'] = nextPageToken;
    else query['page'] = page ?? 0;
    const res = await this.client.get<Partial<TrendyolFilterPage<T>> | undefined>(
      `${this.base()}/products/${stream}`,
      { query, signal: opts?.signal },
    );
    return { ...res, content: res?.content ?? [] };
  }

  private async *iterate<T>(
    stream: 'approved' | 'unapproved',
    maxSize: number,
    all: TrendyolProductFilterParams,
    opts?: Signal,
  ): AsyncGenerator<T> {
    const { page: _page, nextPageToken: _token, ...params } = all;
    const size = Math.min(Math.max(1, params.size ?? maxSize), maxSize);
    let page = 0;
    let token: string | undefined;
    for (;;) {
      const res: TrendyolFilterPage<T> = await this.filter<T>(
        stream,
        maxSize,
        { ...params, size, ...(token ? { nextPageToken: token } : { page }) },
        opts,
      );
      for (const row of res.content) yield row;
      if (res.content.length === 0) return;
      if (res.nextPageToken) {
        token = res.nextPageToken;
        continue;
      }
      if (token) return; // token chain ended
      page++;
      const offset = page * size;
      if (res.totalElements !== undefined && offset >= res.totalElements) return;
      if (res.totalElements === undefined && res.content.length < size) return;
      if (offset >= TRENDYOL_PRODUCT_FILTER_OFFSET_CAP) {
        // Trendyol gave no nextPageToken and offsets stop here: fail loudly instead of truncating.
        throw new RangeError(
          `Trendyol products: ${stream} filter reached the ${TRENDYOL_PRODUCT_FILTER_OFFSET_CAP} offset cap ` +
            'without a nextPageToken; narrow the filter (e.g. by date or brand)',
        );
      }
    }
  }
}
