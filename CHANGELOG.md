# Changelog

## Unreleased

- `TrendyolClient`: Basic auth, `User-Agent`, base/stage URL, timeouts, 429 retries with `Retry-After`.
- Client-side rate limiting for Trendyol's grouped product limits (from 14 Sep 2026), by listing limit tier, plus the 30/min per-barcode price limit.
- Typed errors: `TrendyolApiError`, `TrendyolRateLimitError`, `TrendyolTimeoutError`, `TrendyolNetworkError`.
- Catalog helpers (`client.catalog`): category tree + `flattenTrendyolCategories`, v2 category attributes, attribute values (one page or all pages), brand list and brand search by name.
- Product helpers (`client.products`, v2): create, unapproved / content / variant / delivery-info bulk updates, archive, delete, approved and unapproved filters with async iterators, product state by barcode (`null` on 404), batch request result + `waitForBatchRequest` + `getTrendyolBatchFailures`, buybox information.
- Price & inventory helpers (`client.inventory`): `update` (max 1000 items, validated before sending, per-barcode price limit), `updateAll` (splits and returns every batch id), `getTrendyolBatchItemResults`.
