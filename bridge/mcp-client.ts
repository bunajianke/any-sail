import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

export interface McpServerConfigEntry {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  enabled?: boolean;
}

export interface McpConfigFile {
  mcpServers?: Record<string, McpServerConfigEntry>;
}

export interface DiscoveredMcpTool {
  server: string;
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
  };
}

export interface McpServerStatusItem {
  name: string;
  status: 'connected' | 'error' | 'disabled';
  toolCount: number;
  error?: string;
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

class StdioMcpConnection {
  private child: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private tools: DiscoveredMcpTool[] = [];
  private lastError: string | undefined;

  constructor(
    public readonly name: string,
    private readonly config: McpServerConfigEntry
  ) {}

  getStatus(): McpServerStatusItem {
    if (this.config.enabled === false) {
      return { name: this.name, status: 'disabled', toolCount: 0 };
    }
    if (this.lastError || !this.child || this.child.exitCode !== null) {
      return {
        name: this.name,
        status: 'error',
        toolCount: 0,
        error: this.lastError || 'Process exited',
      };
    }
    return {
      name: this.name,
      status: 'connected',
      toolCount: this.tools.length,
    };
  }

  getTools(): DiscoveredMcpTool[] {
    return this.tools;
  }

  async connect(): Promise<void> {
    if (this.config.enabled === false) return;
    this.lastError = undefined;

    const child = spawn(this.config.command, this.config.args ?? [], {
      cwd: this.config.cwd || os.homedir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...(this.config.env ?? {}),
      },
    });
    this.child = child;

    let stderrTail = '';
    child.stderr.on('data', (chunk) => {
      stderrTail = `${stderrTail}${String(chunk)}`.slice(-600);
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const msg = JSON.parse(trimmed) as Record<string, unknown>;
        if (typeof msg.id === 'number' && !('method' in msg)) {
          const pending = this.pending.get(msg.id);
          if (!pending) return;
          this.pending.delete(msg.id);
          clearTimeout(pending.timer);
          if (msg.error && typeof msg.error === 'object') {
            const e = msg.error as { message?: string };
            pending.reject(new Error(e.message || JSON.stringify(msg.error)));
          } else {
            pending.resolve(msg.result);
          }
        }
      } catch {
        // Ignore non-JSON stdout noise
      }
    });

    child.on('error', (err) => {
      this.lastError = err.message;
      this.rejectAll(err);
    });

    child.on('close', (code) => {
      if (!this.lastError) {
        this.lastError = `Exited (code ${code ?? 'null'})${stderrTail ? `: ${stderrTail.trim().slice(-160)}` : ''}`;
      }
      this.rejectAll(new Error(this.lastError));
    });

