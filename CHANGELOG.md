# Changelog

## Unreleased

- `TrendyolClient`: Basic auth, `User-Agent`, base/stage URL, timeouts, 429 retries with `Retry-After`.
- Client-side rate limiting for Trendyol's grouped product limits (from 14 Sep 2026), by listing limit tier, plus the 30/min per-barcode price limit.
- Typed errors: `TrendyolApiError`, `TrendyolRateLimitError`, `TrendyolTimeoutError`, `TrendyolNetworkError`.
- Catalog helpers (`client.catalog`): category tree + `flattenTrendyolCategories`, v2 category attributes, attribute values (one page or all pages), brand list and brand search by name.
