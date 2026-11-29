# Changelog

## 0.1.0 (2026-11-30)

- `TrendyolClient`: Basic auth, `User-Agent`, base/stage URL, timeouts, 429 retries with `Retry-After`.
- Client-side rate limiting for Trendyol's grouped product limits (from 14 Sep 2026), by listing limit tier, plus the 30/min per-barcode price limit.
- Typed errors: `TrendyolApiError`, `TrendyolRateLimitError`, `TrendyolTimeoutError`, `TrendyolNetworkError`.
- Catalog helpers (`client.catalog`): category tree + `flattenTrendyolCategories`, v2 category attributes, attribute values (one page or all pages), brand list and brand search by name.
- Product helpers (`client.products`, v2): create, unapproved / content / variant / delivery-info bulk updates, archive, delete, approved and unapproved filters with async iterators, product state by barcode (`null` on 404), batch request result + `waitForBatchRequest` + `getTrendyolBatchFailures`, buybox information.
- Price & inventory helpers (`client.inventory`): `update` (max 1000 items, validated before sending, per-barcode price limit), `updateAll` (splits and returns every batch id), `getTrendyolBatchItemResults`.
- Order helpers (`client.orders`): `list` (dates as epoch ms, 14-day range check), `iterate` (pages + 14-day windows), `stream` / `iterateStream` (cursor), `getByOrderNumber`, `markPicking`, `markInvoiced`, `updateTrackingNumber`, `changeCargoProvider`, `sendInvoiceLink`; helpers `parseTrendyolOrderDate` (3-hour shift), `trendyolTrackingNumber` / `trendyolCargoProviderName` (Awaiting masks).
- Trendyol Seller MCP (`@esfasoft/trendyol/mcp`): OAuth 2.1 sign-in with dynamic client registration and PKCE (`createTrendyolMcpAuthorization`, `completeTrendyolMcpAuthorization`), `TrendyolMcpClient` (`listTools`, `callTool`; JSON and SSE answers; write tools refused unless `allowWriteTools`), `trendyolMcpForClaude` for the Claude API MCP connector (read-only allowlist), `claudeCodeTrendyolMcpCommand`.
- `trendyol-mcp` CLI: `login` (local callback or `--paste`), `status`, `logout`, `tools`, `call`, `claude-code`.
