import type { TrendyolClient } from './client.js';

/** Largest page the order endpoints return. */
export const TRENDYOL_ORDERS_MAX_PAGE_SIZE = 200;
/** Longest `startDate`–`endDate` range one order query accepts. */
export const TRENDYOL_ORDERS_MAX_RANGE_MS = 14 * 24 * 60 * 60 * 1000;

/** Package status as Trendyol reports it. Other values may appear; they come through as strings. */
export type TrendyolShipmentPackageStatus =
  | 'Awaiting'
  | 'Created'
  | 'Picking'
  | 'Invoiced'
  | 'Shipped'
  | 'Delivered'
  | 'UnDelivered'
  | 'Cancelled'
  | 'Returned'
  | 'UnPacked'
  | 'UnSupplied'
  | (string & {});

export interface TrendyolOrderAddress {
  firstName?: string;
  lastName?: string;
  fullName?: string;
  fullAddress?: string;
  address1?: string;
  address2?: string;
  city?: string;
  cityCode?: number | string;
  district?: string;
  districtId?: number;
  neighborhood?: string;
  postalCode?: string;
  countryCode?: string;
  phone?: string;
  [key: string]: unknown;
}

export interface TrendyolOrderLine {
  /** Line id. Status updates take this as `lineId`. */
  id: number;
  quantity: number;
  barcode?: string;
  merchantSku?: string;
  stockCode?: string;
  productName?: string;
  productCode?: number | string;
  productColor?: string;
  productSize?: string;
  /** Unit price after discounts (what the customer paid per item). */
  price?: number;
  /** Unit price before discounts. Per item, not the line total. */
  amount?: number;
  /** Seller discount per item. */
  discount?: number;
  /** Trendyol-funded discount per item. */
  tyDiscount?: number;
  vatBaseAmount?: number;
  /** VAT rate in percent (10, 20...). Missing on some old orders. */
  vatRate?: number;
  currencyCode?: string;
  orderLineItemStatusName?: string;
  cancelReason?: string;
  cancelledBy?: string;
  [key: string]: unknown;
}

/**
 * One shipment package. Trendyol calls this an "order", but an order (`orderNumber`) can be
 * split into several packages; `id` is the package id that write endpoints take.
 */
export interface TrendyolShipmentPackage {
  id: number;
  orderNumber: string;
  status?: TrendyolShipmentPackageStatus;
  shipmentPackageStatus?: TrendyolShipmentPackageStatus;
  /**
   * Epoch ms, but **Turkey local time encoded as if it were UTC** (3 hours ahead).
   * Use {@link parseTrendyolOrderDate} for the real instant.
   */
  orderDate?: number;
  lastModifiedDate?: number;
  /** Deadline to hand the package to the carrier (epoch ms). */
  agreedDeliveryDate?: number;
  /** Comes as a number. While `Awaiting` it is masked as `0`; see {@link trendyolTrackingNumber}. */
  cargoTrackingNumber?: number | string;
  /** While `Awaiting` it is masked as `***`. */
  cargoProviderName?: string;
  cargoTrackingLink?: string;
  customerId?: number;
  customerFirstName?: string;
  customerLastName?: string;
  customerEmail?: string;
  totalPrice?: number;
  totalDiscount?: number;
  currencyCode?: string;
  shipmentAddress?: TrendyolOrderAddress;
  invoiceAddress?: TrendyolOrderAddress;
  lines?: TrendyolOrderLine[];
  /** `createdDate` here is real UTC (no 3-hour shift). */
  packageHistories?: Array<{ createdDate?: number; status?: string }>;
  micro?: boolean;
  [key: string]: unknown;
}

export interface TrendyolOrdersPage {
  page?: number;
  size?: number;
  totalPages?: number;
  totalElements?: number;
  content: TrendyolShipmentPackage[];
}

export interface TrendyolOrdersQuery {
  /** `Date` or epoch ms. Max 14 days to `endDate` per request ({@link TrendyolOrdersApi.iterate} splits longer ranges). */
  startDate?: Date | number;
  endDate?: Date | number;
  status?: TrendyolShipmentPackageStatus;
  orderNumber?: string;
  shipmentPackageIds?: Array<number | string>;
  orderByField?: 'PackageLastModifiedDate' | 'CreatedDate' | (string & {});
  orderByDirection?: 'ASC' | 'DESC';
  /** Max 200. Default 200. */
  size?: number;
  page?: number;
  /** Any other documented filter. */
  [key: string]: string | number | boolean | Date | Array<number | string> | undefined;
}

