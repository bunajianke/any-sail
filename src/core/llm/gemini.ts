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
  parseDataUrl,
  stripTrailingSlash,
  type LLMCallOptions,
  type LLMProviderAdapter,
} from './types';

function resolveGeminiEndpoint(baseUrl: string, model: string, stream: boolean): string {
  const clean = stripTrailingSlash(baseUrl);
  const normalizedModel = model.startsWith('models/') ? model : `models/${model}`;
  if (clean.endsWith(':generateContent') || clean.includes(':streamGenerateContent')) {
    return clean;
  }
  return stream
    ? `${clean}/${normalizedModel}:streamGenerateContent?alt=sse`
    : `${clean}/${normalizedModel}:generateContent`;
}

function toGeminiContents(
  messages: LLMMessage[],
  supportsVision: boolean
): {
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: 'user' | 'model'; parts: unknown[] }>;
} {
  const systemTexts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [];

  const pushParts = (role: 'user' | 'model', parts: unknown[]) => {
    if (parts.length === 0) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      contents.push({ role, parts: [...parts] });
    }
  };

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemTexts.push(msg.content.trim());
      continue;
    }

    if (msg.role === 'user') {
      const parts: unknown[] = [];
      if (msg.content) parts.push({ text: msg.content });
      if (msg.imageDataUrl && supportsVision) {
        const parsed = parseDataUrl(msg.imageDataUrl);
        if (parsed) {
          parts.push({
            inlineData: {
              mimeType: parsed.mimeType,
              data: parsed.base64,
            },
          });
        }
      }
      pushParts('user', parts);
      continue;
    }

    if (msg.role === 'assistant') {
      const parts: unknown[] = [];
      if (msg.content) parts.push({ text: msg.content });
      if (msg.toolCalls) {
        for (const tc of msg.toolCalls) {
          parts.push({
            functionCall: {
              name: tc.name,
              args: tc.arguments ?? {},
            },
          });
        }
      }
      pushParts('model', parts);
      continue;
    }

    if (msg.role === 'tool') {
      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(msg.content);
        responseObj =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { result: msg.content };
      } catch {
        responseObj = { result: msg.content };
      }
      pushParts('user', [
        {
          functionResponse: {
            name: msg.toolName ?? 'tool_response',
            response: responseObj,
          },
        },
      ]);
    }
  }

  return {
    systemInstruction:
      systemTexts.length > 0 ? { parts: [{ text: systemTexts.join('\n\n') }] } : undefined,
    contents,
  };
}

interface GeminiCandidateChunk {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{
        text?: string;
        functionCall?: { name: string; args?: Record<string, unknown> };
      }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}

async function parseGeminiSSE(
  body: ReadableStream<Uint8Array>,
  onTextDelta?: (delta: string, full: string) => void
): Promise<LLMResponse> {
  let content = '';
  let finishReason: string | undefined;
  let usage: LLMTokenUsage | undefined;
  const toolCalls: LLMToolCall[] = [];

  for await (const evt of iterateSSE(body)) {
    let chunk: GeminiCandidateChunk;
    try {
      chunk = JSON.parse(evt.data) as GeminiCandidateChunk;
    } catch {
      continue;
    }

    if (chunk.usageMetadata) {
      usage = {
        promptTokens: chunk.usageMetadata.promptTokenCount,
        completionTokens: chunk.usageMetadata.candidatesTokenCount,
        totalTokens: chunk.usageMetadata.totalTokenCount,
      };
    }

    const candidate = chunk.candidates?.[0];
    if (!candidate) continue;
    if (candidate.finishReason) finishReason = candidate.finishReason;

    for (const part of candidate.content?.parts ?? []) {
      if (part.text) {
        content += part.text;
        onTextDelta?.(part.text, content);
      }
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${Date.now()}_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        });
      }
    }
  }

  return {
    content: content.trim(),
    toolCalls,
    finishReason,
    usage,
  };
}

export const geminiAdapter: LLMProviderAdapter = {
  async call(provider: ProviderProfile, options: LLMCallOptions): Promise<LLMResponse> {
    const wantStream = Boolean(options.onTextDelta);
    const endpoint = resolveGeminiEndpoint(provider.baseUrl, provider.model, wantStream);
    const { systemInstruction, contents } = toGeminiContents(
      options.messages,
      provider.supportsVision
    );

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-goog-api-key': provider.apiKey.trim(),
      ...(provider.customHeaders ?? {}),
    };

    const body: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: options.temperature ?? provider.temperature ?? 0.2,
        ...(options.maxTokens ?? provider.maxTokens
          ? { maxOutputTokens: options.maxTokens ?? provider.maxTokens }
          : {}),
      },
    };

    if (systemInstruction) {
      body.systemInstruction = systemInstruction;
    }

    if (options.tools && options.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: options.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ];
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!response.ok) {
      throw new Error(`Gemini 接口调用失败 (${await formatHttpError(response)})`);
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (wantStream && contentType.includes('text/event-stream') && response.body) {
      return parseGeminiSSE(response.body, options.onTextDelta);
    }

    const data = (await response.json()) as GeminiCandidateChunk;
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const textParts: string[] = [];
    const toolCalls: LLMToolCall[] = [];

    parts.forEach((part, idx) => {
      if (part.text) textParts.push(part.text);
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${Date.now()}_${idx}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        });
      }
    });

    const joined = textParts.join('\n').trim();
    if (joined && options.onTextDelta) {
      options.onTextDelta(joined, joined);
    }

    return {
      content: joined,
      toolCalls,
      finishReason: candidate?.finishReason,
      usage: data.usageMetadata
        ? {
            promptTokens: data.usageMetadata.promptTokenCount,
            completionTokens: data.usageMetadata.candidatesTokenCount,
            totalTokens: data.usageMetadata.totalTokenCount,
          }
        : undefined,
    };
  },
};
