import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { codexAppServer } from './codex-app-server';
import { CODEX_TOOL_OUTPUT_SCHEMA, type CliBackend } from './protocol';

export interface RunCliOptions {
  backend: CliBackend;
  model?: string;
  prompt: string;
  hasTools: boolean;
  images: Array<{ mimeType: string; base64: string }>;
  timeoutMs?: number;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  reasoningEffort?: 'low' | 'medium' | 'high';
}

const DEFAULT_TIMEOUT_MS = 120_000;

function getBinary(backend: CliBackend): string {
  if (backend === 'codex') {
    return process.env.CODEX_BIN?.trim() || 'codex';
  }
  return process.env.GEMINI_BIN?.trim() || 'gemini';
}

export interface BridgeModelEntry {
  id: string;
  object: 'model';
  owned_by: string;
  display_name?: string;
}

export async function listLocalCliModels(): Promise<BridgeModelEntry[]> {
  const entries: BridgeModelEntry[] = [
    {
      id: 'codex/default',
      object: 'model',
      owned_by: 'local-codex-cli',
      display_name: 'Codex Default',
    },
  ];
  const seen = new Set<string>(['codex/default']);

  // Read locally cached Codex model slugs from $CODEX_HOME/models_cache.json
  try {
    const codexHome =
      process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex');
    const cachePath = path.join(codexHome, 'models_cache.json');
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw) as {
      models?: Array<{
        slug?: string;
        display_name?: string;
        visibility?: string;
      }>;
    };
    if (Array.isArray(parsed.models)) {
      for (const m of parsed.models) {
        if (!m?.slug || typeof m.slug !== 'string') continue;
        if (m.visibility && m.visibility !== 'list') continue;
        const id = `codex/${m.slug}`;
        if (seen.has(id)) continue;
        seen.add(id);
        entries.push({
          id,
          object: 'model',
          owned_by: 'local-codex-cli',
          display_name: typeof m.display_name === 'string' ? m.display_name : m.slug,
        });
      }
    }
  } catch {
    // Fallback to common Codex model presets if cache file is absent
    for (const slug of ['gpt-5.4', 'gpt-5-codex', 'o4-mini']) {
      const id = `codex/${slug}`;
      if (!seen.has(id)) {
        seen.add(id);
        entries.push({ id, object: 'model', owned_by: 'local-codex-cli' });
      }
    }
  }

  for (const id of [
    'gemini/default',
    'gemini/gemini-2.5-pro',
    'gemini/gemini-2.5-flash',
  ]) {
    if (!seen.has(id)) {
      seen.add(id);
      entries.push({ id, object: 'model', owned_by: 'local-gemini-cli' });
    }
  }

  return entries;
}

export async function checkCliAvailable(backend: CliBackend): Promise<{
  available: boolean;
  binary: string;
  version?: string;
}> {
  const binary = getBinary(backend);
  return new Promise((resolve) => {
    const child = spawn(binary, ['--version'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.on('error', () => resolve({ available: false, binary }));
    child.on('close', (code) => {
      resolve({
        available: code === 0,
        binary,
        version: out.trim() || undefined,
      });
    });
  });
}

function runProcess(
  binary: string,
  args: string[],
  options: {
    cwd: string;
    stdinText?: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }
): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      cleanup();
      reject(new Error('请求已中止'));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      cleanup();
      reject(new Error(`本地 CLI 执行超时（>${Math.round(options.timeoutMs / 1000)}s）`));
    }, options.timeoutMs);

    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(
          new Error(
            `未找到本地命令 "${binary}"，请确认已安装并登录对应 CLI，或通过环境变量指定路径`
          )
        );
      } else {
        reject(err);
      }
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({ stdout, stderr, code });
    });

    if (options.stdinText !== undefined) {
      child.stdin.write(options.stdinText);
    }
    child.stdin.end();
  });
}

export async function prewarmCodexServer(): Promise<boolean> {
  if (process.env.ANYSAIL_CODEX_DISABLE_DAEMON === '1') return false;
  try {
    await codexAppServer.ensureReady(getBinary('codex'));
    return true;
  } catch {
    return false;
  }
}

export function shutdownBridgeDaemons(): void {
  codexAppServer.shutdown();
}

