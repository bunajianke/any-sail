export interface OpenAITool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content:
    | string
    | null
    | Array<
        | { type: 'text'; text?: string }
        | { type: 'image_url'; image_url?: { url?: string } }
      >;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: OpenAIMessage[];
  tools?: OpenAITool[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  reasoning_effort?: 'low' | 'medium' | 'high';
}

export interface ParsedAgentTurn {
  content: string;
  toolCalls: Array<{
    id: string;
    name: string;
    argumentsJson: string;
  }>;
}

export type CliBackend = 'codex' | 'gemini';

export function resolveBackendAndModel(rawModel: string): {
  backend: CliBackend;
  model?: string;
} {
  const trimmed = (rawModel || '').trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'gemini' || lower === 'gemini/default' || lower.startsWith('gemini/')) {
    const sub = trimmed.includes('/') ? trimmed.slice(trimmed.indexOf('/') + 1).trim() : '';
    return {
      backend: 'gemini',
      model: sub && sub !== 'default' ? sub : undefined,
    };
  }

  if (lower.startsWith('gemini-')) {
    return { backend: 'gemini', model: trimmed };
  }

  if (lower === 'codex' || lower === 'codex/default' || lower.startsWith('codex/')) {
    const sub = trimmed.includes('/') ? trimmed.slice(trimmed.indexOf('/') + 1).trim() : '';
    return {
      backend: 'codex',
      model: sub && sub !== 'default' ? sub : undefined,
    };
  }

  return {
    backend: 'codex',
    model: trimmed && trimmed !== 'default' ? trimmed : undefined,
  };
}

export const CODEX_TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['content', 'tool_calls'],
  properties: {
    content: {
      type: 'string',
      description: 'Short explanation or final message to show the user (may be empty if calling a tool).',
    },
    tool_calls: {
      type: 'array',
      description: 'Zero or more browser tool calls to execute next.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'arguments_json'],
        properties: {
          name: {
            type: 'string',
            description: 'Exact tool name from the available tools list.',
          },
          arguments_json: {
            type: 'string',
            description: 'Valid JSON object string containing the tool arguments, e.g. "{\"element_id\": 5}".',
          },
        },
      },
    },
  },
} as const;

export function extractImagesAndPrompt(req: ChatCompletionRequest): {
  prompt: string;
  images: Array<{ mimeType: string; base64: string }>;
  hasTools: boolean;
} {
  const images: Array<{ mimeType: string; base64: string }> = [];
  const sections: string[] = [];

  const hasTools = Array.isArray(req.tools) && req.tools.length > 0;

  sections.push(
    'You are acting solely as the reasoning brain for the AnySail Chrome browser extension.',
    'Do NOT run local shell commands, do NOT inspect local files, and do NOT invoke any local CLI tools.',
    'Only use the browser conversation context and browser tools described below.'
  );

  if (hasTools) {
    const toolSpecs = req.tools!.map((t) => ({
      name: t.function.name,
      description: t.function.description ?? '',
      parameters: t.function.parameters ?? { type: 'object', properties: {} },
    }));
    sections.push(
      '',
      '=== AVAILABLE BROWSER TOOLS ===',
      JSON.stringify(toolSpecs, null, 2),
      '',
      '=== REQUIRED OUTPUT FORMAT ===',
      'Respond with ONLY a single valid JSON object (no markdown fences, no extra prose) matching this exact shape:',
      '{',
      '  "content": "brief message for the user (optional, empty string if none)",',
      '  "tool_calls": [',
      '    { "name": "tool_name", "arguments_json": "{\\"key\\": \\"value\\"}" }',
      '  ]',
      '}',
      'Rules:',
      '- Call one or more tools in `tool_calls` to interact with the browser.',
      '- When the task is complete, call `finish_task` with `{ "summary": "..." }` or return an empty `tool_calls` array with your final answer in `content`.',
      '- `arguments_json` MUST be a valid JSON-encoded object string.'
    );
  }

  sections.push('', '=== CONVERSATION HISTORY ===');

  for (const msg of req.messages) {
    let text = '';
    if (typeof msg.content === 'string') {
      text = msg.content;
    } else if (Array.isArray(msg.content)) {
      const parts: string[] = [];
      for (const item of msg.content) {
        if (item.type === 'text' && item.text) {
          parts.push(item.text);
        } else if (item.type === 'image_url' && item.image_url?.url) {
          const match = /^data:([^;]+);base64,(.+)$/.exec(item.image_url.url);
          if (match) {
            images.push({ mimeType: match[1], base64: match[2] });
            parts.push(`[Attached viewport screenshot #${images.length}]`);
          }
        }
      }
      text = parts.join('\n');
    }

    if (msg.role === 'system') {
      sections.push(`[SYSTEM]\n${text}`);
    } else if (msg.role === 'user') {
      sections.push(`[USER]\n${text}`);
    } else if (msg.role === 'assistant') {
      const callsText =
        msg.tool_calls && msg.tool_calls.length > 0
          ? `\nTool Calls: ${JSON.stringify(
              msg.tool_calls.map((tc) => ({
                id: tc.id,
                name: tc.function.name,
                arguments: tc.function.arguments,
              }))
            )}`
          : '';
      sections.push(`[ASSISTANT]\n${text}${callsText}`);
    } else if (msg.role === 'tool') {
      sections.push(`[TOOL_RESULT id=${msg.tool_call_id ?? 'unknown'}]\n${text}`);
    }
  }

  if (hasTools) {
    sections.push('', 'Return ONLY the JSON object now.');
  }

  return {
    prompt: sections.join('\n'),
    images,
    hasTools,
  };
}

