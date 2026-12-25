import { describe, expect, it } from 'vitest';
import {
  buildOpenAICompletionResponse,
  extractImagesAndPrompt,
  parseToolTurnOutput,
  resolveBackendAndModel,
} from '../bridge/protocol';
import { isAllowedOrigin, isAuthorized } from '../bridge/server';

describe('Local CLI Bridge protocol', () => {
  it('routes codex and gemini model identifiers accurately', () => {
    expect(resolveBackendAndModel('codex/default')).toEqual({
      backend: 'codex',
      model: undefined,
    });
    expect(resolveBackendAndModel('codex/gpt-5.4')).toEqual({
      backend: 'codex',
      model: 'gpt-5.4',
    });
    expect(resolveBackendAndModel('gemini/default')).toEqual({
      backend: 'gemini',
      model: undefined,
    });
    expect(resolveBackendAndModel('gemini/gemini-2.5-pro')).toEqual({
      backend: 'gemini',
      model: 'gemini-2.5-pro',
    });
    expect(resolveBackendAndModel('gemini-2.5-flash')).toEqual({
      backend: 'gemini',
      model: 'gemini-2.5-flash',
    });
  });

  it('extracts base64 screenshots and formats tool definitions into prompt', () => {
    const { prompt, images, hasTools } = extractImagesAndPrompt({
      model: 'codex/default',
      messages: [
        { role: 'system', content: 'You are AnySail.' },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Click button 3' },
            {
              type: 'image_url',
              image_url: { url: 'data:image/jpeg;base64,AAAA' },
            },
          ],
        },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'click_element',
            description: 'Click element by id',
            parameters: {
              type: 'object',
              properties: { element_id: { type: 'integer' } },
            },
          },
        },
      ],
    });

    expect(hasTools).toBe(true);
    expect(images).toEqual([{ mimeType: 'image/jpeg', base64: 'AAAA' }]);
    expect(prompt).toContain('click_element');
    expect(prompt).toContain('Click button 3');
  });

  it('parses structured JSON tool calls even when wrapped in markdown fences', () => {
    const raw =
      '```json\n{"content":"正在点击按钮","tool_calls":[{"name":"click_element","arguments_json":"{\\"element_id\\":3}"}]}\n```';
    const turn = parseToolTurnOutput(raw, true);
    expect(turn.content).toBe('正在点击按钮');
    expect(turn.toolCalls).toHaveLength(1);
    expect(turn.toolCalls[0].name).toBe('click_element');
    expect(turn.toolCalls[0].argumentsJson).toBe('{"element_id":3}');

    const openaiPayload = buildOpenAICompletionResponse('codex/default', turn);
    expect(openaiPayload.choices[0].finish_reason).toBe('tool_calls');
    expect(openaiPayload.choices[0].message.tool_calls?.[0].function.name).toBe(
      'click_element'
    );
  });

  it('parses JSON tool calls when finish_task summary contains embedded markdown code fences', () => {
    const raw = JSON.stringify({
      content: '已完成调研并关闭多余标签页。',
      tool_calls: [
        { name: 'close_tabs', arguments_json: JSON.stringify({ tab_ids: [101, 102] }) },
        {
          name: 'finish_task',
          arguments_json: JSON.stringify({
            summary: '## 快速开始\n\n```bash\nnpx wxt@latest init\n```\n\n推荐 WXT。',
          }),
        },
      ],
    });
    const turn = parseToolTurnOutput(raw, true);
    expect(turn.toolCalls).toHaveLength(2);
    expect(turn.toolCalls[0].name).toBe('close_tabs');
    expect(turn.toolCalls[1].name).toBe('finish_task');
    expect(JSON.parse(turn.toolCalls[1].argumentsJson).summary).toContain(
      'npx wxt@latest init'
    );
  });

  it('enforces localhost extension origin and bearer token security', () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin('chrome-extension://abcdefghijklmnop')).toBe(true);
    expect(isAllowedOrigin('https://evil.example.com')).toBe(false);

    expect(isAuthorized('Bearer secret-123', 'secret-123')).toBe(true);
    expect(isAuthorized('Bearer wrong-123', 'secret-123')).toBe(false);
    expect(isAuthorized(undefined, 'secret-123')).toBe(false);
  });
});
