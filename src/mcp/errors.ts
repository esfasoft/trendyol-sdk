import { TrendyolError } from '../errors.js';

/** The MCP access token is missing, expired or revoked (HTTP 401). Sign in again. */
export class TrendyolMcpAuthError extends TrendyolError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TrendyolMcpAuthError';
  }
}

/** An MCP call failed: tool error, JSON-RPC error, unreadable answer or refused tool. */
export class TrendyolMcpError extends TrendyolError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TrendyolMcpError';
  }
}

/** Registration, authorization or token exchange failed. */
export class TrendyolMcpOAuthError extends TrendyolError {
  readonly status: number | null;
  readonly error: string | null;
  constructor(message: string, params: { status?: number | null; error?: string | null } = {}) {
    super(message);
    this.name = 'TrendyolMcpOAuthError';
    this.status = params.status ?? null;
    this.error = params.error ?? null;
  }
}
