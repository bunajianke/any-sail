import { describe, expect, it } from 'vitest';
import {
  buildSnapshotFingerprint,
  MAX_NEW_TABS_PER_RUN,
  RunConvergenceGuard,
  sanitizeInterruptedMessages,
} from '@/core/agent/guard';
import { formatSnapshotForLLM } from '@/core/browser/tools';
import type { LLMMessage, PageSnapshot } from '@/shared/types';

function makeHeavyHomepageSnapshot(): PageSnapshot {
  const navCategories = [
    '手机',
    '数码',
    '家电',
    '服饰',
    '鞋靴',
    '美妆',
    '母婴',
    '家居',
    '运动',
    '图书',
    '乐器',
    '潮玩',
  ];
  const navElements = navCategories.map((label, idx) => ({
    id: idx + 1,
    tag: 'a',
    text: label,
    href: `https://www.goofish.com/cat/${idx + 1}?spm=a21ybx.home.nav.${idx}&utm_source=test`,
    inViewport: true,
    inNav: true,
    rect: { x: idx * 50, y: 10, width: 45, height: 24 },
  }));

  const keyNavLogin = {
    id: 20,
    tag: 'a',
    text: '登录',
    href: 'https://www.goofish.com/login',
    inViewport: true,
    inNav: true,
    rect: { x: 1100, y: 10, width: 50, height: 24 },
  };

  const searchInput = {
    id: 21,
    tag: 'input',
    type: 'text',
    text: '',
    placeholder: '搜索闲鱼宝贝',
    inViewport: true,
    rect: { x: 200, y: 60, width: 400, height: 36 },
  };

  const offscreenItems = Array.from({ length: 30 }, (_, i) => ({
    id: 30 + i,
    tag: 'a',
    text: `屏幕外商品 ${i + 1}`,
    href: `https://www.goofish.com/item/${i + 1}`,
    inViewport: false,
    rect: { x: 100, y: 1400 + i * 80, width: 200, height: 60 },
  }));

  const iframeLoginBtn = {
    id: 90,
    tag: 'div',
    text: '快速进入',
    inViewport: true,
    frameId: 7,
    frameOrigin: 'passport.goofish.com',
    frameLocalId: 1,
    rect: { x: 120, y: 180, width: 220, height: 44 },
  };

  return {
    url: 'https://www.goofish.com/',
    title: '闲鱼 - 闲置交易社区',
    scrollY: 0,
    scrollHeight: 4200,
    viewportHeight: 900,
    viewportWidth: 1280,
    textExcerpt: '全量长文本内容 '.repeat(600),
    viewportTextExcerpt: '可视区核心内容 DDR5 内存条 热门搜索 '.repeat(80),
    elements: [...navElements, keyNavLogin, searchInput, ...offscreenItems, iframeLoginBtn],
    iframes: [
      {
        frameId: 7,
        url: 'https://passport.goofish.com/mini_login.htm',
        origin: 'passport.goofish.com',
        title: '扫码登录',
        textExcerpt: '打开闲鱼 App 扫一扫登录 或点击 快速进入',
        elementIds: [90],
      },
    ],
    redactedCount: 0,
    capturedAt: Date.now(),
  };
}

describe('Compact page state formatting & cross-origin iframe surfacing', () => {
  it('folds repetitive nav links, omits offscreen elements, truncates text, and prioritizes cross-origin iframe modals by default', () => {
    const snap = makeHeavyHomepageSnapshot();
    const compact = formatSnapshotForLLM(snap);

    // Cross-origin iframe modal & "快速进入" button must be surfaced prominently
    expect(compact).toContain('Cross-Origin Iframes');
    expect(compact).toContain('passport.goofish.com');
    expect(compact).toContain('[90] <div> "快速进入"');

    // Key nav action ("登录") and search input are preserved
    expect(compact).toContain('[20] <a> "登录"');
    expect(compact).toContain('[21] <input>');

    // Repetitive category nav links are folded (first 3 kept, remaining 9 folded)
    expect(compact).toContain('repetitive nav/category links folded');
    expect(compact).not.toContain('[12] <a> "潮玩"');
    // Tracking params stripped from href in compact mode
    expect(compact).not.toContain('spm=a21ybx');
    expect(compact).not.toContain('utm_source=test');

    // Offscreen items omitted in compact mode
    expect(compact).not.toContain('屏幕外商品 1');
    expect(compact).toContain('30 offscreen elements');

    // Compact output is significantly smaller than full output
    const full = formatSnapshotForLLM(snap, { full: true });
    expect(compact.length).toBeLessThan(full.length * 0.45);
    expect(full).toContain('[12] <a> "潮玩"');
    expect(full).toContain('屏幕外商品 1');
  });
});

