import { TRENDYOL_MCP_READ_TOOLS, TRENDYOL_MCP_URL, isTrendyolMcpWriteTool } from './constants.js';

/** Beta flag the Claude API needs for `mcp_servers` + `mcp_toolset`. */
export const CLAUDE_MCP_CLIENT_BETA = 'mcp-client-2025-11-20';

export interface TrendyolMcpForClaudeOptions {
  /** OAuth access token from the Trendyol sign-in. */
  accessToken: string;
  /** Server name inside the request. Default `trendyol`. */
  name?: string;
  /** Default {@link TRENDYOL_MCP_URL}. */
  url?: string;
  /**
   * Tools Claude may call. Default: every read-only tool in {@link TRENDYOL_MCP_READ_TOOLS}.
   * Write tools in this list are dropped unless `allowWriteTools` is `true`.
   */
  tools?: readonly string[];
  /** Let Claude change prices, stock, archive state or brands. Default `false`. */
  allowWriteTools?: boolean;
}

/** `mcp_servers` entry of a Claude API request. */
export interface ClaudeMcpServerDefinition {
  type: 'url';
  url: string;
  name: string;
  authorization_token: string;
}

/** `mcp_toolset` entry of the `tools` array of a Claude API request. */
export interface ClaudeMcpToolset {
  type: 'mcp_toolset';
  mcp_server_name: string;
  default_config: { enabled: boolean };
  configs: Record<string, { enabled: boolean }>;
}

/**
 * Builds the two parts of a Claude API (Messages) request that connect Claude to the
 * Trendyol Seller MCP server. Spread them into `client.beta.messages.create` together with
 * `betas: [CLAUDE_MCP_CLIENT_BETA]`. Claude then calls Trendyol tools itself, server side.
 *
 * Tools run in allowlist mode: only the listed tools are enabled, so a tool Trendyol adds
 * later stays off until you list it. Write tools stay off unless `allowWriteTools: true`.
 */
export function trendyolMcpForClaude(options: TrendyolMcpForClaudeOptions): {
  mcp_servers: ClaudeMcpServerDefinition[];
  tools: ClaudeMcpToolset[];
} {
  const token = options.accessToken?.trim();
  if (!token) throw new TypeError('trendyolMcpForClaude: "accessToken" is required');
  const name = options.name ?? 'trendyol';
  const wanted = options.tools ?? TRENDYOL_MCP_READ_TOOLS;
  const configs: Record<string, { enabled: boolean }> = {};
  for (const tool of wanted) {
    if (isTrendyolMcpWriteTool(tool) && options.allowWriteTools !== true) continue;
    configs[tool] = { enabled: true };
  }
  if (Object.keys(configs).length === 0) throw new TypeError('trendyolMcpForClaude: no tools left to enable');
  return {
    mcp_servers: [{ type: 'url', url: options.url ?? TRENDYOL_MCP_URL, name, authorization_token: token }],
    tools: [{ type: 'mcp_toolset', mcp_server_name: name, default_config: { enabled: false }, configs }],
  };
}

/** Shell command that adds the Trendyol MCP server to Claude Code. Run `/mcp` in Claude Code afterwards to sign in. */
export function claudeCodeTrendyolMcpCommand(name = 'trendyol', url: string = TRENDYOL_MCP_URL): string {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new TypeError(`Invalid server name ${JSON.stringify(name)}`);
  return `claude mcp add --transport http ${name} ${url}`;
}
