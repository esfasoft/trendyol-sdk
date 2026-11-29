import type { TrendyolClient } from './client.js';

/** One node of the Trendyol category tree. */
export interface TrendyolCategory {
  id: number;
  name: string;
  parentId?: number;
  subCategories?: TrendyolCategory[];
}

/** A category with its full path, as returned by {@link flattenTrendyolCategories}. */
export interface TrendyolFlatCategory {
  id: number;
  name: string;
  /** `null` for a root category. */
  parentId: number | null;
  /** Names from the root down to this category, e.g. `['Giyim', 'Elbise']`. */
  path: string[];
  /** `true` when the category has no children. Products can only be created on leaf categories. */
  leaf: boolean;
}

export interface TrendyolCategoryTreeResponse {
  categories: TrendyolCategory[];
}

/** One attribute of a category (`GET /integration/product/categories/{id}/attributes`). */
export interface TrendyolCategoryAttribute {
  attribute: { id: number; name: string };
  required: boolean;
  /** `true` when a free-text value (`customAttributeValue`) is accepted instead of a value id. */
  allowCustom: boolean;
  /** `true` when more than one value may be sent for this attribute. */
  allowMultipleAttributeValues?: boolean;
  /** `true` for attributes that split variants (e.g. size). */
  varianter?: boolean;
  /** `true` for attributes that split listings (e.g. colour). */
  slicer?: boolean;
  [key: string]: unknown;
}

export interface TrendyolCategoryAttributesResponse {
  id?: number;
  name?: string;
  displayName?: string;
  categoryAttributes: TrendyolCategoryAttribute[];
  [key: string]: unknown;
}

export interface TrendyolAttributeValue {
  attributeValueId: number;
  attributeValue: string;
}

export interface TrendyolAttributeValuesPage {
  content: TrendyolAttributeValue[];
  page?: number;
  size?: number;
  totalElements?: number;
  totalPages?: number;
}

export interface TrendyolBrand {
  id: number;
  name: string;
}

export interface TrendyolBrandsPage {
  brands: TrendyolBrand[];
}

export interface PageParams {
  /** Zero-based page number. Default 0. */
  page?: number;
  /** Page size. */
  size?: number;
}

/** Largest page size the attribute values service accepts. */
export const TRENDYOL_ATTRIBUTE_VALUES_MAX_PAGE_SIZE = 1000;
/** Largest page size the brand list service accepts. */
export const TRENDYOL_BRANDS_MAX_PAGE_SIZE = 1000;

/**
 * Turns the category tree into a flat list (depth-first, parents before children)
 * with each category's path and leaf flag.
 */
export function flattenTrendyolCategories(
  categories: readonly TrendyolCategory[],
): TrendyolFlatCategory[] {
  const out: TrendyolFlatCategory[] = [];
  const walk = (list: readonly TrendyolCategory[], parentId: number | null, path: string[]): void => {
    for (const c of list) {
      const children = c.subCategories ?? [];
      const own = [...path, c.name];
      out.push({ id: c.id, name: c.name, parentId, path: own, leaf: children.length === 0 });
      if (children.length > 0) walk(children, c.id, own);
    }
  };
  walk(categories, null, []);
  return out;
}

function segment(value: string | number, name: string): string {
  const s = String(value).trim();
  if (s === '') throw new TypeError(`Trendyol catalog: "${name}" is required`);
  return encodeURIComponent(s);
}

/**
 * Catalog endpoints: category tree, category attributes, attribute values, brands.
 * Use it as `client.catalog`.
 */
export class TrendyolCatalogApi {
  constructor(private readonly client: TrendyolClient) {}

  /** `GET /integration/product/product-categories`: the whole category tree. */
  async getCategoryTree(opts?: { signal?: AbortSignal }): Promise<TrendyolCategory[]> {
    const res = await this.client.get<Partial<TrendyolCategoryTreeResponse> | undefined>(
      '/integration/product/product-categories',
      { signal: opts?.signal },
    );
    return res?.categories ?? [];
  }

