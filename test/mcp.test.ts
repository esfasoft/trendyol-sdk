import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CLAUDE_MCP_CLIENT_BETA,
  TRENDYOL_MCP_READ_TOOLS,
  TRENDYOL_MCP_URL,
  TrendyolMcpAuthError,
  TrendyolMcpClient,
  TrendyolMcpError,
  TrendyolMcpOAuthError,
  claudeCodeTrendyolMcpCommand,
  completeTrendyolMcpAuthorization,
  createTrendyolMcpAuthorization,
  parseMcpSseMessage,
  parseTrendyolMcpCallback,
  trendyolMcpForClaude,
  trendyolMcpRedirectUri,
  trendyolMcpTokenExpiresSoon,
  trendyolMcpToolPayload,
} from '../src/mcp/index.js';

type Call = { url: string; method: string; headers: Record<string, string>; body: string };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> } | Error;

function mockFetch(replies: Reply[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: { ...(init?.headers as Record<string, string>) },
      body: String(init?.body ?? ''),
    });
    const r = replies.shift() ?? { status: 202, body: '' };
    if (r instanceof Error) throw r;
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
    return new Response(text, {
      status: r.status ?? 200,
      headers: { 'content-type': 'application/json', ...r.headers },
    });
  }) as typeof fetch;
  return { fetch: fn, calls };
}

const rpc = (id: number, result: unknown) => ({ body: { jsonrpc: '2.0', id, result } });
const init = { ...rpc(1, { protocolVersion: '2025-06-18' }), headers: { 'mcp-session-id': 'sess-1' } };
const noSleep = async () => undefined;

