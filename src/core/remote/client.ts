import type { AgentRunner } from '@/core/agent/runner';
import { iterateSSE } from '@/core/llm/types';
import type { BackgroundEvent } from '@/shared/messages';
import { loadSettings } from '@/shared/storage';
import type {
  ExtensionSettings,
  RemoteControlSettings,
  RemoteControlStatus,
} from '@/shared/types';

interface IncomingRemoteCommand {
  id: string;
  kind: 'tool' | 'run_task' | 'stop';
  toolName?: string;
  args?: Record<string, unknown>;
  goal?: string;
  maxSteps?: number;
  source?: string;
}

export function resolveEffectiveRemoteConfig(
  settings: ExtensionSettings
): RemoteControlSettings {
  const baseUrl =
    settings.remoteControl.baseUrl?.trim() || 'http://127.0.0.1:4319/v1';
  let apiKey = settings.remoteControl.apiKey?.trim() || '';
  if (!apiKey) {
    apiKey = settings.mcpBridge.apiKey?.trim() || '';
  }
  if (!apiKey) {
    const localProv = settings.providers.find(
      (p) =>
        (p.baseUrl.includes('127.0.0.1:4319') || p.baseUrl.includes('localhost:4319')) &&
        p.apiKey.trim().length > 0
    );
    if (localProv) apiKey = localProv.apiKey.trim();
  }
  return {
    enabled: settings.remoteControl.enabled,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
    allowTaskDelegation: settings.remoteControl.allowTaskDelegation !== false,
    profileName: settings.remoteControl.profileName?.trim() || 'default',
  };
}

export class RemoteControlClient {
  private abortController: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private generation = 0;
  private backoffMs = 2_000;
  private status: RemoteControlStatus = {
    enabled: false,
    connected: false,
    busy: false,
  };

  constructor(private readonly runner: AgentRunner) {}

  getStatus(): RemoteControlStatus {
    return { ...this.status };
  }

  private emitStatus() {
    const event: BackgroundEvent = {
      type: 'REMOTE_STATUS_UPDATE',
      status: this.getStatus(),
    };
    chrome.runtime.sendMessage(event).catch(() => {});
  }

  private updateStatus(patch: Partial<RemoteControlStatus>) {
    this.status = { ...this.status, ...patch };
    this.emitStatus();
  }

  async syncFromSettings(): Promise<void> {
    const settings = await loadSettings();
    const cfg = resolveEffectiveRemoteConfig(settings);
    if (!cfg.enabled) {
      this.disconnect();
      this.updateStatus({
        enabled: false,
        connected: false,
        busy: false,
        activeCommand: undefined,
        lastError: undefined,
      });
      return;
    }

    this.updateStatus({ enabled: true, lastError: undefined });
    this.disconnect();
    this.generation += 1;
    void this.connectLoop(this.generation, cfg);
  }

  disconnect() {
    this.generation += 1;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  private async connectLoop(gen: number, cfg: RemoteControlSettings) {
    if (gen !== this.generation) return;

    const controller = new AbortController();
    this.abortController = controller;

    const extId = chrome.runtime?.id ?? 'unknown';
    const version = chrome.runtime?.getManifest?.().version ?? '0.5.0';
    const profile = cfg.profileName?.trim() || 'default';
    const url = `${cfg.baseUrl}/remote/events?extensionId=${encodeURIComponent(extId)}&version=${encodeURIComponent(version)}&profile=${encodeURIComponent(profile)}`;
    const headers: Record<string, string> = {};
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

    try {
      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status}`);
      }

      this.backoffMs = 2_000;
      this.updateStatus({ connected: true, lastError: undefined });

      if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = setInterval(() => {
        try {
          chrome.runtime.getPlatformInfo?.(() => {});
        } catch {
          // Ignore
        }
      }, 20_000);

      for await (const evt of iterateSSE(res.body)) {
        if (gen !== this.generation) break;
        if (evt.event === 'command' && evt.data) {
          let cmd: IncomingRemoteCommand;
          try {
            cmd = JSON.parse(evt.data) as IncomingRemoteCommand;
          } catch {
            continue;
          }
          void this.handleCommand(cmd, cfg);
        }
      }

      if (gen === this.generation) {
        this.updateStatus({ connected: false, busy: false, activeCommand: undefined });
        this.scheduleReconnect(gen);
      }
    } catch (err) {
      if (gen !== this.generation || controller.signal.aborted) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.updateStatus({
        connected: false,
        busy: false,
        activeCommand: undefined,
        lastError: `桥接未连接（${msg}），正在自动重连…`,
      });
      this.scheduleReconnect(gen);
    } finally {
      if (this.keepAliveTimer && gen === this.generation) {
        clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = null;
      }
    }
  }

  private scheduleReconnect(gen: number) {
    if (gen !== this.generation) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = this.backoffMs;
    this.backoffMs = Math.min(10_000, Math.round(this.backoffMs * 1.6));
    this.reconnectTimer = setTimeout(() => {
      if (gen !== this.generation) return;
      void loadSettings().then((s) => {
        if (gen !== this.generation) return;
        const cfg = resolveEffectiveRemoteConfig(s);
        if (cfg.enabled) {
          void this.connectLoop(gen, cfg);
        }
      });
    }, delay);
  }

  private async postResult(
    cfg: RemoteControlSettings,
    payload: { id: string; ok: boolean; result?: unknown; error?: string }
  ) {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
    await fetch(`${cfg.baseUrl}/remote/result`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    }).catch(() => {});
  }

  private async handleCommand(
    cmd: IncomingRemoteCommand,
    cfg: RemoteControlSettings
  ) {
    if (cmd.kind === 'stop') {
      this.runner.stop('外部 AI 已中止任务');
      this.updateStatus({ busy: false, activeCommand: undefined });
      return;
    }

    const label =
      cmd.kind === 'run_task'
        ? `run_task: ${(cmd.goal ?? '').slice(0, 40)}`
        : cmd.toolName ?? 'tool';
    this.updateStatus({ busy: true, activeCommand: label });

    try {
      if (cmd.kind === 'run_task') {
        if (!cfg.allowTaskDelegation) {
          throw new Error('用户未开启「允许外部 AI 委托完整多步任务」');
        }
        const res = await this.runner.runExternalTask(
          cmd.goal ?? '',
          cmd.maxSteps
        );
        await this.postResult(cfg, {
          id: cmd.id,
          ok: res.ok,
          result: res,
          error: res.error,
        });
        return;
      }

      if (cmd.kind === 'tool' && cmd.toolName) {
        const res = await this.runner.executeExternalTool(
          cmd.toolName,
          cmd.args ?? {},
          cmd.source ?? 'external-ai'
        );
        await this.postResult(cfg, {
          id: cmd.id,
          ok: true,
          result: res,
        });
        return;
      }

      await this.postResult(cfg, {
        id: cmd.id,
        ok: false,
        error: `Unsupported command kind: ${String(cmd.kind)}`,
      });
    } catch (err) {
      await this.postResult(cfg, {
        id: cmd.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.updateStatus({ busy: false, activeCommand: undefined });
    }
  }
}

export function buildMcpServerConfigSnippet(repoPathHint = '/path/to/any-sail'): string {
  return JSON.stringify(
    {
      mcpServers: {
        'anysail-browser': {
          command: 'pnpm',
          args: ['--dir', repoPathHint, 'mcp'],
        },
      },
    },
    null,
    2
  );
}
