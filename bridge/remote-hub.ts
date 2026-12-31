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
  profile: string;
  resolve: (res: RemoteCommandResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ExtensionConnection {
  profile: string;
  stream: http.ServerResponse;
  connectedAt: number;
  extensionId?: string;
  version?: string;
  heartbeatTimer: ReturnType<typeof setInterval>;
}

export function normalizeProfileName(raw?: string): string {
  const clean = (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return clean || 'default';
}

/**
 * Coordinates live localhost SSE command channels between one or more AnySail Chrome
 * extension instances (profiles, e.g. "daily", "work") and external AI callers.
 */
export class ExtensionRemoteHub {
  private connections = new Map<string, ExtensionConnection>();
  private defaultProfile: string | null = null;
  private pending = new Map<string, PendingRemoteRequest>();

  private isConnAlive(conn?: ExtensionConnection): boolean {
    return Boolean(conn && !conn.stream.writableEnded && !conn.stream.destroyed);
  }

  private resolveTargetConnection(requestedProfile?: string): ExtensionConnection | null {
    if (requestedProfile && requestedProfile.trim()) {
      const key = normalizeProfileName(requestedProfile);
      const exact = this.connections.get(key);
      return exact && this.isConnAlive(exact) ? exact : null;
    }
    if (this.defaultProfile) {
      const def = this.connections.get(this.defaultProfile);
      if (def && this.isConnAlive(def)) return def;
    }
    for (const conn of this.connections.values()) {
      if (this.isConnAlive(conn)) return conn;
    }
    return null;
  }

  isConnected(profile?: string): boolean {
    return this.resolveTargetConnection(profile) !== null;
  }

  getStatus() {
    const activeConns: ExtensionConnection[] = [];
    for (const [key, conn] of this.connections.entries()) {
      if (this.isConnAlive(conn)) {
        activeConns.push(conn);
      } else {
        clearInterval(conn.heartbeatTimer);
        this.connections.delete(key);
      }
    }

    const primary = this.resolveTargetConnection();
    const profiles = activeConns.map((conn) => {
      let count = 0;
      for (const p of this.pending.values()) {
        if (p.profile === conn.profile) count += 1;
      }
      return {
        profile: conn.profile,
        extensionId: conn.extensionId,
        version: conn.version,
        connectedAt: conn.connectedAt,
        pendingCount: count,
      };
    });

    return {
      connected: Boolean(primary),
      connectedAt: primary ? primary.connectedAt : null,
      extensionId: primary?.extensionId,
      version: primary?.version,
      defaultProfile: primary?.profile ?? null,
      pendingCount: this.pending.size,
      profiles,
    };
  }

  attachExtensionStream(
    res: http.ServerResponse,
    info: { extensionId?: string; version?: string; profile?: string } = {}
  ) {
    const profile = normalizeProfileName(info.profile);
    const prev = this.connections.get(profile);
    if (prev && prev.stream !== res) {
      clearInterval(prev.heartbeatTimer);
      try {
        prev.stream.end();
      } catch {
        // Ignore
      }
      this.connections.delete(profile);
    }

    const connectedAt = Date.now();
    const heartbeatTimer = setInterval(() => {
      const current = this.connections.get(profile);
      if (!current || current.stream !== res || !this.isConnAlive(current)) {
        clearInterval(heartbeatTimer);
        if (current && current.stream === res) {
          this.detachExtensionStream(res);
        }
        return;
      }
      try {
        res.write(': ping\n\n');
      } catch {
        this.detachExtensionStream(res);
      }
    }, 15_000);

    const conn: ExtensionConnection = {
      profile,
      stream: res,
      connectedAt,
      extensionId: info.extensionId,
      version: info.version,
      heartbeatTimer,
    };

    this.connections.set(profile, conn);
    if (!this.defaultProfile || !this.isConnAlive(this.connections.get(this.defaultProfile)) || profile === 'default') {
      this.defaultProfile = profile;
    }

    res.write(
      `event: ready\ndata: ${JSON.stringify({ ok: true, profile, connectedAt })}\n\n`
    );

    res.on('close', () => {
      this.detachExtensionStream(res);
    });
  }

  detachExtensionStream(res: http.ServerResponse) {
    let detachedProfile: string | null = null;
    for (const [profile, conn] of this.connections.entries()) {
      if (conn.stream === res) {
        clearInterval(conn.heartbeatTimer);
        this.connections.delete(profile);
        detachedProfile = profile;
        break;
      }
    }
    if (!detachedProfile) return;

    if (this.defaultProfile === detachedProfile) {
      const next = this.connections.keys().next();
      this.defaultProfile = next.done ? null : next.value;
    }

    // Fail any in-flight commands targeting this disconnected profile
    for (const [id, entry] of this.pending.entries()) {
      if (entry.profile !== detachedProfile) continue;
      clearTimeout(entry.timer);
      entry.reject(new Error(`AnySail Chrome 扩展连接（${detachedProfile}）已断开`));
      this.pending.delete(id);
    }
  }

  async sendCommand(
    cmd: Omit<RemoteCommandEnvelope, 'id' | 'createdAt'>,
    timeoutMs = 120_000,
    signal?: AbortSignal,
    targetProfile?: string
  ): Promise<RemoteCommandResult> {
    const conn = this.resolveTargetConnection(targetProfile);
    if (!conn) {
      const available = Array.from(this.connections.keys());
      if (targetProfile && available.length > 0) {
        throw new Error(
          `未找到已连接的 Chrome 实例「${normalizeProfileName(targetProfile)}」。当前在线实例：${available.join(', ')}`
        );
      }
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
        if (this.isConnAlive(conn)) {
          try {
            const stopEnv: RemoteCommandEnvelope = {
              id: `stop_${Date.now()}`,
              kind: 'stop',
              source: cmd.source,
              createdAt: Date.now(),
            };
            conn.stream.write(`event: command\ndata: ${JSON.stringify(stopEnv)}\n\n`);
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
        profile: conn.profile,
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
        conn.stream.write(`event: command\ndata: ${JSON.stringify(envelope)}\n\n`);
      } catch (err) {
        cleanup();
        this.detachExtensionStream(conn.stream);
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
    for (const conn of Array.from(this.connections.values())) {
      clearInterval(conn.heartbeatTimer);
      try {
        conn.stream.end();
      } catch {
        // Ignore
      }
    }
    this.connections.clear();
    this.defaultProfile = null;
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('本地桥接已关闭'));
      this.pending.delete(id);
    }
  }
}

export const extensionRemoteHub = new ExtensionRemoteHub();