export async function runLocalCli(options: RunCliOptions): Promise<string> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  if (
    options.backend === 'codex' &&
    process.env.ANYSAIL_CODEX_DISABLE_DAEMON !== '1' &&
    !codexAppServer.isUnsupported()
  ) {
    try {
      return await codexAppServer.runTurn(getBinary('codex'), {
        model: options.model,
        prompt: options.prompt,
        hasTools: options.hasTools,
        images: options.images,
        timeoutMs,
        signal: options.signal,
        onDelta: options.onDelta,
        reasoningEffort: options.reasoningEffort,
      });
    } catch (err) {
      if (options.signal?.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[AnySail Bridge] Warm codex app-server failed (${msg}), falling back to codex exec`
      );
    }
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anysail-bridge-'));
  const sandboxCwd = path.join(tmpDir, 'workspace');
  await fs.mkdir(sandboxCwd, { recursive: true });

  try {
    if (options.backend === 'codex') {
      return await runCodexCli(options, tmpDir, sandboxCwd, timeoutMs);
    }
    return await runGeminiCli(options, sandboxCwd, timeoutMs);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runCodexCli(
  options: RunCliOptions,
  tmpDir: string,
  sandboxCwd: string,
  timeoutMs: number
): Promise<string> {
  const binary = getBinary('codex');
  const outputPath = path.join(tmpDir, 'last-message.txt');
  const reasoningEffort =
    options.reasoningEffort ||
    process.env.ANYSAIL_CODEX_REASONING_EFFORT?.trim() ||
    'low';
  const args: string[] = [
    'exec',
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '-s',
    'read-only',
    '-c',
    'approval_policy="never"',
    '-c',
    `model_reasoning_effort="${reasoningEffort}"`,
    '-C',
    sandboxCwd,
    '--color',
    'never',
    '-o',
    outputPath,
  ];

  if (options.model) {
    args.push('-m', options.model);
  }

  if (options.hasTools) {
    const schemaPath = path.join(tmpDir, 'output-schema.json');
    await fs.writeFile(schemaPath, JSON.stringify(CODEX_TOOL_OUTPUT_SCHEMA, null, 2), 'utf8');
    args.push('--output-schema', schemaPath);
  }

  for (let i = 0; i < options.images.length; i++) {
    const img = options.images[i];
    const ext = img.mimeType.includes('png') ? 'png' : 'jpg';
    const imgPath = path.join(tmpDir, `screenshot-${i}.${ext}`);
    await fs.writeFile(imgPath, Buffer.from(img.base64, 'base64'));
    args.push('-i', imgPath);
  }

  // Read prompt cleanly from stdin
  args.push('-');

  const { stdout, stderr, code } = await runProcess(binary, args, {
    cwd: sandboxCwd,
    stdinText: options.prompt,
    timeoutMs,
    signal: options.signal,
  });

  if (code !== 0) {
    const detail = (stderr || stdout).trim().slice(0, 500);
    throw new Error(`Codex CLI 执行失败 (exit ${code}): ${detail || '请检查本地 codex 登录状态'}`);
  }

  const lastMessage = await fs.readFile(outputPath, 'utf8').catch(() => '');
  return (lastMessage || stdout).trim();
}

async function runGeminiCli(
  options: RunCliOptions,
  sandboxCwd: string,
  timeoutMs: number
): Promise<string> {
  const binary = getBinary('gemini');
  const args: string[] = ['-o', 'json'];
  if (options.model) {
    args.push('-m', options.model);
  }

  const { stdout, stderr, code } = await runProcess(binary, args, {
    cwd: sandboxCwd,
    stdinText: options.prompt,
    timeoutMs,
    signal: options.signal,
  });

  if (code !== 0) {
    const detail = (stderr || stdout).trim().slice(0, 500);
    throw new Error(`Gemini CLI 执行失败 (exit ${code}): ${detail || '请检查本地 gemini 登录状态'}`);
  }

  const trimmed = stdout.trim();
  try {
    const parsed = JSON.parse(trimmed) as { response?: string; text?: string };
    if (typeof parsed.response === 'string') return parsed.response.trim();
    if (typeof parsed.text === 'string') return parsed.text.trim();
  } catch {
    // Fallback to raw stdout if CLI emitted plain text
  }
  return trimmed;
}
