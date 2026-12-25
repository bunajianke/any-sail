import { afterEach, describe, expect, it, vi } from 'vitest';
import { callLLM } from '@/core/llm';
import type { ProviderProfile, ToolDefinition } from '@/shared/types';

const sampleTools: ToolDefinition[] = [
  {
    name: 'click_element',
    description: 'Click an element',
    parameters: {
      type: 'object',
      properties: { element_id: { type: 'integer' } },
      required: ['element_id'],
    },
  },
];

describe('Multi-AI LLM provider adapters', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses OpenAI-compatible tool calls and usage', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '我将点击搜索按钮',
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'click_element',
                      arguments: '{"element_id": 7}',
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
        }),
        { status: 200 }
      )
    );

    const provider: ProviderProfile = {
      id: 'p1',
      name: 'DeepSeek',
      protocol: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      supportsVision: false,
    };

    const res = await callLLM(provider, {
      messages: [{ role: 'user', content: '点击搜索' }],
      tools: sampleTools,
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(res.content).toBe('我将点击搜索按钮');
    expect(res.toolCalls).toEqual([
      { id: 'call_1', name: 'click_element', arguments: { element_id: 7 } },
    ]);
    expect(res.usage?.totalTokens).toBe(125);
  });

  it('parses Anthropic native Messages API tool_use blocks', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          content: [
            { type: 'text', text: '准备点击元素' },
            {
              type: 'tool_use',
              id: 'toolu_123',
              name: 'click_element',
              input: { element_id: 3 },
            },
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 80, output_tokens: 20 },
        }),
        { status: 200 }
      )
    );

    const provider: ProviderProfile = {
      id: 'p2',
      name: 'Claude',
      protocol: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-4-20250514',
      supportsVision: true,
    };

    const res = await callLLM(provider, {
      messages: [
        { role: 'system', content: 'Be helpful' },
        { role: 'user', content: 'Click 3' },
      ],
      tools: sampleTools,
    });

    expect(res.content).toBe('准备点击元素');
    expect(res.toolCalls).toEqual([
      { id: 'toolu_123', name: 'click_element', arguments: { element_id: 3 } },
    ]);
    expect(res.usage?.totalTokens).toBe(100);
  });

  it('parses Gemini native functionCall responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: 'STOP',
              content: {
                parts: [
                  { text: '即将点击' },
                  { functionCall: { name: 'click_element', args: { element_id: 9 } } },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 50,
            candidatesTokenCount: 15,
            totalTokenCount: 65,
          },
        }),
        { status: 200 }
      )
    );

    const provider: ProviderProfile = {
      id: 'p3',
      name: 'Gemini',
      protocol: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-test',
      model: 'gemini-2.5-flash',
      supportsVision: true,
    };

    const res = await callLLM(provider, {
      messages: [{ role: 'user', content: 'Click 9' }],
      tools: sampleTools,
    });

    expect(res.content).toBe('即将点击');
    expect(res.toolCalls[0].name).toBe('click_element');
    expect(res.toolCalls[0].arguments).toEqual({ element_id: 9 });
    expect(res.usage?.totalTokens).toBe(65);
  });

  it('streams OpenAI SSE text deltas and incremental tool_calls', async () => {
    const ssePayload = [
      'data: {"choices":[{"delta":{"content":"你好，"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"马上点击"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_s1","function":{"name":"click_","arguments":"{\\"element"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"element","arguments":"_id\\":12}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      'data: [DONE]\n\n',
    ].join('');

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(ssePayload));
        controller.close();
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    );

    const deltas: string[] = [];
    const provider: ProviderProfile = {
      id: 'p_stream_1',
      name: 'OpenAI',
      protocol: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4.1-mini',
      supportsVision: true,
    };

    const res = await callLLM(provider, {
      messages: [{ role: 'user', content: 'Click 12' }],
      tools: sampleTools,
      onTextDelta: (d) => deltas.push(d),
    });

    expect(deltas).toEqual(['你好，', '马上点击']);
    expect(res.content).toBe('你好，马上点击');
    expect(res.toolCalls).toEqual([
      { id: 'call_s1', name: 'click_element', arguments: { element_id: 12 } },
    ]);
  });

  it('streams Anthropic SSE text_delta and tool_use input_json_delta', async () => {
    const ssePayload = [
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":40}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"正在"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"处理"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_s2","name":"click_element"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"element_id\\":4}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":18}}\n\n',
    ].join('');

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(ssePayload));
        controller.close();
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    );

    const deltas: string[] = [];
    const res = await callLLM(
      {
        id: 'p_stream_2',
        name: 'Claude',
        protocol: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-test',
        model: 'claude-sonnet-4-20250514',
        supportsVision: true,
      },
      {
        messages: [{ role: 'user', content: 'Click 4' }],
        tools: sampleTools,
        onTextDelta: (d) => deltas.push(d),
      }
    );

    expect(deltas).toEqual(['正在', '处理']);
    expect(res.content).toBe('正在处理');
    expect(res.toolCalls).toEqual([
      { id: 'toolu_s2', name: 'click_element', arguments: { element_id: 4 } },
    ]);
    expect(res.usage?.totalTokens).toBe(58);
  });

  it('streams Gemini SSE chunks with text and functionCall', async () => {
    const ssePayload = [
      'data: {"candidates":[{"content":{"parts":[{"text":"好的，"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"立即操作"},{"functionCall":{"name":"click_element","args":{"element_id":6}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":20,"candidatesTokenCount":10,"totalTokenCount":30}}\n\n',
    ].join('');

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(ssePayload));
        controller.close();
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    );

    const deltas: string[] = [];
    const res = await callLLM(
      {
        id: 'p_stream_3',
        name: 'Gemini',
        protocol: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'AIza-test',
        model: 'gemini-2.5-flash',
        supportsVision: true,
      },
      {
        messages: [{ role: 'user', content: 'Click 6' }],
        tools: sampleTools,
        onTextDelta: (d) => deltas.push(d),
      }
    );

    expect(deltas).toEqual(['好的，', '立即操作']);
    expect(res.content).toBe('好的，立即操作');
    expect(res.toolCalls[0].arguments).toEqual({ element_id: 6 });
    expect(res.usage?.totalTokens).toBe(30);
  });
});
