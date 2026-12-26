#!/usr/bin/env node
/**
 * AnySail MCP Server (stdio JSON-RPC 2.0)
 *
 * Exposes the user's real, logged-in Chrome browser (via the running AnySail
 * extension + local bridge on 127.0.0.1:4319) as standard MCP tools so external
 * AI agents (Codex, Claude Code, Cursor, Antigravity, custom agents) can drive
 * real web workflows while preserving AnySail's safety guardrails, local
 * redaction, human-in-the-loop approvals, and Esc instant takeover.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const BRIDGE_BASE = (
  process.env.ANYSAIL_BRIDGE_URL?.trim() || 'http://127.0.0.1:4319/v1'
).replace(/\/+$/, '');

function loadBridgeToken(): string {
  const envToken = process.env.ANYSAIL_BRIDGE_TOKEN?.trim();
  if (envToken) return envToken;
  try {
    const raw = fs.readFileSync(
      path.join(os.homedir(), '.anysail', 'bridge.json'),
      'utf8'
    );
    const parsed = JSON.parse(raw) as { token?: unknown };
    if (typeof parsed.token === 'string' && parsed.token.trim()) {
      return parsed.token.trim();
    }
  } catch {
    // Ignore
  }
  return '';
}

export interface ExposedMcpTool {
  name: string;
  browserTool?: string;
  kind: 'tool' | 'run_task' | 'status';
  description: string;
  inputSchema: Record<string, unknown>;
}

export const ANYSAIL_MCP_TOOLS: ExposedMcpTool[] = [
  {
    name: 'browser_status',
    kind: 'status',
    description:
      'Check whether the user’s real Chrome browser (AnySail extension) is connected and ready for external AI control.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_get_page_state',
    browserTool: 'get_page_state',
    kind: 'tool',
    description:
      'Inspect the active Chrome tab (including open Shadow DOM and cross-origin iframes such as login/payment popups). Compact viewport-first output by default to save tokens; pass full=true to include offscreen elements, expanded navigation lists, and full text.',
    inputSchema: {
      type: 'object',
      properties: {
        full: {
          type: 'boolean',
          description:
            'Set true to expand offscreen elements, folded navigation links, and full page text (default false).',
        },
      },
    },
  },
  {
    name: 'browser_open_tabs',
    browserTool: 'open_tabs',
    kind: 'tool',
    description:
      'Open up to 6 URLs concurrently in the user’s real Chrome (with automatic per-domain micro-stagger), place them in the blue AnySail tab group, and return every tab_id plus its page snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Full http(s) URLs to open and inspect in parallel.',
        },
        read_all: {
          type: 'boolean',
          description: 'Whether to read snapshots of all opened tabs (default true).',
        },
      },
      required: ['urls'],
    },
  },
  {
    name: 'browser_read_tabs',
    browserTool: 'read_tabs',
    kind: 'tool',
    description:
      'Read page snapshots from multiple already-open Chrome tabs in parallel by their tab_ids.',
    inputSchema: {
      type: 'object',
      properties: {
        tab_ids: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Numeric tab_ids from browser_list_tabs or browser_open_tabs.',
        },
      },
      required: ['tab_ids'],
    },
  },
  {
    name: 'browser_list_tabs',
    browserTool: 'list_tabs',
    kind: 'tool',
    description: 'List open tabs in the active Chrome window with tab_id, title, URL, and group status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_open_tab',
    browserTool: 'open_tab',
    kind: 'tool',
    description: 'Open a single URL in a new Chrome tab inside the AnySail tab group and return its snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full http(s) URL.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_navigate',
    browserTool: 'navigate',
    kind: 'tool',
    description: 'Navigate the active Chrome tab to a full http(s) URL and return its page snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full http(s) URL.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'browser_switch_tab',
    browserTool: 'switch_tab',
    kind: 'tool',
    description: 'Switch the active controlled tab to another tab by tab_id and return its snapshot.',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'integer', description: 'Numeric tab_id.' },
      },
      required: ['tab_id'],
    },
  },
  {
    name: 'browser_close_tabs',
    browserTool: 'close_tabs',
    kind: 'tool',
    description: 'Close one or more Chrome tabs in a single batch call by their tab_ids.',
    inputSchema: {
      type: 'object',
      properties: {
        tab_ids: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Array of tab_ids to close.',
        },
      },
      required: ['tab_ids'],
    },
  },
  {
    name: 'browser_click_element',
    browserTool: 'click_element',
    kind: 'tool',
    description:
      'Click an interactive element by numeric element_id from the latest page snapshot. High-risk clicks (payments, deletions, form submissions) automatically pause for user approval in Chrome.',
    inputSchema: {
      type: 'object',
      properties: {
        element_id: { type: 'integer', description: 'Numeric element_id from snapshot.' },
      },
      required: ['element_id'],
    },
  },
  {
    name: 'browser_type_text',
    browserTool: 'type_text',
    kind: 'tool',
    description: 'Type text into an input, textarea, or contenteditable field identified by element_id.',
    inputSchema: {
      type: 'object',
      properties: {
        element_id: { type: 'integer', description: 'Numeric element_id.' },
        text: { type: 'string', description: 'Text to type.' },
        clear_first: { type: 'boolean', description: 'Clear existing value first (default true).' },
        press_enter: { type: 'boolean', description: 'Press Enter after typing (default false).' },
      },
      required: ['element_id', 'text'],
    },
  },
  {
    name: 'browser_select_option',
    browserTool: 'select_option',
    kind: 'tool',
    description: 'Select an option in a <select> dropdown by option label or value.',
    inputSchema: {
      type: 'object',
      properties: {
        element_id: { type: 'integer', description: 'Numeric element_id.' },
        value: { type: 'string', description: 'Option label or value.' },
      },
      required: ['element_id', 'value'],
    },
  },
  {
    name: 'browser_scroll_page',
    browserTool: 'scroll_page',
    kind: 'tool',
    description:
      'Scroll the active page or an inner scrollable panel/dialog up, down, to top, or to bottom and return updated page state.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
        amount: { type: 'integer', description: 'Optional pixel distance.' },
        element_id: {
          type: 'integer',
          description: 'Optional element_id inside a specific inner scrollable container.',
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'browser_press_key',
    browserTool: 'press_key',
    kind: 'tool',
    description: 'Send a keyboard key event (e.g. Enter, Tab, ArrowDown, Escape) to the active element.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: 'KeyboardEvent.key name.' },
      },
      required: ['key'],
    },
  },
  {
    name: 'browser_go_back',
    browserTool: 'go_back',
    kind: 'tool',
    description: 'Navigate the active Chrome tab back one page in history.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_run_batch',
    browserTool: 'run_batch',
    kind: 'tool',
    description:
      'Execute a deterministic sequence of browser actions locally inside Chrome in ONE round-trip (open_tab, navigate, click, type, scroll, wait, get_state, extract) with minimal conditional guards (if_selector_exists, if_text_contains, if_text_not_contains, optional). Stops immediately at the first non-optional error without blind retries and returns per-step status plus finalData / finalState.',
    inputSchema: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          description: 'Ordered list of 1-30 actions to run locally inside the extension.',
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: [
                  'open_tab',
                  'navigate',
                  'click',
                  'type',
                  'scroll',
                  'wait',
                  'get_state',
                  'extract',
                ],
              },
              label: { type: 'string', description: 'Optional human-readable step name.' },
              url: { type: 'string', description: 'Target http(s) URL for open_tab / navigate.' },
              selector: { type: 'string', description: 'CSS selector for click / type / wait.' },
              element_id: { type: 'integer', description: 'Optional snapshot element_id for click / type / scroll.' },
              text: { type: 'string', description: 'Text to type (for type), text to match (for click), or text to wait for (for wait).' },
              clear_first: { type: 'boolean', description: 'Clear input before typing (default true).' },
              press_enter: { type: 'boolean', description: 'Press Enter after typing.' },
              direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom'] },
              amount: { type: 'integer' },
              ms: { type: 'integer', description: 'Fixed wait milliseconds (100-8000).' },
              timeout_ms: { type: 'integer', description: 'Wait/load/extract timeout milliseconds.' },
              full: { type: 'boolean', description: 'For get_state: true for full page state.' },
              schema: {
                type: 'object',
                description: 'For extract: CSP-immune declarative CSS extraction schema ({ root?, limit?, fields }).',
              },
              script: {
                type: 'string',
                description: 'For extract: custom JS extractor function returning JSON.',
              },
              max_bytes: { type: 'integer', description: 'For extract: result byte limit override.' },
              if_selector_exists: {
                type: 'string',
                description: 'Conditional guard: only run this step if this CSS selector is visible; otherwise mark skipped.',
              },
              if_text_contains: {
                type: 'string',
                description: 'Conditional guard: only run this step if visible page text contains this substring.',
              },
              if_text_not_contains: {
                type: 'string',
                description: 'Conditional guard: only run this step if visible page text does NOT contain this substring.',
              },
              optional: {
                type: 'boolean',
                description: 'If true, mark step skipped on failure instead of stopping the batch.',
              },
            },
            required: ['action'],
          },
        },
        stop_on_error: {
          type: 'boolean',
          description: 'Stop immediately at the first failing non-optional step (default true).',
        },
      },
      required: ['steps'],
    },
  },
  {
    name: 'browser_eval_extract',
    browserTool: 'eval_extract',
    kind: 'tool',
    description:
      'Extract structured JSON directly from the active Chrome tab using either a CSP-immune declarative CSS `schema` (recommended) or a custom JS extractor `script`. Guarded by an opt-in Settings toggle, mandatory domain allowlist, domain blocklist, result byte cap, and automatic sensitive-field redaction.',
    inputSchema: {
      type: 'object',
      properties: {
        schema: {
          type: 'object',
          description:
            'Declarative CSS extraction schema (runs in ISOLATED world, 100% CSP-immune): { root?: string, limit?: number, fields: Record<string, string | { selector?, attr?, exists?, all?, regex?, number? }> }.',
        },
        script: {
          type: 'string',
          description:
            'Custom JS extractor function (e.g. "() => ({ title: document.title })") executed in page MAIN world with timeout protection.',
        },
        tab_id: {
          type: 'integer',
          description: 'Optional target tab_id (defaults to active controlled tab).',
        },
        max_bytes: {
          type: 'integer',
          description: 'Optional result size cap in bytes (clamped to extension setting limit).',
        },
        timeout_ms: {
          type: 'integer',
          description: 'Optional execution timeout in ms (500-15000, default 5000).',
        },
      },
    },
  },
  {
    name: 'browser_run_task',
    kind: 'run_task',
    description:
      'Delegate a full multi-step natural-language web task to AnySail’s autonomous browser agent inside the user’s real Chrome session, and wait for its final structured summary.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: {
          type: 'string',
          description: 'Complete natural-language instruction for AnySail to execute in Chrome.',
        },
        max_steps: {
          type: 'integer',
          description: 'Optional step limit override (0 for unlimited, or 5-500).',
        },
      },
      required: ['goal'],
    },
  },
];

async function callBridgeJson(
  method: 'GET' | 'POST',
  endpointPath: string,
  body?: Record<string, unknown>
) {
  const token = loadBridgeToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${BRIDGE_BASE}${endpointPath}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { ok: res.ok, raw: text };
  }
  if (!res.ok) {
    const errMsg =
      (data.error as { message?: string } | undefined)?.message ||
      (typeof data.error === 'string' ? data.error : '') ||
      `Bridge returned HTTP ${res.status}`;
    throw new Error(errMsg);
  }
  return data;
}

export async function dispatchAnySailMcpTool(
  toolName: string,
  args: Record<string, unknown>
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const spec = ANYSAIL_MCP_TOOLS.find((t) => t.name === toolName);
  if (!spec) {
    return {
      isError: true,
      content: [{ type: 'text', text: `Unknown AnySail MCP tool: ${toolName}` }],
    };
  }

  try {
    if (spec.kind === 'status') {
      const status = await callBridgeJson('GET', '/remote/status');
      return {
        content: [{ type: 'text', text: JSON.stringify(status, null, 2) }],
      };
    }

    if (spec.kind === 'run_task') {
      const goal = String(args.goal ?? '').trim();
      if (!goal) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Missing required argument: goal' }],
        };
      }
      const res = await callBridgeJson('POST', '/remote/run', {
        goal,
        maxSteps:
          typeof args.max_steps === 'number' ? args.max_steps : undefined,
        source: 'mcp-server',
      });
      const outText =
        typeof res.result === 'string'
          ? res.result
          : JSON.stringify(res.result ?? res, null, 2);
      return {
        isError: res.ok === false,
        content: [{ type: 'text', text: outText }],
      };
    }

    const res = await callBridgeJson('POST', '/remote/tool', {
      toolName: spec.browserTool,
      args,
      source: 'mcp-server',
    });
    let innerOk =
      res.result && typeof res.result === 'object' && 'ok' in res.result
        ? Boolean((res.result as { ok: unknown }).ok)
        : true;
    const payload =
      res.result && typeof res.result === 'object' && 'payload' in res.result
        ? String((res.result as { payload: unknown }).payload)
        : typeof res.result === 'string'
          ? res.result
          : JSON.stringify(res.result ?? res, null, 2);
    if (innerOk && payload.trim().startsWith('{')) {
      try {
        const parsedPayload = JSON.parse(payload) as { ok?: unknown };
        if (parsedPayload.ok === false) {
          innerOk = false;
        }
      } catch {
        // Not a JSON error object
      }
    }
    return {
      isError: res.ok === false || !innerOk,
      content: [{ type: 'text', text: payload }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: err instanceof Error ? err.message : String(err),
        },
      ],
    };
  }
}

function writeRpc(payload: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function startStdioMcpServer() {
  const rl = readline.createInterface({ input: process.stdin });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: {
      id?: string | number;
      method?: string;
      params?: Record<string, unknown>;
    };
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }

    const id = msg.id;
    const method = msg.method;

    // Notifications (no id) require no response
    if (id === undefined) return;

    if (method === 'initialize') {
      writeRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'anysail-browser-mcp', version: '0.4.0' },
        },
      });
      return;
    }

    if (method === 'ping') {
      writeRpc({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      writeRpc({
        jsonrpc: '2.0',
        id,
        result: {
          tools: ANYSAIL_MCP_TOOLS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        },
      });
      return;
    }

    if (method === 'tools/call') {
      const toolName = String(msg.params?.name ?? '');
      const toolArgs =
        msg.params?.arguments && typeof msg.params.arguments === 'object'
          ? (msg.params.arguments as Record<string, unknown>)
          : {};

      void dispatchAnySailMcpTool(toolName, toolArgs).then((result) => {
        writeRpc({ jsonrpc: '2.0', id, result });
      });
      return;
    }

    writeRpc({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method ?? ''}` },
    });
  });
}

const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('mcp-server.ts') ||
    process.argv[1].endsWith('mcp-server.mjs'));

if (isDirectRun) {
  startStdioMcpServer();
}
