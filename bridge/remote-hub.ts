import crypto from 'node:crypto';
import type http from 'node:http';

export interface RemoteCommandEnvelope {
  id: string;
  kind: 'tool' | 'run_task' | 'stop';
  toolName?: string;
  args?: Record<string, unknown>;
  goal?: string;
  maxSteps?: number;
  source?: string;
  createdAt: number;
}

export interface RemoteCommandResult {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

interface PendingRemoteRequest {
  resolve: (res: RemoteCommandResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Coordinates the live localhost SSE command channel between the AnySail Chrome
 * extension background service worker and external AI callers (MCP Server / REST).
 */
export class ExtensionRemoteHub {
  private extensionStream: http.ServerResponse | null = null;
  private extensionConnectedAt: number | null = null;
  private extensionInfo: { extensionId?: string; version?: string } = {};
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pending = new Map<string, PendingRemoteRequest>();

  isConnected(): boolean {
    return Boolean(
      this.extensionStream &&
        !this.extensionStream.writableEnded &&
        !this.extensionStream.destroyed
    );
  }

  getStatus() {
    return {
      connected: this.isConnected(),
      connectedAt: this.isConnected() ? this.extensionConnectedAt : null,
      extensionId: this.isConnected() ? this.extensionInfo.extensionId : undefined,
      version: this.isConnected() ? this.extensionInfo.version : undefined,
      pendingCount: this.pending.size,
    };
  }

  attachExtensionStream(
    res: http.ServerResponse,
    info: { extensionId?: string; version?: string } = {}
  ) {
    // Replace any stale previous SSE connection cleanly
    if (this.extensionStream && this.extensionStream !== res) {
      try {
        this.extensionStream.end();
      } catch {
        // Ignore
      }
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    this.extensionStream = res;
    this.extensionConnectedAt = Date.now();
    this.extensionInfo = info;

    res.write(
      `event: ready\ndata: ${JSON.stringify({ ok: true, connectedAt: this.extensionConnectedAt })}\n\n`
    );

    this.heartbeatTimer = setInterval(() => {
      if (!this.isConnected()) {
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        return;
      }
      try {
        this.extensionStream!.write(': ping\n\n');
      } catch {
        this.detachExtensionStream(res);
      }
    }, 15_000);

    res.on('close', () => {
      this.detachExtensionStream(res);
    });
  }

  detachExtensionStream(res: http.ServerResponse) {
    if (this.extensionStream !== res) return;
    this.extensionStream = null;
    this.extensionConnectedAt = null;
    this.extensionInfo = {};
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    // Fail any in-flight commands immediately when extension disconnects
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('AnySail Chrome 扩展连接已断开'));
      this.pending.delete(id);
    }
  }

  async sendCommand(
    cmd: Omit<RemoteCommandEnvelope, 'id' | 'createdAt'>,
    timeoutMs = 120_000,
    signal?: AbortSignal
  ): Promise<RemoteCommandResult> {
    if (!this.isConnected()) {
      throw new Error(
        'AnySail Chrome 扩展未连接到本地桥接。请先在 Chrome 中打开 AnySail 设置 -> 工作流，开启「允许外部 AI 接管控制」。'
      );
    }

    const id = `rcmd_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const envelope: RemoteCommandEnvelope = {
      id,
      createdAt: Date.now(),
      ...cmd,
    };

    return new Promise<RemoteCommandResult>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
      };

      const onAbort = () => {
        cleanup();
        // Best-effort notify extension to stop current external action
        if (this.isConnected()) {
          try {
            const stopEnv: RemoteCommandEnvelope = {
              id: `stop_${Date.now()}`,
              kind: 'stop',
              source: cmd.source,
              createdAt: Date.now(),
            };
            this.extensionStream!.write(
              `event: command\ndata: ${JSON.stringify(stopEnv)}\n\n`
            );
          } catch {
            // Ignore
          }
        }
        reject(new Error('外部 AI 调用已中止'));
      };

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`等待 Chrome 扩展执行超时（>${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });

      this.pending.set(id, {
        resolve: (res) => {
          cleanup();
          resolve(res);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
        timer,
      });

      try {
        this.extensionStream!.write(
          `event: command\ndata: ${JSON.stringify(envelope)}\n\n`
        );
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  resolveResult(result: RemoteCommandResult): boolean {
    const entry = this.pending.get(result.id);
    if (!entry) return false;
    entry.resolve(result);
    return true;
  }

  shutdown() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.extensionStream) {
      try {
        this.extensionStream.end();
      } catch {
        // Ignore
      }
      this.extensionStream = null;
    }
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Bridge shutting down'));
      this.pending.delete(id);
    }
  }
}

export const extensionRemoteHub = new ExtensionRemoteHub();
