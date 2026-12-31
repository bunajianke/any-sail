#!/usr/bin/env node
/**
 * Bundles bridge/server.ts and bridge/mcp-server.ts into standalone Node 18+ ESM
 * files in `.output/bridge/` so `anysail-bridge` / `npx` runs with zero TS runtime.
 */
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, '.output', 'bridge');

function loadEsbuild() {
  const rootReq = createRequire(import.meta.url);
  for (const hostPkg of ['tsx/package.json', 'wxt/package.json']) {
    try {
      const hostPath = rootReq.resolve(hostPkg);
      const hostReq = createRequire(hostPath);
      return hostReq('esbuild');
    } catch {
      // Try next host package
    }
  }
  return rootReq('esbuild');
}

const { build } = loadEsbuild();
await fs.mkdir(outDir, { recursive: true });

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  sourcemap: false,
  logLevel: 'info',
};

await Promise.all([
  build({
    ...shared,
    entryPoints: [path.join(root, 'bridge', 'server.ts')],
    outfile: path.join(outDir, 'server.mjs'),
  }),
  build({
    ...shared,
    entryPoints: [path.join(root, 'bridge', 'mcp-server.ts')],
    outfile: path.join(outDir, 'mcp-server.mjs'),
  }),
]);

console.log('[AnySail] Standalone bridge CLI bundles built in .output/bridge/');