export interface TrendyolOrdersStreamQuery {
  lastModifiedStartDate?: Date | number;
  lastModifiedEndDate?: Date | number;
  /** Comma-separated line statuses. */
  packageItemStatuses?: string;
  /** Max 200. Default 200. */
  size?: number;
  nextCursor?: string;
}

export interface TrendyolOrdersStreamPage {
  content: TrendyolShipmentPackage[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface TrendyolPackageLineQuantity {
  lineId: number | string;
  quantity: number;
}

type Signal = { signal?: AbortSignal };

const HOUR_MS = 60 * 60 * 1000;

/**
 * Real instant of `orderDate`. Trendyol sends Turkey local time (UTC+3) as if it were UTC,
 * so the raw value is 3 hours ahead. `packageHistories[].createdDate` does not have this shift.
 */
export function parseTrendyolOrderDate(orderDate: number | null | undefined): Date | null {
  if (typeof orderDate !== 'number' || !Number.isFinite(orderDate) || orderDate <= 0) return null;
  return new Date(orderDate - 3 * HOUR_MS);
}

/**
 * Tracking number as a string, or `null` when there is none yet. Trendyol sends it as a number
 * and masks it as `0` while the package is `Awaiting`; storing that mask would overwrite a real value.
 */
export function trendyolTrackingNumber(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (s === '' || s === '0' || /^\*+$/.test(s)) return null;
  return s;
}

/** Cargo provider name, or `null` while Trendyol masks it as `***`. */
export function trendyolCargoProviderName(value: string | null | undefined): string | null {
  const s = (value ?? '').trim();
  return s === '' || /^\*+$/.test(s) ? null : s;
}

function epochMs(v: Date | number, name: string): number {
  const ms = v instanceof Date ? v.getTime() : v;
  if (!Number.isFinite(ms)) throw new TypeError(`Trendyol orders: ${name} is not a valid date`);
  return ms;
}

function packageId(id: number | string): string {
  const s = String(id).trim();
  if (!/^\d+$/.test(s)) throw new TypeError(`Trendyol orders: invalid package id ${JSON.stringify(id)}`);
  return s;
}

function checkLines(lines: readonly TrendyolPackageLineQuantity[]): Array<{ lineId: number; quantity: number }> {
  if (lines.length === 0) throw new TypeError('Trendyol orders: needs the package lines (lineId + quantity)');
  return lines.map((l, i) => {
    const lineId = Number(l.lineId);
    if (!Number.isSafeInteger(lineId) || lineId <= 0) throw new TypeError(`Trendyol orders: line ${i} has no valid lineId`);
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
      throw new RangeError(`Trendyol orders: line ${i} quantity must be a whole number > 0`);
    }
    return { lineId, quantity: l.quantity };
  });
}

/**
 * Order (shipment package) endpoints. Use it as `client.orders`.
 *
 * Covers the daily loop: list or stream packages, mark them `Picking` / `Invoiced`,
 * set the tracking number or carrier, send the e-invoice link.
 */
export class TrendyolOrdersApi {
  constructor(private readonly client: TrendyolClient) {}

  private base(): string {
    return `/integration/order/sellers/${encodeURIComponent(this.client.sellerId)}`;
  }