  /** The category tree as a flat list. See {@link flattenTrendyolCategories}. */
  async getCategories(opts?: { signal?: AbortSignal }): Promise<TrendyolFlatCategory[]> {
    return flattenTrendyolCategories(await this.getCategoryTree(opts));
  }

  /**
   * `GET /integration/product/categories/{categoryId}/attributes` (v2).
   * Values are not included; read them with {@link getAttributeValues} or {@link getAllAttributeValues}.
   */
  async getCategoryAttributes(
    categoryId: string | number,
    opts?: { signal?: AbortSignal },
  ): Promise<TrendyolCategoryAttributesResponse> {
    const res = await this.client.get<Partial<TrendyolCategoryAttributesResponse> | undefined>(
      `/integration/product/categories/${segment(categoryId, 'categoryId')}/attributes`,
      { signal: opts?.signal },
    );
    return { ...res, categoryAttributes: res?.categoryAttributes ?? [] };
  }

  /** `GET /integration/product/categories/{categoryId}/attributes/{attributeId}/values`: one page. */
  async getAttributeValues(
    categoryId: string | number,
    attributeId: string | number,
    params: PageParams & { signal?: AbortSignal } = {},
  ): Promise<TrendyolAttributeValuesPage> {
    const res = await this.client.get<Partial<TrendyolAttributeValuesPage> | undefined>(
      `/integration/product/categories/${segment(categoryId, 'categoryId')}/attributes/${segment(attributeId, 'attributeId')}/values`,
      {
        query: { page: params.page ?? 0, size: params.size ?? TRENDYOL_ATTRIBUTE_VALUES_MAX_PAGE_SIZE },
        signal: params.signal,
      },
    );
    return { ...res, content: res?.content ?? [] };
  }

  /**
   * Reads every page of an attribute's values.
   * Stops on an empty page, when `totalElements` is reached, or after `maxPages` (default 50).
   */
  async getAllAttributeValues(
    categoryId: string | number,
    attributeId: string | number,
    opts: { maxPages?: number; signal?: AbortSignal } = {},
  ): Promise<TrendyolAttributeValue[]> {
    const out: TrendyolAttributeValue[] = [];
    const maxPages = opts.maxPages ?? 50;
    for (let page = 0; page < maxPages; page++) {
      const res = await this.getAttributeValues(categoryId, attributeId, {
        page,
        size: TRENDYOL_ATTRIBUTE_VALUES_MAX_PAGE_SIZE,
        signal: opts.signal,
      });
      out.push(...res.content);
      if (res.content.length === 0) break;
      if (res.totalElements !== undefined && out.length >= res.totalElements) break;
      if (res.totalPages !== undefined && page + 1 >= res.totalPages) break;
    }
    return out;
  }

  /** `GET /integration/product/brands`: one page of brands. */
  async getBrands(params: PageParams & { signal?: AbortSignal } = {}): Promise<TrendyolBrand[]> {
    const res = await this.client.get<Partial<TrendyolBrandsPage> | undefined>(
      '/integration/product/brands',
      {
        query: { page: params.page ?? 0, size: params.size ?? TRENDYOL_BRANDS_MAX_PAGE_SIZE },
        signal: params.signal,
      },
    );
    return res?.brands ?? [];
  }

  /**
   * `GET /integration/product/brands/by-name`: brands whose name matches.
   * The service returns a bare array; the `{ brands }` shape is accepted too.
   */
  async searchBrandsByName(name: string, opts?: { signal?: AbortSignal }): Promise<TrendyolBrand[]> {
    const q = name.trim();
    if (q === '') throw new TypeError('Trendyol catalog: "name" is required');
    const res = await this.client.get<TrendyolBrand[] | Partial<TrendyolBrandsPage> | undefined>(
      '/integration/product/brands/by-name',
      { query: { name: q }, signal: opts?.signal },
    );
    if (Array.isArray(res)) return res;
    return res?.brands ?? [];
  }
}
