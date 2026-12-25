import { describe, expect, it } from 'vitest';
import { compactConversationMessages } from '@/core/agent/compactor';
import type { LLMMessage } from '@/shared/types';

describe('Lossless conversation compactor', () => {
  it('always preserves system prompt, original user goal, and assistant scratchpad while compacting old snapshots', () => {
    const bigSnapshot = (url: string, title: string) =>
      `已跳转至 ${url}\n\nUpdated Page State:\nURL: ${url}\nTitle: ${title}\nInteractive Elements:\n${'[1] <a> link\n'.repeat(120)}`;

    const messages: LLMMessage[] = [
      { role: 'system', content: 'System rules' },
      {
        role: 'user',
        content: `User Goal: 1. 打开 3 个仓库 2. 提取信息 3. 关闭多余标签\nCurrent Active Tab Snapshot:\nURL: https://example.com\nTitle: Start\n${'x'.repeat(2000)}`,
      },
      {
        role: 'assistant',
        content: '已记录 WXT: 10879 stars, MIT',
        toolCalls: [{ id: 'c1', name: 'open_tab', arguments: { url: 'https://github.com/wxt-dev/wxt' } }],
      },
      {
        role: 'tool',
        toolCallId: 'c1',
        toolName: 'open_tab',
        content: bigSnapshot('https://github.com/wxt-dev/wxt', 'wxt-dev/wxt'),
      },
      {
        role: 'assistant',
        content: '已记录 Plasmo: 13364 stars, MIT',
        toolCalls: [{ id: 'c2', name: 'open_tab', arguments: { url: 'https://github.com/PlasmoHQ/plasmo' } }],
      },
      {
        role: 'tool',
        toolCallId: 'c2',
        toolName: 'open_tab',
        content: bigSnapshot('https://github.com/PlasmoHQ/plasmo', 'PlasmoHQ/plasmo'),
      },
      {
        role: 'assistant',
        content: '继续查看 CRXJS',
        toolCalls: [
          { id: 'c3', name: 'open_tab', arguments: { url: 'https://github.com/crxjs/chrome-extension-tools' } },
          { id: 'c4', name: 'get_page_state', arguments: {} },
          { id: 'c5', name: 'list_tabs', arguments: {} },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'c3',
        toolName: 'open_tab',
        content: bigSnapshot('https://github.com/crxjs/chrome-extension-tools', 'crxjs'),
      },
      {
        role: 'tool',
        toolCallId: 'c4',
        toolName: 'get_page_state',
        content: bigSnapshot('https://wxt.dev', 'WXT Docs'),
      },
      {
        role: 'tool',
        toolCallId: 'c5',
        toolName: 'list_tabs',
        content: '[{"tab_id":1}]',
      },
    ];

    const compacted = compactConversationMessages(messages);

    // Same message count, nothing dropped!
    expect(compacted.length).toBe(messages.length);
    // Original User Goal intact!
    expect(compacted[1].content).toContain('1. 打开 3 个仓库 2. 提取信息 3. 关闭多余标签');
    expect(compacted[1].content).toContain('Initial page snapshot compacted');
    // Assistant scratchpad notes intact!
    expect(compacted[2].content).toContain('WXT: 10879 stars');
    expect(compacted[4].content).toContain('Plasmo: 13364 stars');
    // Older tool snapshot compacted cleanly to URL + Title summary!
    expect(compacted[3].content).toContain('Earlier page snapshot compacted');
    expect(compacted[3].content).toContain('https://github.com/wxt-dev/wxt');
    expect(compacted[3].content.length).toBeLessThan(300);
    // Latest 2 tool results remain verbatim, older tool outputs compacted!
    expect(compacted[7].content).toContain('Earlier page snapshot compacted');
    expect(compacted[8].content).toContain('[1] <a> link');
    expect(compacted[9].content).toBe('[{"tab_id":1}]');
  });
});