  /** One page of `GET .../orders`. Dates are sent as epoch ms (ISO strings get a 400). */
  async list(params: TrendyolOrdersQuery = {}, opts?: Signal): Promise<TrendyolOrdersPage> {
    const { startDate, endDate, shipmentPackageIds, size, page, ...rest } = params;
    const query: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(rest)) {
      if (v === undefined) continue;
      if (v instanceof Date) query[k] = v.getTime();
      else if (Array.isArray(v)) query[k] = v.join(',');
      else query[k] = v;
    }
    if (startDate !== undefined) query['startDate'] = epochMs(startDate, 'startDate');
    if (endDate !== undefined) query['endDate'] = epochMs(endDate, 'endDate');
    if (
      typeof query['startDate'] === 'number' &&
      typeof query['endDate'] === 'number' &&
      query['endDate'] - query['startDate'] > TRENDYOL_ORDERS_MAX_RANGE_MS
    ) {
      throw new RangeError('Trendyol orders: startDate–endDate may span at most 14 days; use iterate() for longer ranges');
    }
    if (shipmentPackageIds?.length) query['shipmentPackageIds'] = shipmentPackageIds.join(',');
    query['size'] = Math.min(Math.max(1, size ?? TRENDYOL_ORDERS_MAX_PAGE_SIZE), TRENDYOL_ORDERS_MAX_PAGE_SIZE);
    query['page'] = page ?? 0;
    const res = await this.client.get<Partial<TrendyolOrdersPage> | undefined>(`${this.base()}/orders`, {
      query,
      signal: opts?.signal,
    });
    return { ...res, content: res?.content ?? [] };
  }

  /**
   * Every package matching the query, page by page. A range longer than 14 days is split into
   * 14-day windows (oldest first). Without `startDate` Trendyol applies its own default window.
   */
  async *iterate(params: TrendyolOrdersQuery = {}, opts?: Signal): AsyncGenerator<TrendyolShipmentPackage> {
    const { page: _page, ...rest } = params;
    const windows: Array<[number | undefined, number | undefined]> = [];
    if (rest.startDate !== undefined) {
      const start = epochMs(rest.startDate, 'startDate');
      const end = rest.endDate !== undefined ? epochMs(rest.endDate, 'endDate') : Date.now();
      if (end < start) throw new RangeError('Trendyol orders: endDate is before startDate');
      for (let from = start; from < end; from += TRENDYOL_ORDERS_MAX_RANGE_MS) {
        windows.push([from, Math.min(from + TRENDYOL_ORDERS_MAX_RANGE_MS, end)]);
      }
      if (windows.length === 0) windows.push([start, end]);
    } else {
      windows.push([undefined, rest.endDate !== undefined ? epochMs(rest.endDate, 'endDate') : undefined]);
    }
    for (const [startDate, endDate] of windows) {
      for (let page = 0; ; page++) {
        const res = await this.list({ ...rest, startDate, endDate, page }, opts);
        for (const pkg of res.content) yield pkg;
        const totalPages = res.totalPages ?? 0;
        if (res.content.length === 0 || page + 1 >= totalPages) break;
      }
    }
  }

  /**
   * One page of `GET .../orders/stream`: cursor based, newest change first, max 200.
   * Good for "what changed since my last sync".
   */
  async stream(params: TrendyolOrdersStreamQuery = {}, opts?: Signal): Promise<TrendyolOrdersStreamPage> {
    const query: Record<string, string | number> = {
      size: Math.min(Math.max(1, params.size ?? TRENDYOL_ORDERS_MAX_PAGE_SIZE), TRENDYOL_ORDERS_MAX_PAGE_SIZE),
    };
    if (params.nextCursor) query['nextCursor'] = params.nextCursor;
    if (params.lastModifiedStartDate !== undefined) {
      query['lastModifiedStartDate'] = epochMs(params.lastModifiedStartDate, 'lastModifiedStartDate');
    }
    if (params.lastModifiedEndDate !== undefined) {
      query['lastModifiedEndDate'] = epochMs(params.lastModifiedEndDate, 'lastModifiedEndDate');
    }
    if (params.packageItemStatuses) query['packageItemStatuses'] = params.packageItemStatuses;
    const res = await this.client.get<Partial<TrendyolOrdersStreamPage> | undefined>(`${this.base()}/orders/stream`, {
      query,
      signal: opts?.signal,
    });
    return { content: res?.content ?? [], hasMore: res?.hasMore === true, nextCursor: res?.nextCursor ?? null };
  }

  /** Follows `nextCursor` until `hasMore` is false. */
  async *iterateStream(
    params: Omit<TrendyolOrdersStreamQuery, 'nextCursor'> = {},
    opts?: Signal,
  ): AsyncGenerator<TrendyolShipmentPackage> {
    let cursor: string | undefined;
    for (;;) {
      const res = await this.stream({ ...params, ...(cursor ? { nextCursor: cursor } : {}) }, opts);
      for (const pkg of res.content) yield pkg;
      if (!res.hasMore || !res.nextCursor || res.nextCursor === cursor) return;
      cursor = res.nextCursor;
    }
  }