describe('Autonomous convergence guard & new-tab budget', () => {
  it('stops after 2 consecutive failures of the same action', () => {
    const guard = new RunConvergenceGuard(8, 2);
    expect(guard.recordFailure('click_element', '找不到元素').shouldStop).toBe(false);
    const second = guard.recordFailure('click_element', '找不到元素');
    expect(second.shouldStop).toBe(true);
    expect(second.message).toContain('click_element');
    expect(second.message).toContain('2 次');
  });

  it('warns on 2nd no-op click and stops on 3rd identical no-op click', () => {
    const guard = new RunConvergenceGuard(8, 2);
    const fp = 'https://www.goofish.com/search|0|40|0|价格排序';
    expect(guard.recordSuccess('click_element', '{"element_id":9}', fp, fp).shouldStop).toBe(false);
    const second = guard.recordSuccess('click_element', '{"element_id":9}', fp, fp);
    expect(second.shouldStop).toBe(false);
    expect(second.shouldWarnStrategySwitch).toBe(true);
    const third = guard.recordSuccess('click_element', '{"element_id":9}', fp, fp);
    expect(third.shouldStop).toBe(true);
  });

  it('enforces max new tabs per run and blocks reopening identical URLs', () => {
    const guard = new RunConvergenceGuard(MAX_NEW_TABS_PER_RUN, 2);
    expect(guard.checkCanOpenTabs(['https://www.goofish.com/s?q=ddr5']).ok).toBe(true);
    guard.recordTabsOpened(['https://www.goofish.com/s?q=ddr5']);

    // Reopening the exact same URL is blocked immediately
    const dup = guard.checkCanOpenTabs(['https://www.goofish.com/s?q=ddr5']);
    expect(dup.ok).toBe(false);

    // Fill up to MAX_NEW_TABS_PER_RUN (8)
    for (let i = 2; i <= MAX_NEW_TABS_PER_RUN; i++) {
      const url = `https://example.com/p/${i}`;
      expect(guard.checkCanOpenTabs([url]).ok).toBe(true);
      guard.recordTabsOpened([url]);
    }
    const over = guard.checkCanOpenTabs(['https://example.com/p/999']);
    expect(over.ok).toBe(false);
  });

  it('produces stable snapshot fingerprints for no-op detection', () => {
    const snap = makeHeavyHomepageSnapshot();
    const fp1 = buildSnapshotFingerprint(snap);
    const fp2 = buildSnapshotFingerprint({ ...snap, scrollY: 500 });
    expect(fp1).not.toBe(fp2);
  });
});

describe('Pause & resume conversation context sanitization', () => {
  it('fills missing tool responses for interrupted assistant toolCalls without dropping prior history', () => {
    const history: LLMMessage[] = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '查闲鱼 DDR5 内存条价格' },
      {
        role: 'assistant',
        content: '我先搜索并点价格排序',
        toolCalls: [
          { id: 'tc_1', name: 'type_text', arguments: { element_id: 21, text: 'DDR5' } },
          { id: 'tc_2', name: 'click_element', arguments: { element_id: 25 } },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'tc_1',
        toolName: 'type_text',
        content: 'ok',
      },
      // Task paused before tc_2 produced a tool response!
    ];

    const repaired = sanitizeInterruptedMessages(history, '用户按 Esc 暂停');
    expect(repaired).toHaveLength(5);
    expect(repaired[4]).toMatchObject({
      role: 'tool',
      toolCallId: 'tc_2',
      toolName: 'click_element',
    });
    expect(repaired[4].content).toContain('用户按 Esc 暂停');
    // Original user goal and completed tool result remain intact
    expect(repaired[1].content).toBe('查闲鱼 DDR5 内存条价格');
    expect(repaired[3].toolCallId).toBe('tc_1');
  });
});
