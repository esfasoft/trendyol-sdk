/**
 * Trendyol Seller Center MCP (Model Context Protocol) server.
 *
 * Measured on 2026-11-25; Trendyol does not document these values publicly:
 * - Streamable HTTP, JSON-RPC 2.0. Answers come as JSON or as `text/event-stream`.
 * - OAuth 2.1 with dynamic client registration (`/register`), public client, PKCE S256,
 *   `authorization_code` grant only. **No refresh token**: the access token is opaque,
 *   lives about 7 days, then the seller signs in again.
 * - Redirect URIs accepted at registration: `http://127.0.0.1:<port>/callback` or
 *   `http://localhost:<port>/callback` (port required, path exactly `/callback`),
 *   plus Trendyol's own allowlist for claude.ai and chatgpt.com. Other hosts are rejected.
 * - Sign-in is the seller's Trendyol account; the first attempt sometimes fails, a retry works.
 */
export const TRENDYOL_MCP_URL = 'https://seller-mcp-federation-gw.trendyol.com/mcp';
export const TRENDYOL_MCP_AUTH_BASE_URL = 'https://seller-mcp-auth.trendyol.com';
export const TRENDYOL_MCP_SCOPE = 'mcp';
export const TRENDYOL_MCP_PROTOCOL_VERSION = '2025-06-18';
export const TRENDYOL_MCP_DEFAULT_PORT = 33418;
/** Used when the token response has no `expires_in`. */
export const TRENDYOL_MCP_DEFAULT_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Tools that change data in the seller account. {@link TrendyolMcpClient} refuses them
 * unless `allowWriteTools: true`, and {@link trendyolMcpForClaude} leaves them disabled.
 * Price and stock changes made through them cannot be undone.
 */
export const TRENDYOL_MCP_WRITE_TOOLS = [
  'updateSellerProductPrice',
  'updateSellerProductStock',
  'updateSellerProductArchiveStatus',
  'createBrand',
] as const;
export type TrendyolMcpWriteTool = (typeof TRENDYOL_MCP_WRITE_TOOLS)[number];

/** Read-only tools seen on the server (version 3.2.5, 2026-11). The server may add more; `listTools()` is the source of truth. */
export const TRENDYOL_MCP_READ_TOOLS = [
  'getSessionInfo',
  'getServerCapabilities',
  'getStorefronts',
  'getSellerMarkets',
  'getZones',
  'getStorePerformanceMetrics',
  'getLiveMonitorMetrics',
  'getLiveMonitorTopProducts',
  'getProducts',
  'getBrands',
  'getCategoryTree',
  'getCategoryAttributes',
  'getCategoryAttributeValues',
  'getShipmentPackages',
  'getOperations',
  'getPriceInventoryOperationStatus',
  'waitForPriceInventoryOperation',
  'getSalesByBrand',
  'getSalesByCategory',
  'getSalesByContent',
  'getSalesByContentDetails',
  'getSalesByContentSummary',
  'getSalesByCountry',
  'getSalesByProduct',
  'getSalesBrands',
  'getSalesCategories',
  'getInteractions',
  'getInteractionsBrands',
  'getInteractionsCategories',
  'getInteractionsConversionRate',
  'getCampaigns',
  'getCampaignBrands',
  'getCampaignCategories',
  'getCampaignContentBased',
  'getCampaignGraph',
  'getCampaignListingBased',
  'getCampaignSummary',
  'getDeals',
  'getDealBrands',
  'getDealCategories',
  'getDealSummary',
  'getFlashes',
  'getFlashBrands',
  'getFlashCategories',
  'getFlashSummary',
  'getDiscounts',
  'getDiscountTypes',
  'getDiscountStatusTypes',
  'getPromotionToolMetrics',
  'getCollectToWinCoupons',
  'getCommentToWinCoupons',
  'getFollowToWinCoupons',
  'getDemandCoupons',
  'getProductCommissionPlans',
  'getProductCommissionPlansBrands',
  'getProductCommissionPlansCategories',
  'getProductCommissionPlansSummary',
  'getProductCommissionPlansSummaryEarning',
  'getTrendyolPlusTariff',
  'getTrendyolPlusTariffBrands',
  'getTrendyolPlusTariffCategories',
  'getProductQualityPerformance',
  'getProductQualityPerformanceBrands',
  'getProductQualityPerformanceReasons',
  'getProductReviews',
  'getProductReviewBrands',
  'getProductReviewCategories',
  'getProductReviewDetails',
  'getProductReviewSummary',
  'getSellerReviews',
  'getSellerReviewBrands',
  'getSellerReviewCategories',
  'getDistributionReport',
  'getDistributionAverageOrderMetrics',
  'getDistributionBrands',
  'getDistributionCategories',
  'getDistributionCity',
  'getDistributionDistrict',
] as const;
export type TrendyolMcpReadTool = (typeof TRENDYOL_MCP_READ_TOOLS)[number];

export function isTrendyolMcpWriteTool(name: string): boolean {
  return (TRENDYOL_MCP_WRITE_TOOLS as readonly string[]).includes(name);
}
