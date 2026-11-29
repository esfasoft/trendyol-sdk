import { TRENDYOL_MCP_PROTOCOL_VERSION, TRENDYOL_MCP_URL, isTrendyolMcpWriteTool } from './constants.js';
import { TrendyolMcpAuthError, TrendyolMcpError } from './errors.js';

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** Result of `tools/call` as the MCP spec defines it. */
export interface TrendyolMcpToolResult {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

/** One entry of `tools/list`. */
export interface TrendyolMcpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

export interface TrendyolMcpClientOptions {
  /** OAuth access token from the sign-in (see `createTrendyolMcpAuthorization`). */
  accessToken: string;
  /** Default {@link TRENDYOL_MCP_URL}. */
  url?: string;
  /** Write tools (price, stock, archive, brand) are refused unless this is `true`. */
  allowWriteTools?: boolean;
  fetch?: typeof fetch;
  /** Per request. Default 60 000 ms. */
  timeoutMs?: number;
  /** Sent in `initialize`. Default `{ name: 'esfasoft-trendyol-mcp', version: '0' }`. */
  clientInfo?: { name: string; version: string };
  userAgent?: string;
  /** Mainly for tests. */
  sleep?: (ms: number) => Promise<void>;
}

/** Picks the JSON-RPC message with `id` out of a `text/event-stream` body. */
export function parseMcpSseMessage(body: string, id: number | string): JsonRpcResponse | null {
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trimStart())
      .join('\n');
    if (!data) continue;
    try {
      const msg = JSON.parse(data) as JsonRpcResponse;
      if (msg && msg.id === id) return msg;
    } catch {
      // partial event, try the next block
    }
  }
  return null;
}