function extractFirstJsonObject(raw: string): string | null {
  const trimmed = raw.trim();
  // Only strip outer markdown code fences when the whole response is wrapped in ```.
  // Never match inner ```bash/```ts blocks embedded inside a valid JSON string!
  let candidate = trimmed;
  if (trimmed.startsWith('```')) {
    const outerFence = /^```(?:json)?\s*\n?([\s\S]*?)\n?```\s*$/i.exec(trimmed);
    if (outerFence) {
      candidate = outerFence[1].trim();
    }
  }

  const start = candidate.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return candidate.slice(start, i + 1);
      }
    }
  }
  return null;
}

function normalizeArgumentsJson(rawArgs: unknown): string {
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (!trimmed) return '{}';
    try {
      const parsed = JSON.parse(trimmed);
      return JSON.stringify(parsed && typeof parsed === 'object' ? parsed : {});
    } catch {
      return '{}';
    }
  }
  if (rawArgs && typeof rawArgs === 'object') {
    return JSON.stringify(rawArgs);
  }
  return '{}';
}

export function parseToolTurnOutput(rawOutput: string, hasTools: boolean): ParsedAgentTurn {
  if (!hasTools) {
    return {
      content: rawOutput.trim(),
      toolCalls: [],
    };
  }

  const jsonStr = extractFirstJsonObject(rawOutput);
  if (!jsonStr) {
    return {
      content: rawOutput.trim(),
      toolCalls: [],
    };
  }

  try {
    const parsed = JSON.parse(jsonStr) as {
      content?: unknown;
      tool_calls?: Array<{
        name?: unknown;
        arguments_json?: unknown;
        arguments?: unknown;
      }>;
    };

    const content = typeof parsed.content === 'string' ? parsed.content : '';
    const toolCalls = Array.isArray(parsed.tool_calls)
      ? parsed.tool_calls
          .filter((tc) => typeof tc?.name === 'string' && tc.name.trim().length > 0)
          .map((tc, idx) => ({
            id: `bridge_call_${Date.now()}_${idx}`,
            name: String(tc.name).trim(),
            argumentsJson: normalizeArgumentsJson(
              tc.arguments_json !== undefined ? tc.arguments_json : tc.arguments
            ),
          }))
      : [];

    return { content, toolCalls };
  } catch {
    return {
      content: rawOutput.trim(),
      toolCalls: [],
    };
  }
}

export function buildOpenAICompletionResponse(model: string, turn: ParsedAgentTurn) {
  const hasCalls = turn.toolCalls.length > 0;
  return {
    id: `chatcmpl_bridge_${Date.now()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: turn.content || null,
          ...(hasCalls
            ? {
                tool_calls: turn.toolCalls.map((tc) => ({
                  id: tc.id,
                  type: 'function',
                  function: {
                    name: tc.name,
                    arguments: tc.argumentsJson,
                  },
                })),
              }
            : {}),
        },
        finish_reason: hasCalls ? 'tool_calls' : 'stop',
      },
    ],
  };
}
