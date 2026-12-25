import type {
  ExtensionSettings,
  McpBridgeSettings,
  McpServerSummary,
  McpToolInfo,
  RiskLevel,
  ToolDefinition,
} from '@/shared/types';

const MCP_PREFIX = 'mcp__';
const READ_ONLY_MCP_RE =
  /^(read|get|list|search|find|query|stat|info|show|view|inspect|describe|count|check|fetch|lookup|head|cat|ls|dir|tree|grep|glob)(_|-|$)/i;
const MUTATING_MCP_RE =
  /(write|edit|patch|create|mkdir|delete|remove|rm|unlink|move|rename|copy|append|insert|update|upsert|drop|exec|run|shell|command|commit|push|send|post|publish|install|kill|stop)/i;

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function encodeMcpToolName(server: string, tool: string): string {
  return `${MCP_PREFIX}${sanitizeSegment(server)}__${sanitizeSegment(tool)}`;
}

export function isMcpToolName(name: string): boolean {
  return name.startsWith(MCP_PREFIX);
}

export function assessMcpToolRisk(
  toolName: string,
  description = ''
): RiskLevel {
  if (MUTATING_MCP_RE.test(toolName)) return 'high';
  if (READ_ONLY_MCP_RE.test(toolName) && !MUTATING_MCP_RE.test(description)) {
    return 'low';
  }
  return 'high';
}

export function resolveEffectiveMcpBridge(
  settings: ExtensionSettings
): McpBridgeSettings {
  const baseUrl = settings.mcpBridge.baseUrl?.trim() || 'http://127.0.0.1:4319/v1';
  let apiKey = settings.mcpBridge.apiKey?.trim() || '';
  if (!apiKey) {
    // Auto-reuse token from an already configured local CLI bridge provider
    const localProv = settings.providers.find(
      (p) =>
        (p.baseUrl.includes('127.0.0.1:4319') || p.baseUrl.includes('localhost:4319')) &&
        p.apiKey.trim().length > 0
    );
    if (localProv) {
      apiKey = localProv.apiKey.trim();
    }
  }
  return {
    enabled: settings.mcpBridge.enabled,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey,
  };
}

export interface McpDiscoveryResult {
  ok: boolean;
  configPath?: string;
  servers: McpServerSummary[];
  tools: McpToolInfo[];
  error?: string;
}

function buildHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function mapRawMcpTools(
  rawTools: Array<{
    server: string;
    name: string;
    description?: string;
    inputSchema?: McpToolInfo['inputSchema'];
  }>
): McpToolInfo[] {
  return rawTools.map((t) => ({
    fullName: encodeMcpToolName(t.server, t.name),
    server: t.server,
    name: t.name,
    description: t.description || `Local MCP tool ${t.server}.${t.name}`,
    inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
    riskLevel: assessMcpToolRisk(t.name, t.description ?? ''),
  }));
}

export async function fetchBridgeMcpTools(
  settings: ExtensionSettings
): Promise<McpDiscoveryResult> {
  const cfg = resolveEffectiveMcpBridge(settings);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`${cfg.baseUrl}/mcp/tools`, {
      method: 'GET',
      headers: buildHeaders(cfg.apiKey),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        servers: [],
        tools: [],
        error: `桥接返回 HTTP ${res.status}${text ? `: ${text.slice(0, 140)}` : ''}`,
      };
    }
    const data = (await res.json()) as {
      ok?: boolean;
      configPath?: string;
      servers?: McpServerSummary[];
      tools?: Array<{
        server: string;
        name: string;
        description?: string;
        inputSchema?: McpToolInfo['inputSchema'];
      }>;
    };
    return {
      ok: true,
      configPath: data.configPath,
      servers: Array.isArray(data.servers) ? data.servers : [],
      tools: mapRawMcpTools(Array.isArray(data.tools) ? data.tools : []),
    };
  } catch (err) {
    return {
      ok: false,
      servers: [],
      tools: [],
      error:
        err instanceof Error
          ? `无法连接本地 MCP 桥接（${err.message}），请确认已启动 pnpm bridge`
          : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function reloadBridgeMcp(
  settings: ExtensionSettings
): Promise<McpDiscoveryResult> {
  const cfg = resolveEffectiveMcpBridge(settings);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`${cfg.baseUrl}/mcp/reload`, {
      method: 'POST',
      headers: buildHeaders(cfg.apiKey),
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        servers: [],
        tools: [],
        error: `重新加载 MCP 失败 (HTTP ${res.status})`,
      };
    }
    const data = (await res.json()) as {
      configPath?: string;
      servers?: McpServerSummary[];
      tools?: Array<{
        server: string;
        name: string;
        description?: string;
        inputSchema?: McpToolInfo['inputSchema'];
      }>;
    };
    return {
      ok: true,
      configPath: data.configPath,
      servers: Array.isArray(data.servers) ? data.servers : [],
      tools: mapRawMcpTools(Array.isArray(data.tools) ? data.tools : []),
    };
  } catch (err) {
    return {
      ok: false,
      servers: [],
      tools: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function callBridgeMcpTool(
  settings: ExtensionSettings,
  server: string,
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
): Promise<{ ok: boolean; content: string }> {
  const cfg = resolveEffectiveMcpBridge(settings);
  const res = await fetch(`${cfg.baseUrl}/mcp/call`, {
    method: 'POST',
    headers: buildHeaders(cfg.apiKey),
    body: JSON.stringify({ server, tool, arguments: args }),
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    content?: string;
    error?: { message?: string } | string;
  };
  if (!res.ok || data.ok === false) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : data.error?.message || data.content || `MCP call failed (HTTP ${res.status})`;
    throw new Error(msg);
  }
  return {
    ok: true,
    content: typeof data.content === 'string' ? data.content : JSON.stringify(data),
  };
}

export function mcpToolsToDefinitions(tools: McpToolInfo[]): ToolDefinition[] {
  return tools.map((t) => ({
    name: t.fullName,
    description: `[Local MCP: ${t.server}] ${t.description}`,
    parameters: t.inputSchema,
  }));
}

export const SAMPLE_MCP_CONFIG_JSON = `{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/yourname/Notes"],
      "enabled": true
    }
  }
}`;
