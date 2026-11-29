import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: { index: 'src/index.ts', 'mcp/index': 'src/mcp/index.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    sourcemap: false,
    clean: false,
    target: 'node18',
  },
  {
    entry: { 'cli/trendyol-mcp': 'src/cli/trendyol-mcp.ts' },
    format: ['esm'],
    sourcemap: false,
    clean: false,
    target: 'node18',
  },
]);
