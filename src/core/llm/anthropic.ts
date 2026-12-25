import type { LLMMessage, LLMResponse, LLMToolCall, ProviderProfile } from '@/shared/types';
import {
  formatHttpError,
  iterateSSE,
  parseDataUrl,
  safeJsonParse,
  stripTrailingSlash,
  type LLMCallOptions,
  type LLMProviderAdapter,
} from './types';

function resolveAnthropicEndpoint(baseUrl: string): string {
  const clean = stripTrailingSlash(baseUrl);
  if (clean.endsWith('/v1/messages')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/messages`;
  return `${clean}/v1/messages`;
}

function toAnthropicPayloadMessages(
  messages: LLMMessage[],
  supportsVision: boolean
): { system: string; messages: Array<{ role: 'user' | 'assistant'; content: unknown[] }> } {
  const systemParts: string[] = [];
  const out: Array<{ role: 'user' | 'assistant'; content: unknown[] }> = [];

  const pushBlocks = (role: 'user' | 'assistant', blocks: unknown[]) => {
    if (blocks.length === 0) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === role) {
      prev.content.push(...blocks);
    } else {
      out.push({ role, content: [...blocks] });
    }
  };

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content.trim());
      continue;
    }

    if (msg.role === 'user') {
      const blocks: unknown[] = [];
      if (msg.imageDataUrl && supportsVision) {
        const parsed = parseDataUrl(msg.imageDataUrl);
        if (parsed) {
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: parsed.mimeType,
              data: parsed.base64,
            },
          });
        }
      }
      if (msg.content) {
        blocks.push({ type: 'text', text: msg.content });
      }
      pushBlocks('user', blocks);
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks: unknown[] = [];
      if (msg.content) {
        blocks.push({ type: 'text', text: msg.content });
      }
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          blocks.push({
            type: 'tool_use',
            id: tc.id,
            name: tc.name,
            input: tc.arguments ?? {},
          });
        }
      }
      pushBlocks('assistant', blocks);
      continue;
    }

    if (msg.role === 'tool') {
      pushBlocks('user', [
        {
          type: 'tool_result',
          tool_use_id: msg.toolCallId ?? 'unknown',
          content: msg.content,
        },
      ]);
    }
  }

  return {
    system: systemParts.join('\n\n'),
    messages: out,
  };
}

async function parseAnthropicSSE(
  body: ReadableStream<Uint8Array>,
  onTextDelta?: (delta: string, full: string) => void
): Promise<LLMResponse> {
  let content = '';
  let finishReason: string | undefined;
  let promptTokens: number | undefined;
  let completionTokens: number | undefined;

  const toolBlocks = new Map<number, { id: string; name: string; inputJson: string }>();

  for await (const evt of iterateSSE(body)) {
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(evt.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = String(payload.type ?? evt.event ?? '');

    if (type === 'message_start') {
      const message = payload.message as { usage?: { input_tokens?: number } } | undefined;
      if (message?.usage?.input_tokens !== undefined) {
        promptTokens = message.usage.input_tokens;
      }
    } else if (type === 'content_block_start') {
      const index = Number(payload.index ?? 0);
      const block = payload.content_block as
        | { type?: string; id?: string; name?: string }
        | undefined;
      if (block?.type === 'tool_use' && block.name) {
        toolBlocks.set(index, {
          id: block.id || `toolu_${Date.now()}_${index}`,
          name: block.name,
          inputJson: '',
        });
      }
    } else if (type === 'content_block_delta') {
      const index = Number(payload.index ?? 0);
      const delta = payload.delta as
        | { type?: string; text?: string; partial_json?: string }
        | undefined;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
        content += delta.text;
        onTextDelta?.(delta.text, content);
      } else if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const block = toolBlocks.get(index);
        if (block) block.inputJson += delta.partial_json;
      }
    } else if (type === 'message_delta') {
      const delta = payload.delta as { stop_reason?: string } | undefined;
      if (delta?.stop_reason) finishReason = delta.stop_reason;
      const usage = payload.usage as { output_tokens?: number } | undefined;
      if (usage?.output_tokens !== undefined) {
        completionTokens = usage.output_tokens;
      }
    }
  }

  const toolCalls: LLMToolCall[] = Array.from(toolBlocks.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, block]) => ({
      id: block.id,
      name: block.name,
      arguments: safeJsonParse(block.inputJson),
    }));

  return {
    content: content.trim(),
    toolCalls,
    finishReason,
    usage:
      promptTokens !== undefined || completionTokens !== undefined
        ? {
            promptTokens,
            completionTokens,
            totalTokens:
              promptTokens !== undefined && completionTokens !== undefined
                ? promptTokens + completionTokens
                : undefined,
          }
        : undefined,
  };
}

export const anthropicAdapter: LLMProviderAdapter = {
  async call(provider: ProviderProfile, options: LLMCallOptions): Promise<LLMResponse> {
    const endpoint = resolveAnthropicEndpoint(provider.baseUrl);
    const { system, messages } = toAnthropicPayloadMessages(
      options.messages,
      provider.supportsVision
    );

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': provider.apiKey.trim(),
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
      ...(provider.customHeaders ?? {}),
    };

    const wantStream = Boolean(options.onTextDelta);
    const body: Record<string, unknown> = {
      model: provider.model,
      max_tokens: options.maxTokens ?? provider.maxTokens ?? 4096,
      temperature: options.temperature ?? provider.temperature ?? 0.2,
      messages,
      ...(wantStream ? { stream: true } : {}),
    };

    if (system) {
      body.system = system;
    }

    if (options.tools && options.tools.length > 0) {
      body.tools = options.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }));
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!response.ok) {
      throw new Error(`Anthropic 接口调用失败 (${await formatHttpError(response)})`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (wantStream && contentType.includes('text/event-stream') && response.body) {
      return parseAnthropicSSE(response.body, options.onTextDelta);
    }

    const data = (await response.json()) as {
      content?: Array<
        | { type: 'text'; text?: string }
        | { type: 'tool_use'; id: string; name: string; input?: Record<string, unknown> }
      >;
      stop_reason?: string;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const textParts: string[] = [];
    const toolCalls: LLMToolCall[] = [];

    for (const block of data.content ?? []) {
      if (block.type === 'text' && block.text) {
        textParts.push(block.text);
      } else if (block.type === 'tool_use') {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: block.input ?? {},
        });
      }
    }

    const joined = textParts.join('\n').trim();
    if (joined && options.onTextDelta) {
      options.onTextDelta(joined, joined);
    }

    const promptTokens = data.usage?.input_tokens;
    const completionTokens = data.usage?.output_tokens;
    return {
      content: joined,
      toolCalls,
      finishReason: data.stop_reason,
      usage: data.usage
        ? {
            promptTokens,
            completionTokens,
            totalTokens:
              promptTokens !== undefined && completionTokens !== undefined
                ? promptTokens + completionTokens
                : undefined,
          }
        : undefined,
    };
  },
};