  /** All packages of one order. An order can have several packages; pick by `id`, not by position. */
  async getByOrderNumber(orderNumber: string, opts?: Signal): Promise<TrendyolShipmentPackage[]> {
    const n = orderNumber?.trim();
    if (!n) throw new TypeError('Trendyol orders: orderNumber is required');
    return (await this.list({ orderNumber: n, size: 50 }, opts)).content;
  }

  /**
   * Marks a package `Picking` ("İşleme al"). Send the package lines with their quantities;
   * Trendyol rejects an empty `lines`.
   */
  async markPicking(id: number | string, lines: readonly TrendyolPackageLineQuantity[], opts?: Signal): Promise<void> {
    await this.client.put(
      `${this.base()}/shipment-packages/${packageId(id)}`,
      { lines: checkLines(lines), params: {}, status: 'Picking' },
      { signal: opts?.signal },
    );
  }

  /** Marks a package `Invoiced` with the invoice number. */
  async markInvoiced(
    id: number | string,
    lines: readonly TrendyolPackageLineQuantity[],
    invoiceNumber: string,
    opts?: Signal,
  ): Promise<void> {
    const inv = invoiceNumber?.trim();
    if (!inv) throw new TypeError('Trendyol orders: invoiceNumber is required');
    await this.client.put(
      `${this.base()}/shipment-packages/${packageId(id)}`,
      { lines: checkLines(lines), params: { invoiceNumber: inv }, status: 'Invoiced' },
      { signal: opts?.signal },
    );
  }

  /**
   * Sets the tracking number (for seller-contracted carriers). Trendyol accepts it only while the
   * package is `Picking` or `Invoiced`; to change the carrier of a `Created` package use
   * {@link changeCargoProvider}.
   */
  async updateTrackingNumber(id: number | string, trackingNumber: string, opts?: Signal): Promise<void> {
    const t = trackingNumber?.trim();
    if (!t) throw new TypeError('Trendyol orders: trackingNumber is required');
    await this.client.put(
      `${this.base()}/shipment-packages/${packageId(id)}/update-tracking-number`,
      { trackingNumber: t },
      { signal: opts?.signal },
    );
  }

  /**
   * Changes the carrier (`cargoProvider` is Trendyol's code, e.g. `YKMP`, `ARASMP`). Works in any
   * open status, including `Created`. Trendyol then issues a new tracking number; read it back with
   * {@link getByOrderNumber}.
   */
  async changeCargoProvider(id: number | string, cargoProvider: string, opts?: Signal): Promise<void> {
    const code = cargoProvider?.trim();
    if (!code) throw new TypeError('Trendyol orders: cargoProvider is required');
    await this.client.put(
      `${this.base()}/shipment-packages/${packageId(id)}/cargo-providers`,
      { cargoProvider: code },
      { signal: opts?.signal },
    );
  }

  /** Sends the e-invoice / e-archive link of a package (`POST /integration/sellers/{id}/seller-invoice-links`). */
  async sendInvoiceLink(
    params: { packageId: number | string; invoiceLink: string; invoiceNumber?: string; invoiceDate?: Date | number },
    opts?: Signal,
  ): Promise<void> {
    const link = params.invoiceLink?.trim();
    if (!link || !/^https?:\/\//i.test(link)) throw new TypeError('Trendyol orders: invoiceLink must be an http(s) URL');
    const body: Record<string, unknown> = {
      invoiceLink: link,
      shipmentPackageId: Number(packageId(params.packageId)),
      invoiceDateTime: epochMs(params.invoiceDate ?? Date.now(), 'invoiceDate'),
    };
    if (params.invoiceNumber?.trim()) body['invoiceNumber'] = params.invoiceNumber.trim();
    await this.client.post(
      `/integration/sellers/${encodeURIComponent(this.client.sellerId)}/seller-invoice-links`,
      body,
      { signal: opts?.signal },
    );
  }
}