    try {
      await this.request(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'anysail-bridge', version: '0.1.0' },
        },
        12_000
      );
      this.notify('notifications/initialized', {});

      const listRes = (await this.request('tools/list', {}, 12_000)) as {
        tools?: Array<{
          name?: string;
          description?: string;
          inputSchema?: Record<string, unknown>;
        }>;
      };

      this.tools = (listRes?.tools ?? [])
        .filter((t) => typeof t?.name === 'string' && t.name.trim().length > 0)
        .map((t) => {
          const rawSchema =
            t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : {};
          const props =
            rawSchema.properties && typeof rawSchema.properties === 'object'
              ? (rawSchema.properties as Record<string, Record<string, unknown>>)
              : {};
          const req = Array.isArray(rawSchema.required)
            ? rawSchema.required.map((r) => String(r))
            : undefined;
          return {
            server: this.name,
            name: t.name!.trim(),
            description:
              typeof t.description === 'string' && t.description.trim()
                ? t.description.trim()
                : `MCP tool ${t.name} from ${this.name}`,
            inputSchema: {
              type: 'object',
              properties: props,
              ...(req && req.length > 0 ? { required: req } : {}),
            },
          };
        });
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.close();
      throw err;
    }
  }

  async callTool(
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 30_000
  ): Promise<{ content: string; isError: boolean }> {
    const res = (await this.request(
      'tools/call',
      { name: toolName, arguments: args ?? {} },
      timeoutMs
    )) as {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string; [key: string]: unknown }>;
    };

    const parts = Array.isArray(res?.content)
      ? res.content.map((item) => {
          if (item?.type === 'text' && typeof item.text === 'string') {
            return item.text;
          }
          return JSON.stringify(item);
        })
      : [JSON.stringify(res ?? { ok: true })];

    return {
      content: parts.join('\n').trim() || '(empty MCP result)',
      isError: Boolean(res?.isError),
    };
  }

  private writeJson(payload: Record<string, unknown>) {
    if (!this.child || this.child.exitCode !== null || this.child.killed) {
      throw new Error(`MCP server "${this.name}" is not connected`);
    }
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private notify(method: string, params: Record<string, unknown>) {
    this.writeJson({ jsonrpc: '2.0', method, params });
  }

  private request<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP "${this.name}" RPC "${method}" timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => resolve(v as T),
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

  private rejectAll(err: Error) {
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  close() {
    this.rejectAll(new Error('MCP connection closed'));
    if (this.child && this.child.exitCode === null && !this.child.killed) {
      try {
        this.child.kill('SIGTERM');
      } catch {
        // Ignore
      }
    }
    this.child = null;
  }
}

export class BridgeMcpManager {
  private connections = new Map<string, StdioMcpConnection>();
  private initialized = false;

  getConfigPath(): string {
    return (
      process.env.ANYSAIL_MCP_CONFIG?.trim() ||
      path.join(os.homedir(), '.anysail', 'mcp.json')
    );
  }

  async ensureLoaded(): Promise<void> {
    if (this.initialized) return;
    await this.reload();
  }

  async reload(): Promise<{
    configPath: string;
    servers: McpServerStatusItem[];
    tools: DiscoveredMcpTool[];
  }> {
    this.shutdown();
    this.initialized = true;

    const configPath = this.getConfigPath();
    let parsed: McpConfigFile = {};
    try {
      const raw = await fs.readFile(configPath, 'utf8');
      parsed = JSON.parse(raw) as McpConfigFile;
    } catch {
      // No ~/.anysail/mcp.json yet — return empty cleanly
      return { configPath, servers: [], tools: [] };
    }

    const entries = Object.entries(parsed.mcpServers ?? {});
    await Promise.all(
      entries.map(async ([name, cfg]) => {
        if (!cfg || typeof cfg.command !== 'string' || !cfg.command.trim()) return;
        const conn = new StdioMcpConnection(name, cfg);
        this.connections.set(name, conn);
        if (cfg.enabled === false) return;
        try {
          await conn.connect();
          console.log(
            `[AnySail MCP] Connected "${name}" (${conn.getTools().length} tools)`
          );
        } catch (err) {
          console.warn(
            `[AnySail MCP] Failed to connect "${name}": ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      })
    );

    return this.getSnapshot();
  }

  async getSnapshot(): Promise<{
    configPath: string;
    servers: McpServerStatusItem[];
    tools: DiscoveredMcpTool[];
  }> {
    await this.ensureLoaded();
    const servers: McpServerStatusItem[] = [];
    const tools: DiscoveredMcpTool[] = [];
    for (const conn of this.connections.values()) {
      servers.push(conn.getStatus());
      if (conn.getStatus().status === 'connected') {
        tools.push(...conn.getTools());
      }
    }
    return {
      configPath: this.getConfigPath(),
      servers,
      tools,
    };
  }

  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ content: string; isError: boolean }> {
    await this.ensureLoaded();
    const conn = this.connections.get(serverName);
    if (!conn || conn.getStatus().status !== 'connected') {
      throw new Error(`MCP 服务 "${serverName}" 未连接，请检查 ~/.anysail/mcp.json`);
    }
    return conn.callTool(toolName, args);
  }

  shutdown() {
    for (const conn of this.connections.values()) {
      conn.close();
    }
    this.connections.clear();
    this.initialized = false;
  }
}

export const bridgeMcpManager = new BridgeMcpManager();
