import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { CODEX_TOOL_OUTPUT_SCHEMA } from './protocol';

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveTurnListener {
  threadId: string;
  turnId?: string;
  deltaText: string;
  completedMessageText: string;
  onDelta?: (delta: string) => void;
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface CodexAppServerTurnOptions {
  model?: string;
  prompt: string;
  hasTools: boolean;
  images: Array<{ mimeType: string; base64: string }>;
  timeoutMs: number;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  reasoningEffort?: 'low' | 'medium' | 'high';
}

class CodexAppServerClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private initPromise: Promise<void> | null = null;
  private sandboxCwd: string | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private activeTurns = new Map<string, ActiveTurnListener>();
  private binary = 'codex';
  private unsupported = false;

  isUnsupported(): boolean {
    return this.unsupported;
  }

  isWarm(): boolean {
    return Boolean(this.child && !this.child.killed && this.child.exitCode === null);
  }

  async ensureReady(binary: string): Promise<void> {
    if (this.unsupported) {
      throw new Error('codex app-server is not supported in this environment');
    }
    this.binary = binary;
    if (this.isWarm() && this.initPromise) {
      return this.initPromise;
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = this.startProcess(binary).catch((err) => {
      this.cleanupProcess(err instanceof Error ? err : new Error(String(err)));
      throw err;
    });
    return this.initPromise;
  }

  private async startProcess(binary: string): Promise<void> {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'anysail-codex-daemon-'));
    const cwd = path.join(tmpBase, 'workspace');
    await fs.mkdir(cwd, { recursive: true });
    this.sandboxCwd = cwd;

    // Disable local MCP servers / hooks so the warm daemon stays lean & read-only
    const args = [
      'app-server',
      '--listen',
      'stdio://',
      '-c',
      'approval_policy="never"',
      '-c',
      'mcp_servers={}',
    ];

    const child = spawn(binary, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
    });
    this.child = child;

    let stderrTail = '';
    child.stderr.on('data', (chunk) => {
      stderrTail = `${stderrTail}${String(chunk)}`.slice(-1200);
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as Record<string, unknown>;
        this.handleMessage(msg);
      } catch {
        // Ignore non-JSON diagnostic lines
      }
    });

    child.on('error', (err) => {
      this.cleanupProcess(err);
    });

    child.on('close', (code) => {
      const reason = new Error(
        `codex app-server exited (code ${code ?? 'null'})${stderrTail ? `: ${stderrTail.trim().slice(-240)}` : ''}`
      );
      this.cleanupProcess(reason);
    });

    try {
      await this.sendRequest(
        'initialize',
        {
          clientInfo: {
            name: 'anysail-bridge',
            title: 'AnySail Local Bridge',
            version: '0.1.0',
          },
          capabilities: null,
        },
        15_000
      );
      this.sendNotification('initialized');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/unknown|unrecognized|not found/i.test(msg)) {
        this.unsupported = true;
      }
      throw err;
    }
  }

  private cleanupProcess(err: Error) {
    const oldChild = this.child;
    this.child = null;
    this.initPromise = null;
    if (oldChild && oldChild.exitCode === null && !oldChild.killed) {
      try {
        oldChild.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }

    for (const [id, rpc] of this.pending.entries()) {
      clearTimeout(rpc.timer);
      rpc.reject(err);
      this.pending.delete(id);
    }

    for (const [threadId, turn] of this.activeTurns.entries()) {
      clearTimeout(turn.timer);
      turn.reject(err);
      this.activeTurns.delete(threadId);
    }

    const cwd = this.sandboxCwd;
    this.sandboxCwd = null;
    if (cwd) {
      void fs.rm(path.dirname(cwd), { recursive: true, force: true }).catch(() => {});
    }
  }

  private writeJson(payload: Record<string, unknown>) {
    if (!this.child || this.child.exitCode !== null || this.child.killed) {
      throw new Error('codex app-server process is not running');
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private sendNotification(method: string, params?: Record<string, unknown>) {
    const msg: Record<string, unknown> = { jsonrpc: '2.0', method };
    if (params !== undefined) msg.params = params;
    this.writeJson(msg);
  }

  private sendRequest<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 20_000
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`codex app-server RPC "${method}" timed out`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      try {
        this.writeJson({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private handleMessage(msg: Record<string, unknown>) {
    // 1. JSON-RPC response to our request
    if (typeof msg.id === 'number' && !('method' in msg)) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string };
        pending.reject(new Error(errObj.message || JSON.stringify(msg.error)));
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    // 2. Server-initiated request (e.g. approval prompt) — decline safely in read-only mode
    if (typeof msg.id !== 'undefined' && typeof msg.method === 'string') {
      try {
        this.writeJson({
          jsonrpc: '2.0',
          id: msg.id,
          result: { decision: 'decline' },
        });
      } catch {
        // Ignore
      }
      return;
    }

    // 3. Server notification
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = (msg.params ?? {}) as Record<string, unknown>;
    const threadId = typeof params.threadId === 'string' ? params.threadId : '';
    if (!threadId) return;

    const listener = this.activeTurns.get(threadId);
    if (!listener) return;

    if (method === 'item/agentMessage/delta') {
      const delta = typeof params.delta === 'string' ? params.delta : '';
      if (delta) {
        listener.deltaText += delta;
        listener.onDelta?.(delta);
      }
      return;
    }

    if (method === 'item/completed') {
      const item = params.item as { type?: string; text?: string } | undefined;
      if (item?.type === 'agentMessage' && typeof item.text === 'string' && item.text) {
        listener.completedMessageText = item.text;
      }
      return;
    }

    if (method === 'turn/completed') {
      const turn = params.turn as
        | {
            status?: string;
            error?: { message?: string } | null;
            items?: Array<{ type?: string; text?: string }>;
          }
        | undefined;

      this.activeTurns.delete(threadId);
      clearTimeout(listener.timer);

      if (turn?.status === 'failed') {
        listener.reject(
          new Error(turn.error?.message || 'Codex app-server turn failed')
        );
        return;
      }
      if (turn?.status === 'interrupted') {
        listener.reject(new Error('请求已中止'));
        return;
      }

      let finalText = listener.completedMessageText || listener.deltaText;
      if (!finalText && Array.isArray(turn?.items)) {
        for (let i = turn.items.length - 1; i >= 0; i--) {
          const item = turn.items[i];
          if (item?.type === 'agentMessage' && typeof item.text === 'string') {
            finalText = item.text;
            break;
          }
        }
      }
      listener.resolve(finalText.trim());
    }
  }

  async runTurn(binary: string, options: CodexAppServerTurnOptions): Promise<string> {
    await this.ensureReady(binary);

    const reasoningEffort =
      options.reasoningEffort ||
      process.env.ANYSAIL_CODEX_REASONING_EFFORT?.trim() ||
      'low';

    const imagePaths: string[] = [];
    let imageTempDir: string | null = null;

    try {
      const input: Array<Record<string, unknown>> = [
        {
          type: 'text',
          text: options.prompt,
          text_elements: [],
        },
      ];

      if (options.images.length > 0) {
        imageTempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anysail-img-'));
        for (let i = 0; i < options.images.length; i++) {
          const img = options.images[i];
          const ext = img.mimeType.includes('png') ? 'png' : 'jpg';
          const imgPath = path.join(imageTempDir, `screenshot-${i}.${ext}`);
          await fs.writeFile(imgPath, Buffer.from(img.base64, 'base64'));
          imagePaths.push(imgPath);
          input.push({ type: 'localImage', path: imgPath });
        }
      }

      const started = await this.sendRequest<{ thread?: { id?: string } }>(
        'thread/start',
        {
          model: options.model ?? null,
          cwd: this.sandboxCwd,
          approvalPolicy: 'never',
          sandbox: 'read-only',
          ephemeral: true,
        },
        15_000
      );

      const threadId = started?.thread?.id;
      if (!threadId) {
        throw new Error('codex app-server did not return a threadId');
      }

      return await new Promise<string>((resolve, reject) => {
        let settled = false;
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          options.signal?.removeEventListener('abort', onAbort);
          this.activeTurns.delete(threadId);
          void this.sendRequest('thread/unsubscribe', { threadId }, 5_000).catch(
            () => {}
          );
          fn();
        };

        const timer = setTimeout(() => {
          finish(() => {
            reject(
              new Error(
                `本地 CLI 执行超时（>${Math.round(options.timeoutMs / 1000)}s）`
              )
            );
          });
        }, options.timeoutMs);

        const listener: ActiveTurnListener = {
          threadId,
          deltaText: '',
          completedMessageText: '',
          onDelta: options.onDelta,
          resolve: (text) => finish(() => resolve(text)),
          reject: (err) => finish(() => reject(err)),
          timer,
        };
        this.activeTurns.set(threadId, listener);

        const onAbort = () => {
          if (listener.turnId) {
            void this.sendRequest(
              'turn/interrupt',
              { threadId, turnId: listener.turnId },
              3_000
            ).catch(() => {});
          }
          clearTimeout(timer);
          finish(() => reject(new Error('请求已中止')));
        };
        options.signal?.addEventListener('abort', onAbort, { once: true });

        void this.sendRequest<{ turn?: { id?: string } }>(
          'turn/start',
          {
            threadId,
            input,
            model: options.model ?? null,
            effort: reasoningEffort,
            approvalPolicy: 'never',
            outputSchema: options.hasTools ? CODEX_TOOL_OUTPUT_SCHEMA : null,
          },
          20_000
        )
          .then((turnRes) => {
            if (turnRes?.turn?.id) {
              listener.turnId = turnRes.turn.id;
            }
          })
          .catch((err) => {
            clearTimeout(timer);
            finish(() => reject(err instanceof Error ? err : new Error(String(err))));
          });
      });
    } finally {
      if (imageTempDir) {
        void fs.rm(imageTempDir, { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  shutdown() {
    this.cleanupProcess(new Error('Bridge shutting down'));
  }
}

export const codexAppServer = new CodexAppServerClient();
