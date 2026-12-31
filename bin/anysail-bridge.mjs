#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const cmd = (process.argv[2] || 'serve').toLowerCase();

if (cmd === '--help' || cmd === '-h' || cmd === 'help') {
  console.log(`AnySail Bridge CLI

Usage:
  anysail-bridge [serve]      Start the local 127.0.0.1 bridge server
  anysail-bridge mcp          Start the stdio MCP server (anysail-browser-mcp)
  anysail-bridge pair-code    Print the single-line pairing code from ~/.anysail/bridge.json
`);
  process.exit(0);
}

if (cmd === 'pair-code' || cmd === 'pair') {
  const file = path.join(os.homedir(), '.anysail', 'bridge.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed.pairCode) {
      console.log(parsed.pairCode);
      process.exit(0);
    }
    if (parsed.token) {
      const baseUrl = parsed.baseUrl || 'http://127.0.0.1:4319/v1';
      const b64 = Buffer.from(JSON.stringify({ u: baseUrl, t: parsed.token })).toString(
        'base64url'
      );
      console.log(`anysail-pair://v1/${b64}`);
      process.exit(0);
    }
  } catch {
    // Fall through
  }
  console.error('No ~/.anysail/bridge.json found yet. Run `anysail-bridge serve` first.');
  process.exit(1);
}

const isMcp = cmd === 'mcp';
const builtEntry = path.join(
  repoRoot,
  '.output',
  'bridge',
  isMcp ? 'mcp-server.mjs' : 'server.mjs'
);

if (fs.existsSync(builtEntry)) {
  const child = spawn(process.execPath, [builtEntry, ...process.argv.slice(3)], {
    stdio: 'inherit',
    env: process.env,
  });
  child.on('exit', (code) => process.exit(code ?? 0));
} else {
  const tsxBin = path.join(repoRoot, 'node_modules', '.bin', 'tsx');
  const tsEntry = path.join(repoRoot, 'bridge', isMcp ? 'mcp-server.ts' : 'server.ts');
  const child = spawn(tsxBin, [tsEntry, ...process.argv.slice(3)], {
    stdio: 'inherit',
    env: process.env,
  });
  child.on('exit', (code) => process.exit(code ?? 0));
}
