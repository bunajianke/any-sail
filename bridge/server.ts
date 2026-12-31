import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  checkCliAvailable,
  listLocalCliModels,
  prewarmCodexServer,
  runLocalCli,
  shutdownBridgeDaemons,
} from './executors';
import { bridgeMcpManager } from './mcp-client';
import {
  buildOpenAICompletionResponse,
  extractImagesAndPrompt,
  parseToolTurnOutput,
  resolveBackendAndModel,
  type ChatCompletionRequest,
} from './protocol';
import { extensionRemoteHub, type RemoteCommandResult } from './remote-hub';
import { encodeBridgePairCode } from '../src/shared/pair-code';

const HOST = '127.0.0.1';
const PORT = Number(process.env.ANYSAIL_BRIDGE_PORT || 4319);
const ALLOW_NO_AUTH = process.env.ANYSAIL_BRIDGE_NO_AUTH === '1';
const BRIDGE_BASE_URL = `http://${HOST}:${PORT}/v1`;

function loadOrCreatePersistentToken(): string {
  const envToken = process.env.ANYSAIL_BRIDGE_TOKEN?.trim();
  const configDir = path.join(os.homedir(), '.anysail');
  const configFile = path.join(configDir, 'bridge.json');

  let token = envToken || '';
  let existingCreatedAt: string | undefined;
  let needsRewrite = false;

  if (!token) {
    try {
      const raw = fs.readFileSync(configFile, 'utf8');
      const parsed = JSON.parse(raw) as {
        token?: unknown;
        createdAt?: unknown;
        baseUrl?: unknown;
        pairCode?: unknown;
      };
      if (typeof parsed.token === 'string' && parsed.token.trim().length >= 16) {
        token = parsed.token.trim();
        if (typeof parsed.createdAt === 'string') existingCreatedAt = parsed.createdAt;
        const expectedPairCode = encodeBridgePairCode({
          baseUrl: BRIDGE_BASE_URL,
          token,
        });
        if (parsed.baseUrl !== BRIDGE_BASE_URL || parsed.pairCode !== expectedPairCode) {
          needsRewrite = true;
        }
      }
    } catch {
      // First run or unreadable config — generate a fresh persistent token
    }
  }

  if (!token) {
    token = `anysail-local-${crypto.randomBytes(16).toString('hex')}`;
    needsRewrite = true;
  }

  if (needsRewrite && !envToken) {
    const pairCode = encodeBridgePairCode({ baseUrl: BRIDGE_BASE_URL, token });
    try {
      fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        configFile,
        `${JSON.stringify(
          {
            token,
            baseUrl: BRIDGE_BASE_URL,
            pairCode,
            createdAt: existingCreatedAt ?? new Date().toISOString(),
          },
          null,
          2
        )}\n`,
        { encoding: 'utf8', mode: 0o600 }
      );
    } catch {
      // Non-fatal if home directory is read-only
    }
  }
  return token;
}

const BRIDGE_TOKEN = loadOrCreatePersistentToken();
const BRIDGE_PAIR_CODE = encodeBridgePairCode({
  baseUrl: BRIDGE_BASE_URL,
  token: BRIDGE_TOKEN,
});

export function isAllowedOrigin(origin: string | undefined): boolean {
  if (!origin) return true; // non-browser local tools (curl, Node)
  return (
    origin.startsWith('chrome-extension://') ||
    origin.startsWith('moz-extension://')
  );
}

export function isAuthorized(authHeader: string | undefined, token: string): boolean {
  if (ALLOW_NO_AUTH) return true;
  if (!authHeader) return false;
  const expected = `Bearer ${token}`;
  if (authHeader.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected));
}

function sendJson(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  origin?: string
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

async function readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 15 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(raw) as T;
}

