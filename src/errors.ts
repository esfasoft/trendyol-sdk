import type { TrendyolRateRule } from './rate-limit.js';

/** Base class for every error thrown by this package. */
export class TrendyolError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TrendyolError';
  }
}

/** The Trendyol API answered with a non-2xx status. */
export class TrendyolApiError extends TrendyolError {
  readonly status: number;
  readonly method: string;
  readonly path: string;
  /** Parsed JSON body when the response was JSON, otherwise the raw text. */
  readonly body: unknown;
  /** Delay suggested by the `Retry-After` header, if any. */
  readonly retryAfterMs: number | null;

  constructor(params: {
    status: number;
    method: string;
    path: string;
    body: unknown;
    retryAfterMs?: number | null;
  }) {
    const detail = extractErrorMessage(params.body);
    super(
      `Trendyol API ${params.status} on ${params.method} ${params.path}` +
        (detail ? `: ${detail}` : ''),
    );
    this.name = 'TrendyolApiError';
    this.status = params.status;
    this.method = params.method;
    this.path = params.path;
    this.body = params.body;
    this.retryAfterMs = params.retryAfterMs ?? null;
  }

  /** 401/403: wrong API key/secret, or the seller is not authorised for this call. */
  get isAuthError(): boolean {
    return this.status === 401 || this.status === 403;
  }

  /**
   * 556: Trendyol's gateway rejected the `User-Agent`. It must be
   * `{sellerId} - {integration name}` exactly as shown in the seller panel.
   */
  get isUserAgentError(): boolean {
    return this.status === 556;
  }
}

/**
 * The local rate limiter would have to wait longer than `maxWaitMs`, so the
 * request was not sent at all.
 */
export class TrendyolRateLimitError extends TrendyolError {
  constructor(
    message: string,
    readonly retryAfterMs: number,
    readonly rule: TrendyolRateRule | null,
  ) {
    super(message);
    this.name = 'TrendyolRateLimitError';
  }
}

/** The request did not finish within `timeoutMs`. */
export class TrendyolTimeoutError extends TrendyolError {
  constructor(
    readonly method: string,
    readonly path: string,
    readonly timeoutMs: number,
  ) {
    super(`Trendyol request timed out after ${timeoutMs} ms: ${method} ${path}`);
    this.name = 'TrendyolTimeoutError';
  }
}

/** Network failure before any HTTP response (DNS, TLS, connection reset…). */
export class TrendyolNetworkError extends TrendyolError {
  constructor(
    readonly method: string,
    readonly path: string,
    cause: unknown,
  ) {
    super(
      `Trendyol request failed: ${method} ${path}: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = 'TrendyolNetworkError';
  }
}

/** Trendyol error bodies come in a few shapes; pick the most useful text. */
function extractErrorMessage(body: unknown): string | null {
  if (typeof body === 'string') {
    const text = body.trim();
    return text ? text.slice(0, 500) : null;
  }
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const errors = b['errors'];
  if (Array.isArray(errors) && errors.length > 0) {
    const messages = errors
      .map((e) =>
        e && typeof e === 'object'
          ? String((e as Record<string, unknown>)['message'] ?? (e as Record<string, unknown>)['key'] ?? '')
          : String(e),
      )
      .filter((m) => m.length > 0);
    if (messages.length > 0) return messages.join('; ').slice(0, 500);
  }
  for (const key of ['message', 'errorMessage', 'error', 'exception']) {
    const v = b[key];
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 500);
  }
  return null;
}