describe('Trendyol MCP OAuth', () => {
  it('builds the 127.0.0.1 callback redirect URI', () => {
    expect(trendyolMcpRedirectUri()).toBe('http://127.0.0.1:33418/callback');
    expect(trendyolMcpRedirectUri(5000, 'localhost')).toBe('http://localhost:5000/callback');
    expect(() => trendyolMcpRedirectUri(0)).toThrow(RangeError);
  });

  it('registers a public client and builds a PKCE S256 authorize URL', async () => {
    const { fetch, calls } = mockFetch([{ status: 201, body: { client_id: 'cid-1' } }]);
    const a = await createTrendyolMcpAuthorization({ clientName: 'test' }, { fetch });
    expect(calls[0]!.url).toBe('https://seller-mcp-auth.trendyol.com/register');
    expect(JSON.parse(calls[0]!.body)).toMatchObject({
      redirect_uris: ['http://127.0.0.1:33418/callback'],
      grant_types: ['authorization_code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp',
    });
    const u = new URL(a.authorizationUrl);
    expect(u.origin + u.pathname).toBe('https://seller-mcp-auth.trendyol.com/authorize');
    expect(u.searchParams.get('client_id')).toBe('cid-1');
    expect(u.searchParams.get('state')).toBe(a.state);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toBe(createHash('sha256').update(a.codeVerifier).digest('base64url'));
    expect(u.searchParams.get('resource')).toBe(TRENDYOL_MCP_URL);
  });

  it('skips registration when a client id is given', async () => {
    const { fetch, calls } = mockFetch([]);
    const a = await createTrendyolMcpAuthorization({ clientId: 'known' }, { fetch });
    expect(a.clientId).toBe('known');
    expect(calls).toHaveLength(0);
  });

  it('reports a failed registration', async () => {
    const { fetch } = mockFetch([{ status: 400, body: { error: 'invalid_redirect_uri' } }]);
    await expect(createTrendyolMcpAuthorization({}, { fetch })).rejects.toMatchObject({
      name: 'TrendyolMcpOAuthError',
      status: 400,
      error: 'invalid_redirect_uri',
    });
  });

  it('parses full URLs, queries and errors from the callback', () => {
    expect(parseTrendyolMcpCallback('http://127.0.0.1:33418/callback?code=c1&state=s1')).toEqual({
      code: 'c1',
      state: 's1',
      error: null,
    });
    expect(parseTrendyolMcpCallback('code=c2&state=s2#x').code).toBe('c2');
    expect(parseTrendyolMcpCallback('?error=access_denied').error).toBe('access_denied');
    expect(parseTrendyolMcpCallback('  ')).toEqual({ code: null, state: null, error: null });
  });

  const pending = { clientId: 'cid', redirectUri: 'http://127.0.0.1:1/callback', state: 'st', codeVerifier: 'ver' };

  it('exchanges the code with the verifier and computes expiry', async () => {
    const { fetch, calls } = mockFetch([{ body: { access_token: 'tok', token_type: 'Bearer', expires_in: 3600 } }]);
    const before = Date.now();
    const t = await completeTrendyolMcpAuthorization(pending, '?code=abc&state=st', { fetch });
    expect(t.accessToken).toBe('tok');
    expect(t.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000);
    const form = new URLSearchParams(calls[0]!.body);
    expect(calls[0]!.url).toBe('https://seller-mcp-auth.trendyol.com/token');
    expect(Object.fromEntries(form)).toEqual({
      grant_type: 'authorization_code',
      code: 'abc',
      redirect_uri: pending.redirectUri,
      client_id: 'cid',
      code_verifier: 'ver',
      resource: TRENDYOL_MCP_URL,
    });
  });

  it('defaults to about 7 days without expires_in', async () => {
    const { fetch } = mockFetch([{ body: { access_token: 'tok' } }]);
    const t = await completeTrendyolMcpAuthorization(pending, '?code=abc&state=st', { fetch });
    expect(t.expiresAt - Date.now()).toBeGreaterThan(6.9 * 24 * 3_600_000);
    expect(trendyolMcpTokenExpiresSoon(t)).toBe(false);
    expect(trendyolMcpTokenExpiresSoon({ expiresAt: Date.now() + 1000 })).toBe(true);
  });

  it('rejects a state mismatch, a denied sign-in and a used code', async () => {
    const { fetch, calls } = mockFetch([{ status: 400, body: { error: 'invalid_grant' } }]);
    await expect(completeTrendyolMcpAuthorization(pending, '?code=a&state=other', { fetch })).rejects.toThrow(
      /does not match/,
    );
    await expect(completeTrendyolMcpAuthorization(pending, '?error=access_denied', { fetch })).rejects.toThrow(
      /access_denied/,
    );
    expect(calls).toHaveLength(0);
    await expect(completeTrendyolMcpAuthorization(pending, '?code=a&state=st', { fetch })).rejects.toThrow(
      /already used/,
    );
    await expect(completeTrendyolMcpAuthorization(pending, '?state=st', { fetch })).rejects.toBeInstanceOf(
      TrendyolMcpOAuthError,
    );
  });
});

describe('TrendyolMcpClient', () => {
  it('initializes once, keeps the session id and lists tools across pages', async () => {
    const { fetch, calls } = mockFetch([
      init,
      { status: 202, body: '' },
      rpc(2, { tools: [{ name: 'getProducts' }], nextCursor: 'p2' }),
      rpc(3, { tools: [{ name: 'getZones' }] }),
    ]);
    const c = new TrendyolMcpClient({ accessToken: ' tok ', fetch, sleep: noSleep });
    const tools = await c.listTools();
    expect(tools.map((t) => t.name)).toEqual(['getProducts', 'getZones']);
    expect(JSON.parse(calls[0]!.body).method).toBe('initialize');
    expect(JSON.parse(calls[1]!.body)).toEqual({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(JSON.parse(calls[3]!.body).params).toEqual({ cursor: 'p2' });
    expect(calls[0]!.headers['Authorization']).toBe('Bearer tok');
    expect(calls[0]!.headers['Mcp-Session-Id']).toBeUndefined();
    expect(calls[2]!.headers['Mcp-Session-Id']).toBe('sess-1');
    expect(calls[2]!.headers['MCP-Protocol-Version']).toBe('2025-06-18');
  });

  it('reads SSE answers and returns structuredContent or parsed text', async () => {
    const sse = `event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"{\\"total\\":5}"}]}}\n\n`;
    const { fetch } = mockFetch([
      init,
      { status: 202, body: '' },
      rpc(2, { structuredContent: { ok: true }, content: [] }),
      { body: sse, headers: { 'content-type': 'text/event-stream' } },
    ]);
    const c = new TrendyolMcpClient({ accessToken: 'tok', fetch, sleep: noSleep });
    await expect(c.callTool('getSessionInfo')).resolves.toEqual({ ok: true });
    await expect(c.callTool('getProducts', { page: 0 })).resolves.toEqual({ total: 5 });
  });

  it('refuses write tools unless allowed', async () => {
    const { fetch, calls } = mockFetch([]);
    const c = new TrendyolMcpClient({ accessToken: 'tok', fetch, sleep: noSleep });
    await expect(c.callTool('updateSellerProductPrice', {})).rejects.toThrow(/allowWriteTools/);
    expect(calls).toHaveLength(0);
  });

  it('allows write tools with allowWriteTools', async () => {
    const { fetch, calls } = mockFetch([init, { status: 202, body: '' }, rpc(2, { content: [{ type: 'text', text: 'ok' }] })]);
    const c = new TrendyolMcpClient({ accessToken: 'tok', fetch, sleep: noSleep, allowWriteTools: true });
    await expect(c.callTool('updateSellerProductStock', { items: [] })).resolves.toBe('ok');
    expect(JSON.parse(calls[2]!.body).params.name).toBe('updateSellerProductStock');
  });

  it('throws tool errors and auth errors', async () => {
    const { fetch } = mockFetch([
      init,
      { status: 202, body: '' },
      rpc(2, { isError: true, content: [{ type: 'text', text: 'bad page' }] }),
      { body: { jsonrpc: '2.0', id: 3, error: { code: -32001, message: 'Please sign in again' } } },
    ]);
    const c = new TrendyolMcpClient({ accessToken: 'tok', fetch, sleep: noSleep });
    await expect(c.callTool('getProducts')).rejects.toThrow(/bad page/);
    await expect(c.callTool('getProducts')).rejects.toBeInstanceOf(TrendyolMcpAuthError);
  });

  it('maps HTTP 401 to TrendyolMcpAuthError and retries initialize next time', async () => {
    const { fetch, calls } = mockFetch([{ status: 401, body: '' }, init, { status: 202, body: '' }, rpc(2, { tools: [] })]);
    const c = new TrendyolMcpClient({ accessToken: 'tok', fetch, sleep: noSleep });
    await expect(c.listTools()).rejects.toBeInstanceOf(TrendyolMcpAuthError);
    await expect(c.listTools()).resolves.toEqual([]);
    expect(calls).toHaveLength(4);
  });

  it('retries once on 5xx, 429 and network errors', async () => {
    const { fetch, calls } = mockFetch([
      new Error('ECONNRESET'),
      init,
      { status: 202, body: '' },
      { status: 503 },
      rpc(2, { tools: [] }),
      { status: 429 },
      { status: 500 },
    ]);
    const c = new TrendyolMcpClient({ accessToken: 'tok', fetch, sleep: noSleep });
    await expect(c.listTools()).resolves.toEqual([]);
    await expect(c.listTools()).rejects.toThrow(/HTTP 500/);
    expect(calls).toHaveLength(7);
  });

  it('rejects unreadable answers and requires a token', async () => {
    const { fetch } = mockFetch([{ body: 'not json' }]);
    const c = new TrendyolMcpClient({ accessToken: 'tok', fetch, sleep: noSleep });
    await expect(c.listTools()).rejects.toBeInstanceOf(TrendyolMcpError);
    expect(() => new TrendyolMcpClient({ accessToken: '  ' })).toThrow(/accessToken/);
  });

  it('helpers: SSE parsing and payload extraction', () => {
    expect(parseMcpSseMessage('data: {"jsonrpc":"2.0","id":9,"result":1}\n\n', 9)?.result).toBe(1);
    expect(parseMcpSseMessage('data: {broken\n\n', 9)).toBeNull();
    expect(trendyolMcpToolPayload({ content: [{ type: 'text', text: 'plain' }] })).toBe('plain');
    expect(trendyolMcpToolPayload({ content: [{ type: 'image' }] })).toBeNull();
    expect(trendyolMcpToolPayload(null)).toBeNull();
  });
});

describe('Claude helpers', () => {
  it('builds mcp_servers + an allowlist toolset with write tools off', () => {
    const r = trendyolMcpForClaude({ accessToken: 'tok' });
    expect(CLAUDE_MCP_CLIENT_BETA).toBe('mcp-client-2025-11-20');
    expect(r.mcp_servers).toEqual([{ type: 'url', url: TRENDYOL_MCP_URL, name: 'trendyol', authorization_token: 'tok' }]);
    expect(r.tools[0]!.default_config).toEqual({ enabled: false });
    expect(Object.keys(r.tools[0]!.configs)).toEqual([...TRENDYOL_MCP_READ_TOOLS]);
    expect(r.tools[0]!.configs['updateSellerProductPrice']).toBeUndefined();
  });

  it('drops write tools from a custom list unless allowed', () => {
    const tools = ['getProducts', 'updateSellerProductStock'];
    expect(Object.keys(trendyolMcpForClaude({ accessToken: 't', tools }).tools[0]!.configs)).toEqual(['getProducts']);
    expect(
      Object.keys(trendyolMcpForClaude({ accessToken: 't', tools, allowWriteTools: true, name: 'ty' }).tools[0]!.configs),
    ).toEqual(tools);
    expect(() => trendyolMcpForClaude({ accessToken: 't', tools: ['createBrand'] })).toThrow(/no tools/);
    expect(() => trendyolMcpForClaude({ accessToken: '' })).toThrow(/accessToken/);
  });

  it('prints the Claude Code command', () => {
    expect(claudeCodeTrendyolMcpCommand()).toBe(`claude mcp add --transport http trendyol ${TRENDYOL_MCP_URL}`);
    expect(() => claudeCodeTrendyolMcpCommand('bad name')).toThrow();
  });
});
