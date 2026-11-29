import { createHash, randomBytes } from 'node:crypto';
import {
  TRENDYOL_MCP_AUTH_BASE_URL,
  TRENDYOL_MCP_DEFAULT_PORT,
  TRENDYOL_MCP_DEFAULT_TOKEN_TTL_MS,
  TRENDYOL_MCP_SCOPE,
  TRENDYOL_MCP_URL,
} from './constants.js';
import { TrendyolMcpOAuthError } from './errors.js';

export interface TrendyolMcpOAuthOptions {
  /** Default {@link TRENDYOL_MCP_AUTH_BASE_URL}. */
  authBaseUrl?: string;
  /** MCP resource the token is for. Default {@link TRENDYOL_MCP_URL}. */
  resource?: string;
  fetch?: typeof fetch;
  /** Default 30 000 ms. */
  timeoutMs?: number;
  /** Default `esfasoft-trendyol-mcp`. */
  userAgent?: string;
}

/** A pending sign-in. Keep `state` and `codeVerifier` until the callback arrives (server-side: per user). */
export interface TrendyolMcpAuthorization {
  authorizationUrl: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeVerifier: string;
}

export interface TrendyolMcpToken {
  accessToken: string;
  tokenType: string;
  /** Epoch ms. */
  expiresAt: number;
  clientId: string;
  scope?: string;
}

/** `http://127.0.0.1:<port>/callback`, the only redirect shape Trendyol accepts for your own client. */
export function trendyolMcpRedirectUri(port: number = TRENDYOL_MCP_DEFAULT_PORT, host: '127.0.0.1' | 'localhost' = '127.0.0.1'): string {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new RangeError(`Invalid port ${port}`);
  return `http://${host}:${port}/callback`;
}

