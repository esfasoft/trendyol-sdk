#!/usr/bin/env node
/**
 * trendyol-mcp: sign in to the Trendyol Seller MCP server and call its tools from a terminal.
 *
 *   trendyol-mcp login [--port 33418] [--paste]
 *   trendyol-mcp status | logout
 *   trendyol-mcp tools
 *   trendyol-mcp call <tool> ['{"json":"args"}'] [--allow-write]
 *   trendyol-mcp claude-code [name]
 *
 * The token is kept in ~/.config/trendyol-mcp/token.json (mode 600), or read from TRENDYOL_MCP_TOKEN.
 */
import { createServer } from 'node:http';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { TRENDYOL_MCP_DEFAULT_PORT } from '../mcp/constants.js';
import { TrendyolMcpClient } from '../mcp/client.js';
import { claudeCodeTrendyolMcpCommand } from '../mcp/claude.js';
import {
  completeTrendyolMcpAuthorization,
  createTrendyolMcpAuthorization,
  trendyolMcpRedirectUri,
  trendyolMcpTokenExpiresSoon,
  type TrendyolMcpToken,
} from '../mcp/oauth.js';

const out = (s: string): void => void process.stdout.write(`${s}\n`);
const err = (s: string): void => void process.stderr.write(`${s}\n`);

function tokenPath(): string {
  const base = process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config');
  return join(base, 'trendyol-mcp', 'token.json');
}

async function loadToken(): Promise<TrendyolMcpToken | null> {
  const env = process.env['TRENDYOL_MCP_TOKEN']?.trim();
  if (env) return { accessToken: env, tokenType: 'Bearer', expiresAt: Number.MAX_SAFE_INTEGER, clientId: '' };
  try {
    return JSON.parse(await readFile(tokenPath(), 'utf8')) as TrendyolMcpToken;
  } catch {
    return null;
  }
}

async function saveToken(token: TrendyolMcpToken): Promise<void> {
  const file = tokenPath();
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(token, null, 2), { mode: 0o600 });
  await chmod(file, 0o600);
}

function flag(args: string[], name: string): string | true | undefined {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const next = args[i + 1];
  args.splice(i, next !== undefined && !next.startsWith('--') ? 2 : 1);
  return next !== undefined && !next.startsWith('--') ? next : true;
}

/** Waits for the browser on 127.0.0.1:<port>/callback and returns the full callback URL. */
function waitForCallback(port: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (url.pathname !== '/callback') {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<p>Trendyol sign-in received. You can close this tab.</p>');
      clearTimeout(timer);
      server.close();
      resolve(url.toString());
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error('Timed out waiting for the Trendyol sign-in'));
    }, timeoutMs);
    server.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    server.listen(port, '127.0.0.1');
  });
}

async function login(args: string[]): Promise<void> {
  const portFlag = flag(args, 'port');
  const port = typeof portFlag === 'string' ? Number(portFlag) : TRENDYOL_MCP_DEFAULT_PORT;
  const paste = flag(args, 'paste') === true;
  const auth = await createTrendyolMcpAuthorization({
    redirectUri: trendyolMcpRedirectUri(port),
    clientName: 'trendyol-mcp CLI',
  });
  out('Open this address in your browser and sign in with your Trendyol seller account:\n');
  out(auth.authorizationUrl);
  out('');
  let callback: string;
  if (paste) {
    out('After signing in the browser opens a 127.0.0.1 page that may not load. Copy its full address.');
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    callback = await rl.question('Paste the address here: ');
    rl.close();
  } else {
    out(`Waiting on http://127.0.0.1:${port}/callback (on a remote machine use --paste) ...`);
    callback = await waitForCallback(port, 10 * 60 * 1000);
  }
  const token = await completeTrendyolMcpAuthorization(auth, callback);
  await saveToken(token);
  out(`Signed in. Token saved to ${tokenPath()}, valid until ${new Date(token.expiresAt).toISOString()}.`);
}

async function requireClient(allowWriteTools = false): Promise<TrendyolMcpClient> {
  const token = await loadToken();
  if (!token) throw new Error('Not signed in. Run: trendyol-mcp login');
  if (token.expiresAt <= Date.now()) throw new Error('Token expired. Run: trendyol-mcp login');
  return new TrendyolMcpClient({ accessToken: token.accessToken, allowWriteTools });
}

async function main(argv: string[]): Promise<void> {
  const args = [...argv];
  const cmd = args.shift();
  switch (cmd) {
    case 'login':
      return login(args);
    case 'status': {
      const token = await loadToken();
      if (!token) return out('Not signed in.');
      if (token.expiresAt === Number.MAX_SAFE_INTEGER) return out('Using TRENDYOL_MCP_TOKEN.');
      const left = token.expiresAt - Date.now();
      if (left <= 0) return out('Token expired. Run: trendyol-mcp login');
      out(`Signed in, token valid until ${new Date(token.expiresAt).toISOString()}.`);
      if (trendyolMcpTokenExpiresSoon(token)) out('Expires within 24 hours: sign in again soon (no refresh token).');
      return;
    }
    case 'logout':
      await rm(tokenPath(), { force: true });
      return out('Token removed.');
    case 'tools': {
      const client = await requireClient();
      for (const t of await client.listTools()) {
        const ro = t.annotations?.readOnlyHint === true ? '' : '  [writes]';
        out(`${t.name}${ro}${t.description ? `  ${t.description.split('\n')[0]}` : ''}`);
      }
      return client.close();
    }
    case 'call': {
      const allowWrite = flag(args, 'allow-write') === true;
      const name = args.shift();
      if (!name) throw new Error('Usage: trendyol-mcp call <tool> [json-args] [--allow-write]');
      const raw = args.shift();
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Arguments must be a JSON object');
      const client = await requireClient(allowWrite);
      const result = await client.callTool(name, parsed as Record<string, unknown>);
      out(typeof result === 'string' ? result : JSON.stringify(result, null, 2));
      return client.close();
    }
    case 'claude-code':
      out(claudeCodeTrendyolMcpCommand(args[0]));
      out('Then open Claude Code, run /mcp, pick the server and choose Authenticate.');
      return;
    default:
      out(
        [
          'Usage:',
          '  trendyol-mcp login [--port 33418] [--paste]   sign in (browser, OAuth + PKCE)',
          '  trendyol-mcp status | logout',
          '  trendyol-mcp tools                            list tools',
          "  trendyol-mcp call <tool> ['{...}']            call a tool (write tools need --allow-write)",
          '  trendyol-mcp claude-code [name]               command that adds the server to Claude Code',
        ].join('\n'),
      );
      if (cmd && cmd !== 'help' && cmd !== '--help') process.exitCode = 1;
  }
}

main(process.argv.slice(2)).catch((e: unknown) => {
  err(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
});