/** The useful part of a tool result: `structuredContent`, else the first text part (parsed as JSON when possible). */
export function trendyolMcpToolPayload(result: TrendyolMcpToolResult | null | undefined): unknown {
  if (!result) return null;
  if (result.structuredContent !== undefined && result.structuredContent !== null) return result.structuredContent;
  const text = result.content?.find((c) => c.type === 'text' && typeof c.text === 'string')?.text;
  if (text === undefined) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/**
 * Minimal client for Trendyol's Seller Center MCP server, for scripts and backends
 * (no LLM needed). One instance keeps one MCP session.
 *
 * - `listTools()` / `callTool(name, args)` over streamable HTTP (JSON or SSE answers).
 * - Retries once on network errors, 5xx and 429.
 * - HTTP 401 throws {@link TrendyolMcpAuthError}: the token expired (about 7 days, no refresh).
 * - Write tools are refused unless `allowWriteTools: true`.
 */
export class TrendyolMcpClient {
  private readonly url: string;
  private readonly accessToken: string;
  private readonly allowWriteTools: boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly clientInfo: { name: string; version: string };
  private readonly userAgent: string;
  private readonly sleep: (ms: number) => Promise<void>;
  private sessionId: string | null = null;
  private nextId = 1;
  private initializing: Promise<void> | null = null;

  constructor(options: TrendyolMcpClientOptions) {
    if (!options.accessToken || options.accessToken.trim() === '') {
      throw new TypeError('TrendyolMcpClient: "accessToken" is required');
    }
    this.accessToken = options.accessToken.trim();
    this.url = options.url ?? TRENDYOL_MCP_URL;
    this.allowWriteTools = options.allowWriteTools === true;
    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== 'function') throw new TypeError('TrendyolMcpClient: no fetch implementation');
    this.fetchImpl = f;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.clientInfo = options.clientInfo ?? { name: 'esfasoft-trendyol-mcp', version: '0' };
    this.userAgent = options.userAgent ?? 'esfasoft-trendyol-mcp';
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** All tools the server offers (follows `nextCursor`). */
  async listTools(): Promise<TrendyolMcpTool[]> {
    await this.ensureInitialized();
    const out: TrendyolMcpTool[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const res = (await this.request('tools/list', cursor ? { cursor } : {})) as {
        tools?: TrendyolMcpTool[];
        nextCursor?: string;
      } | null;
      out.push(...(res?.tools ?? []));
      if (!res?.nextCursor) break;
      cursor = res.nextCursor;
    }
    return out;
  }

  /** Calls a tool and returns its payload (see {@link trendyolMcpToolPayload}). Throws when the tool reports an error. */
  async callTool<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = await this.callToolRaw(name, args);
    if (result.isError) {
      const payload = trendyolMcpToolPayload(result);
      const msg = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}).slice(0, 500);
      throw new TrendyolMcpError(`${name} returned an error: ${msg}`);
    }
    return trendyolMcpToolPayload(result) as T;
  }

  /** Calls a tool and returns the raw MCP result, including `isError` results. */
  async callToolRaw(name: string, args: Record<string, unknown> = {}): Promise<TrendyolMcpToolResult> {
    if (isTrendyolMcpWriteTool(name) && !this.allowWriteTools) {
      throw new TrendyolMcpError(`${name} changes seller data; pass allowWriteTools: true to call it`);
    }
    await this.ensureInitialized();
    const result = (await this.request('tools/call', { name, arguments: args })) as TrendyolMcpToolResult | null;
    return result ?? {};
  }

  /** Ends the MCP session on the server (best effort). */
  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await this.fetchImpl(this.url, { method: 'DELETE', headers: this.headers(), signal: AbortSignal.timeout(this.timeoutMs) });
    } catch {
      // ignore
    }
    this.sessionId = null;
    this.initializing = null;
  }

  private ensureInitialized(): Promise<void> {
    this.initializing ??= (async () => {
      await this.request('initialize', {
        protocolVersion: TRENDYOL_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: this.clientInfo,
      });
      const res = await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      if (res.status === 401) throw new TrendyolMcpAuthError('Trendyol MCP token expired or revoked; sign in again');
      await res.text().catch(() => '');
    })().catch((err: unknown) => {
      this.initializing = null;
      throw err;
    });
    return this.initializing;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${this.accessToken}`,
      'User-Agent': this.userAgent,
      'MCP-Protocol-Version': TRENDYOL_MCP_PROTOCOL_VERSION,
    };
    if (this.sessionId) h['Mcp-Session-Id'] = this.sessionId;
    return h;
  }

  private post(body: Record<string, unknown>): Promise<Response> {
    return this.fetchImpl(this.url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
  }

  private async request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let res: Response;
      try {
        res = await this.post({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        lastErr = err;
        if (attempt === 0) await this.sleep(1_500);
        continue;
      }
      if (res.status === 401) {
        await res.text().catch(() => '');
        throw new TrendyolMcpAuthError('Trendyol MCP token expired or revoked; sign in again');
      }
      if (res.status >= 500 || res.status === 429) {
        await res.text().catch(() => '');
        lastErr = new TrendyolMcpError(`${method}: HTTP ${res.status}`);
        if (attempt === 0) await this.sleep(res.status === 429 ? 5_000 : 1_500);
        continue;
      }
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      const body = await res.text();
      if (!res.ok) throw new TrendyolMcpError(`${method}: HTTP ${res.status} ${body.slice(0, 200)}`);
      const ct = res.headers.get('content-type') ?? '';
      let msg: JsonRpcResponse | null = null;
      if (ct.includes('text/event-stream')) msg = parseMcpSseMessage(body, id);
      else {
        try {
          msg = JSON.parse(body) as JsonRpcResponse;
        } catch {
          msg = null;
        }
      }
      if (!msg) throw new TrendyolMcpError(`${method}: unreadable answer`);
      if (msg.error) {
        if (/sign in|unauthori[sz]ed|expired/i.test(msg.error.message)) throw new TrendyolMcpAuthError(msg.error.message);
        throw new TrendyolMcpError(`${method}: ${msg.error.message}`);
      }
      return msg.result ?? null;
    }
    if (lastErr instanceof TrendyolMcpError) throw lastErr;
    throw new TrendyolMcpError(`${method}: request failed`, { cause: lastErr });
  }
}