function opts(o: TrendyolMcpOAuthOptions): Required<TrendyolMcpOAuthOptions> {
  const f = o.fetch ?? globalThis.fetch;
  if (typeof f !== 'function') throw new TypeError('Trendyol MCP: no fetch implementation (Node 18.17+ or pass fetch)');
  return {
    authBaseUrl: (o.authBaseUrl ?? TRENDYOL_MCP_AUTH_BASE_URL).replace(/\/+$/, ''),
    resource: o.resource ?? TRENDYOL_MCP_URL,
    fetch: f,
    timeoutMs: o.timeoutMs ?? 30_000,
    userAgent: o.userAgent ?? 'esfasoft-trendyol-mcp',
  };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

/**
 * Dynamic client registration (`POST /register`). Register once per redirect URI and reuse the
 * `client_id`; Trendyol rejects redirect URIs that are not `http://127.0.0.1:<port>/callback` style.
 */
export async function registerTrendyolMcpClient(
  params: { redirectUri: string; clientName: string },
  options: TrendyolMcpOAuthOptions = {},
): Promise<string> {
  const o = opts(options);
  const res = await o.fetch(`${o.authBaseUrl}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': o.userAgent },
    body: JSON.stringify({
      client_name: params.clientName,
      redirect_uris: [params.redirectUri],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: TRENDYOL_MCP_SCOPE,
    }),
    signal: AbortSignal.timeout(o.timeoutMs),
  });
  const body = await readJson(res);
  const clientId = str(body['client_id']);
  if (!res.ok || !clientId) {
    const error = str(body['error']);
    throw new TrendyolMcpOAuthError(
      `Trendyol MCP client registration failed (HTTP ${res.status}${error ? `, ${error}` : ''}${
        str(body['error_description']) ? `: ${String(body['error_description'])}` : ''
      })`,
      { status: res.status, error },
    );
  }
  return clientId;
}

/**
 * Starts a sign-in: PKCE (S256) + `state`, returns the URL to open in the seller's browser.
 * Registers a client when `clientId` is not given.
 */
export async function createTrendyolMcpAuthorization(
  params: { redirectUri?: string; clientId?: string; clientName?: string } = {},
  options: TrendyolMcpOAuthOptions = {},
): Promise<TrendyolMcpAuthorization> {
  const o = opts(options);
  const redirectUri = params.redirectUri ?? trendyolMcpRedirectUri();
  const clientId =
    params.clientId ??
    (await registerTrendyolMcpClient({ redirectUri, clientName: params.clientName ?? 'Trendyol MCP client' }, options));
  const codeVerifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(codeVerifier).digest('base64url');
  const state = randomBytes(24).toString('base64url');
  const url = new URL(`${o.authBaseUrl}/authorize`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', TRENDYOL_MCP_SCOPE);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('resource', o.resource);
  return { authorizationUrl: url.toString(), clientId, redirectUri, state, codeVerifier };
}

/**
 * Reads `code` / `state` / `error` from the callback. Accepts the full URL, only the query
 * (`?code=..`) or `code=..&state=..`. Useful on servers: the browser lands on a 127.0.0.1 page that
 * does not load, and the user pastes its address back.
 */
export function parseTrendyolMcpCallback(input: string): { code: string | null; state: string | null; error: string | null } {
  const raw = (input ?? '').trim();
  if (!raw) return { code: null, state: null, error: null };
  const q = raw.includes('?') ? raw.slice(raw.indexOf('?') + 1) : raw;
  const p = new URLSearchParams(q.split('#')[0]);
  return { code: p.get('code'), state: p.get('state'), error: p.get('error_description') ?? p.get('error') };
}

/**
 * Finishes a sign-in: checks `state`, exchanges the code (`POST /token`) and returns the token.
 * `callback` is the redirected URL (or its query).
 */
export async function completeTrendyolMcpAuthorization(
  authorization: Pick<TrendyolMcpAuthorization, 'clientId' | 'redirectUri' | 'state' | 'codeVerifier'>,
  callback: string,
  options: TrendyolMcpOAuthOptions = {},
): Promise<TrendyolMcpToken> {
  const { code, state, error } = parseTrendyolMcpCallback(callback);
  if (error) throw new TrendyolMcpOAuthError(`Trendyol sign-in was not completed: ${error}`, { error });
  if (!code || !state) throw new TrendyolMcpOAuthError('The callback has no code or state');
  if (state !== authorization.state) {
    throw new TrendyolMcpOAuthError('The callback state does not match this sign-in; start again');
  }
  return exchangeTrendyolMcpCode({ ...authorization, code }, options);
}

/** `POST /token` with `grant_type=authorization_code` and the PKCE verifier. */
export async function exchangeTrendyolMcpCode(
  params: { clientId: string; redirectUri: string; codeVerifier: string; code: string },
  options: TrendyolMcpOAuthOptions = {},
): Promise<TrendyolMcpToken> {
  const o = opts(options);
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: params.clientId,
    code_verifier: params.codeVerifier,
    resource: o.resource,
  });
  const res = await o.fetch(`${o.authBaseUrl}/token`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
      'User-Agent': o.userAgent,
    },
    body: form.toString(),
    signal: AbortSignal.timeout(o.timeoutMs),
  });
  const body = await readJson(res);
  const accessToken = str(body['access_token']);
  if (!res.ok || !accessToken) {
    const error = str(body['error']);
    throw new TrendyolMcpOAuthError(
      error === 'invalid_grant'
        ? 'The code was already used or has expired; start the sign-in again'
        : `Trendyol did not issue a token (HTTP ${res.status}${error ? `, ${error}` : ''})`,
      { status: res.status, error },
    );
  }
  const expiresIn = typeof body['expires_in'] === 'number' && body['expires_in'] > 0 ? body['expires_in'] * 1000 : null;
  const scope = str(body['scope']);
  return {
    accessToken,
    tokenType: str(body['token_type']) ?? 'Bearer',
    expiresAt: Date.now() + (expiresIn ?? TRENDYOL_MCP_DEFAULT_TOKEN_TTL_MS),
    clientId: params.clientId,
    ...(scope ? { scope } : {}),
  };
}

/** `true` when the token expires within `windowMs` (default 24 h). There is no refresh: sign in again. */
export function trendyolMcpTokenExpiresSoon(
  token: Pick<TrendyolMcpToken, 'expiresAt'>,
  windowMs: number = 24 * 60 * 60 * 1000,
  now: number = Date.now(),
): boolean {
  return token.expiresAt - now <= windowMs;
}
