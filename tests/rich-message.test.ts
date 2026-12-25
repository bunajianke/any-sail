import { describe, expect, it } from 'vitest';
import { parseInlineTokens, parseTableAt } from '@/ui/RichMessage';

describe('RichMessage inline markdown and link parsing', () => {
  it('parses markdown links cleanly', () => {
    const tokens = parseInlineTokens(
      '1. [OpenAI Skydive 原理](https://www.bilibili.com/video/BV1fNmQz2EZh/) | 2.2万播放'
    );
    expect(tokens).toEqual([
      { type: 'text', text: '1. ' },
      {
        type: 'link',
        label: 'OpenAI Skydive 原理',
        url: 'https://www.bilibili.com/video/BV1fNmQz2EZh/',
      },
      { type: 'text', text: ' | 2.2万播放' },
    ]);
  });

  it('parses bare URLs and strips trailing Chinese/English punctuation', () => {
    const tokens = parseInlineTokens(
      '详情见（https://example.com/a?x=1）。另见 https://openai.com/skydive，谢谢！'
    );
    expect(tokens).toEqual([
      { type: 'text', text: '详情见（' },
      { type: 'link', label: 'https://example.com/a?x=1', url: 'https://example.com/a?x=1' },
      { type: 'text', text: '）。另见 ' },
      { type: 'link', label: 'https://openai.com/skydive', url: 'https://openai.com/skydive' },
      { type: 'text', text: '，谢谢！' },
    ]);
  });

  it('parses bold and inline code alongside links', () => {
    const tokens = parseInlineTokens('推荐 **第一条**，使用 `click_element` 点击');
    expect(tokens).toEqual([
      { type: 'text', text: '推荐 ' },
      { type: 'bold', text: '第一条' },
      { type: 'text', text: '，使用 ' },
      { type: 'code', text: 'click_element' },
      { type: 'text', text: ' 点击' },
    ]);
  });

  it('ignores javascript: pseudo-links safely', () => {
    const tokens = parseInlineTokens('[bad](javascript:alert(1))');
    expect(tokens.some((t) => t.type === 'link')).toBe(false);
  });

  it('parses bold-wrapped markdown links as clickable bold links', () => {
    const tokens = parseInlineTokens(
      '**[WXT 官方文档 · Side Panel](https://wxt.dev/guide/essentials/entrypoints.html#side-panel)**'
    );
    expect(tokens).toEqual([
      {
        type: 'link',
        label: 'WXT 官方文档 · Side Panel',
        url: 'https://wxt.dev/guide/essentials/entrypoints.html#side-panel',
        bold: true,
      },
    ]);
  });

  it('parses GFM markdown tables with alignments and rows', () => {
    const lines = [
      '| 排名 | 框架 | 风险 |',
      '| :---: | :--- | ---: |',
      '| 1 | Plasmo | 高 |',
      '| 2 | WXT | 低 |',
      '',
      '总结文本',
    ];
    const parsed = parseTableAt(lines, 0);
    expect(parsed).not.toBeNull();
    expect(parsed?.table.headers).toEqual(['排名', '框架', '风险']);
    expect(parsed?.table.alignments).toEqual(['center', 'left', 'right']);
    expect(parsed?.table.rows).toEqual([
      ['1', 'Plasmo', '高'],
      ['2', 'WXT', '低'],
    ]);
    expect(parsed?.nextIndex).toBe(4);
  });
});