async function startServer() {
  const [codexStatus, geminiStatus] = await Promise.all([
    checkCliAvailable('codex'),
    checkCliAvailable('gemini'),
  ]);

  const codexWarm = codexStatus.available ? await prewarmCodexServer() : false;
  const mcpSnapshot = await bridgeMcpManager.reload().catch(() => ({
    configPath: bridgeMcpManager.getConfigPath(),
    servers: [],
    tools: [],
  }));

  process.on('SIGINT', () => {
    extensionRemoteHub.shutdown();
    bridgeMcpManager.shutdown();
    shutdownBridgeDaemons();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    extensionRemoteHub.shutdown();
    bridgeMcpManager.shutdown();
    shutdownBridgeDaemons();
    process.exit(0);
  });

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

    if (!isAllowedOrigin(origin)) {
      sendJson(res, 403, { error: { message: 'Forbidden origin' } });
      return;
    }

    if (req.method === 'OPTIONS') {
      sendJson(res, 204, {}, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      const [codex, gemini] = await Promise.all([
        checkCliAvailable('codex'),
        checkCliAvailable('gemini'),
      ]);
      sendJson(
        res,
        200,
        { ok: true, codex, gemini, remoteExtension: extensionRemoteHub.getStatus() },
        origin
      );
      return;
    }

    if (!isAuthorized(req.headers.authorization, BRIDGE_TOKEN)) {
      sendJson(
        res,
        401,
        {
          error: {
            message:
              'Unauthorized: 请在 AnySail 设置的 API Key 字段填入启动桥接时显示的本地 Token',
          },
        },
        origin
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/models') {
      const models = await listLocalCliModels();
      sendJson(
        res,
        200,
        {
          object: 'list',
          data: models,
        },
        origin
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/mcp/tools') {
      const snap = await bridgeMcpManager.getSnapshot();
      sendJson(res, 200, { ok: true, ...snap }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/mcp/reload') {
      const snap = await bridgeMcpManager.reload();
      sendJson(res, 200, { ok: true, ...snap }, origin);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/mcp/call') {
      try {
        const body = await readJsonBody<{
          server?: string;
          tool?: string;
          arguments?: Record<string, unknown>;
        }>(req);
        if (!body.server || !body.tool) {
          sendJson(
            res,
            400,
            { error: { message: 'Missing server or tool name' } },
            origin
          );
          return;
        }
        const started = Date.now();
        const result = await bridgeMcpManager.callTool(
          body.server,
          body.tool,
          body.arguments ?? {}
        );
        console.log(
          `[AnySail MCP] ${body.server}.${body.tool} done in ${Date.now() - started}ms (isError=${result.isError})`
        );
        sendJson(res, 200, { ok: !result.isError, ...result }, origin);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { ok: false, error: { message } }, origin);
      }
      return;
    }

    // --- External AI Reverse-Control Channel (AnySail as Browser MCP Server) ---

    if (req.method === 'GET' && url.pathname === '/v1/remote/status') {
      sendJson(res, 200, { ok: true, ...extensionRemoteHub.getStatus() }, origin);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/v1/remote/events') {
      const sseHeaders: Record<string, string> = {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      };
      if (origin && isAllowedOrigin(origin)) {
        sseHeaders['Access-Control-Allow-Origin'] = origin;
      }
      res.writeHead(200, sseHeaders);
      const extId = url.searchParams.get('extensionId') ?? undefined;
      const version = url.searchParams.get('version') ?? undefined;
      const profile = url.searchParams.get('profile') ?? undefined;
      console.log(
        `[AnySail Remote] Chrome extension connected (profile=${profile ?? 'default'}, ext=${extId ?? 'unknown'})`
      );
      extensionRemoteHub.attachExtensionStream(res, {
        extensionId: extId,
        version,
        profile,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/remote/result') {
      try {
        const body = await readJsonBody<RemoteCommandResult>(req);
        const matched = extensionRemoteHub.resolveResult(body);
        sendJson(res, 200, { ok: matched }, origin);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 400, { ok: false, error: { message } }, origin);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/remote/tool') {
      const controller = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      try {
        const body = await readJsonBody<{
          toolName?: string;
          args?: Record<string, unknown>;
          source?: string;
          profile?: string;
        }>(req);
        if (!body.toolName) {
          sendJson(res, 400, { ok: false, error: { message: 'Missing toolName' } }, origin);
          return;
        }
        const started = Date.now();
        const result = await extensionRemoteHub.sendCommand(
          {
            kind: 'tool',
            toolName: body.toolName,
            args: body.args ?? {},
            source: body.source ?? 'external-api',
          },
          120_000,
          controller.signal,
          body.profile
        );
        console.log(
          `[AnySail Remote] tool ${body.toolName} done in ${Date.now() - started}ms (ok=${result.ok})`
        );
        sendJson(res, result.ok ? 200 : 400, result, origin);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 503, { ok: false, error: { message } }, origin);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/remote/run') {
      const controller = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      try {
        const body = await readJsonBody<{
          goal?: string;
          maxSteps?: number;
          source?: string;
          profile?: string;
        }>(req);
        if (!body.goal || !body.goal.trim()) {
          sendJson(res, 400, { ok: false, error: { message: 'Missing goal' } }, origin);
          return;
        }
        const started = Date.now();
        const result = await extensionRemoteHub.sendCommand(
          {
            kind: 'run_task',
            goal: body.goal.trim(),
            maxSteps: body.maxSteps,
            source: body.source ?? 'external-api',
          },
          240_000,
          controller.signal,
          body.profile
        );
        console.log(
          `[AnySail Remote] run_task done in ${Date.now() - started}ms (ok=${result.ok})`
        );
        sendJson(res, result.ok ? 200 : 400, result, origin);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 503, { ok: false, error: { message } }, origin);
      }
      return;
    }

    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      const controller = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });

      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let streamingStarted = false;

      try {
        const body = await readJsonBody<ChatCompletionRequest>(req);
        const { backend, model } = resolveBackendAndModel(body.model);
        const { prompt, images, hasTools } = extractImagesAndPrompt(body);

        const startedAt = Date.now();
        console.log(
          `[AnySail Bridge] -> ${backend}${model ? ` (${model})` : ''} | messages=${body.messages.length} | tools=${body.tools?.length ?? 0}`
        );

        // When client requests SSE streaming, emit headers immediately and send
        // keepalive comments every 5s so Chrome MV3 service workers never idle-timeout.
        if (body.stream) {
          const sseHeaders: Record<string, string> = {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          };
          if (origin && isAllowedOrigin(origin)) {
            sseHeaders['Access-Control-Allow-Origin'] = origin;
          }
          res.writeHead(200, sseHeaders);
          res.write(': connected\n\n');
          streamingStarted = true;
          heartbeat = setInterval(() => {
            if (!res.writableEnded) {
              res.write(': keepalive\n\n');
            }
          }, 5_000);
        }

        let streamedDeltaCount = 0;
        const rawOutput = await runLocalCli({
          backend,
          model,
          prompt,
          hasTools,
          images,
          signal: controller.signal,
          reasoningEffort: body.reasoning_effort,
          // Stream real-time text deltas directly when running plain chat (no JSON tool wrapper)
          onDelta:
            streamingStarted && !hasTools
              ? (delta) => {
                  if (res.writableEnded) return;
                  streamedDeltaCount += 1;
                  const chunkPayload = {
                    id: `chatcmpl_bridge_stream`,
                    object: 'chat.completion.chunk',
                    created: Math.floor(Date.now() / 1000),
                    model: body.model,
                    choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
                  };
                  res.write(`data: ${JSON.stringify(chunkPayload)}\n\n`);
                }
              : undefined,
        });

        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }

        const turn = parseToolTurnOutput(rawOutput, hasTools);
        const elapsed = Date.now() - startedAt;
        console.log(
          `[AnySail Bridge] <- ${backend} done in ${elapsed}ms | tool_calls=${turn.toolCalls.length}`
        );

        if (streamingStarted) {
          if (!hasTools && streamedDeltaCount > 0) {
            // Text deltas were already streamed live; send final stop chunk
            if (!res.writableEnded) {
              const stopPayload = {
                id: `chatcmpl_bridge_${Date.now()}`,
                object: 'chat.completion.chunk',
                created: Math.floor(Date.now() / 1000),
                model: body.model,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              };
              res.write(`data: ${JSON.stringify(stopPayload)}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            }
          } else {
            const hasCalls = turn.toolCalls.length > 0;
            const chunkId = `chatcmpl_bridge_${Date.now()}`;
            const created = Math.floor(Date.now() / 1000);
            const delta: Record<string, unknown> = { role: 'assistant' };
            if (turn.content) delta.content = turn.content;
            if (hasCalls) {
              delta.tool_calls = turn.toolCalls.map((tc, index) => ({
                index,
                id: tc.id,
                type: 'function',
                function: {
                  name: tc.name,
                  arguments: tc.argumentsJson,
                },
              }));
            }
            const payload = {
              id: chunkId,
              object: 'chat.completion.chunk',
              created,
              model: body.model,
              choices: [
                {
                  index: 0,
                  delta,
                  finish_reason: hasCalls ? 'tool_calls' : 'stop',
                },
              ],
            };
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify(payload)}\n\n`);
              res.write('data: [DONE]\n\n');
              res.end();
            }
          }
        } else {
          sendJson(res, 200, buildOpenAICompletionResponse(body.model, turn), origin);
        }
      } catch (err) {
        if (heartbeat) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[AnySail Bridge] Error: ${message}`);
        if (streamingStarted) {
          if (!res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({ error: { message } })}\n\ndata: [DONE]\n\n`
            );
            res.end();
          }
        } else {
          sendJson(res, 500, { error: { message } }, origin);
        }
      }
      return;
    }

    sendJson(res, 404, { error: { message: 'Not Found' } }, origin);
  });

  server.listen(PORT, HOST, () => {
    console.log('');
    console.log('==============================================================');
    console.log('  AnySail Local CLI Bridge 已启动（仅监听本机 127.0.0.1）');
    console.log('==============================================================');
    console.log(`  Base URL : http://${HOST}:${PORT}/v1`);
    console.log(
      `  Token    : ${ALLOW_NO_AUTH ? '(已禁用鉴权)' : BRIDGE_TOKEN}`
    );
    if (!ALLOW_NO_AUTH) {
      console.log(`  Pair Code: ${BRIDGE_PAIR_CODE}`);
    }
    console.log(
      `  Codex CLI: ${
        codexStatus.available
          ? `已就绪 (${codexStatus.version ?? codexStatus.binary}${
              codexWarm ? '，常驻热连接已启用' : '，按次执行模式'
            })`
          : `未检测到 (${codexStatus.binary})`
      }`
    );
    console.log(
      `  GeminiCLI: ${geminiStatus.available ? `已就绪 (${geminiStatus.version ?? geminiStatus.binary})` : `未检测到 (${geminiStatus.binary}，可通过 GEMINI_BIN 指定)`}`
    );
    console.log(
      `  MCP 工具 : ${mcpSnapshot.tools.length} 个（来自 ${mcpSnapshot.servers.filter((s) => s.status === 'connected').length} 个服务，配置：${mcpSnapshot.configPath}）`
    );
    console.log('--------------------------------------------------------------');
    console.log('  在 AnySail 设置页选择「Codex CLI (本地登录态)」或「Gemini CLI」');
    console.log('  将上方 Token 粘贴进 API Key 输入框即可使用！');
    console.log('==============================================================');
    console.log('');
  });
}

// Only start server when executed directly (not imported by tests)
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('server.ts') || process.argv[1].endsWith('server.mjs'));

if (isDirectRun) {
  void startServer();
}
