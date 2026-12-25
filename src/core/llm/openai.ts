import type {
  LLMMessage,
  LLMResponse,
  LLMTokenUsage,
  LLMToolCall,
  ProviderProfile,
} from '@/shared/types';
import {
  formatHttpError,
  iterateSSE,
  safeJsonParse,
  stripTrailingSlash,
  type LLMCallOptions,
  type LLMProviderAdapter,
} from './types';

function resolveChatEndpoint(baseUrl: string): string {
  const clean = stripTrailingSlash(baseUrl);
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

function toOpenAIMessages(messages: LLMMessage[], supportsVision: boolean): unknown[] {
  return messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId ?? 'call_unknown',
        content: msg.content,
      };
    }

    if (msg.role === 'assistant') {
      const payload: Record<string, unknown> = {
        role: 'assistant',
        content: msg.content || null,
      };
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        payload.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        }));
      }
      return payload;
    }

    if (msg.role === 'user' && msg.imageDataUrl && supportsVision) {
      return {
        role: 'user',
        content: [
          { type: 'text', text: msg.content },
          { type: 'image_url', image_url: { url: msg.imageDataUrl, detail: 'auto' } },
        ],
      };
    }

    return {
      role: msg.role,
      content: msg.content,
    };
  });
}

async function parseOpenAISSE(
  body: ReadableStream<Uint8Array>,
  onTextDelta?: (delta: string, full: string) => void
): Promise<LLMResponse> {
  let content = '';
  let finishReason: string | undefined;
  let usage: LLMTokenUsage | undefined;

  const toolAccum = new Map<number, { id: string; name: string; args: string }>();

  for await (const evt of iterateSSE(body)) {
    if (evt.data === '[DONE]') break;
    let chunk: {
      error?: { message?: string };
      choices?: Array<{
        finish_reason?: string | null;
        delta?: {
          content?: string | null;
          tool_calls?: Array<{
            index?: number;
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    try {
      chunk = JSON.parse(evt.data);
    } catch {
      continue;
    }

    if (chunk.error?.message) {
      throw new Error(chunk.error.message);
    }

    if (chunk.usage) {
      usage = {
        promptTokens: chunk.usage.prompt_tokens,
        completionTokens: chunk.usage.completion_tokens,
        totalTokens: chunk.usage.total_tokens,
      };
    }

    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const delta = choice.delta;
    if (!delta) continue;

    if (typeof delta.content === 'string' && delta.content.length > 0) {
      content += delta.content;
      onTextDelta?.(delta.content, content);
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        const entry = toolAccum.get(idx) ?? {
          id: tc.id || `call_${Date.now()}_${idx}`,
          name: '',
          args: '',
        };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name += tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        toolAccum.set(idx, entry);
      }
    }
  }

  const toolCalls: LLMToolCall[] = Array.from(toolAccum.entries())
    .sort((a, b) => a[0] - b[0])
    .filter(([, entry]) => entry.name.trim().length > 0)
    .map(([, entry]) => ({
      id: entry.id,
      name: entry.name.trim(),
      arguments: safeJsonParse(entry.args),
    }));

  return {
    content: content.trim(),
    toolCalls,
    finishReason,
    usage,
  };
}

export const openaiCompatibleAdapter: LLMProviderAdapter = {
  async call(provider: ProviderProfile, options: LLMCallOptions): Promise<LLMResponse> {
    const endpoint = resolveChatEndpoint(provider.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(provider.customHeaders ?? {}),
    };
    if (provider.apiKey.trim()) {
      headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
    }

    const wantStream = Boolean(options.onTextDelta);
    const body: Record<string, unknown> = {
      model: provider.model,
      messages: toOpenAIMessages(options.messages, provider.supportsVision),
      temperature: options.temperature ?? provider.temperature ?? 0.2,
      ...(wantStream ? { stream: true } : {}),
    };

    if (options.maxTokens ?? provider.maxTokens) {
      body.max_tokens = options.maxTokens ?? provider.maxTokens;
    }

    if (provider.reasoningEffort) {
      const lowerModel = provider.model.toLowerCase();
      const isLocalBridge =
        provider.baseUrl.includes('127.0.0.1:4319') ||
        provider.baseUrl.includes('localhost:4319');
      const isReasoningModel =
        isLocalBridge ||
        lowerModel.startsWith('codex/') ||
        /^(o1|o3|o4|gpt-5|gpt-6)/.test(lowerModel);
      if (isReasoningModel) {
        body.reasoning_effort = provider.reasoningEffort;
      }
    }

    if (options.tools && options.tools.length > 0) {
      body.tools = options.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
      body.tool_choice = 'auto';
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!response.ok) {
      throw new Error(`OpenAI 兼容接口调用失败 (${await formatHttpError(response)})`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (wantStream && contentType.includes('text/event-stream') && response.body) {
      return parseOpenAISSE(response.body, options.onTextDelta);
    }

    const data = (await response.json()) as {
      choices?: Array<{
        finish_reason?: string;
        message?: {
          content?: string | Array<{ type?: string; text?: string }> | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    const choice = data.choices?.[0];
    if (!choice?.message) {
      throw new Error('模型返回结果为空（缺少 choices[0].message）');
    }

    let content = '';
    if (typeof choice.message.content === 'string') {
      content = choice.message.content;
    } else if (Array.isArray(choice.message.content)) {
      content = choice.message.content
        .map((part) => (typeof part.text === 'string' ? part.text : ''))
        .join('\n');
    }

    if (content && options.onTextDelta) {
      options.onTextDelta(content, content);
    }

    const toolCalls: LLMToolCall[] = (choice.message.tool_calls ?? [])
      .filter((tc) => Boolean(tc.function?.name))
      .map((tc, idx) => ({
        id: tc.id || `call_${Date.now()}_${idx}`,
        name: tc.function!.name!,
        arguments: safeJsonParse(tc.function?.arguments ?? '{}'),
      }));

    return {
      content: content.trim(),
      toolCalls,
      finishReason: choice.finish_reason,
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined,
    };
  },
};
