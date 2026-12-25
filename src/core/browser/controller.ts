import type { ContentScriptAction, ContentScriptResponse } from '@/shared/messages';
import type { PageSnapshot } from '@/shared/types';

export async function getActiveTab(): Promise<chrome.tabs.Tab> {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const tab = tabs[0];
  if (!tab || tab.id === undefined) {
    throw new Error('未找到当前活动标签页，请先打开一个普通网页再试。');
  }
  return tab;
}

export async function injectContentScript(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-scripts/content.js'],
    });
  } catch (err) {
    throw new Error(
      `无法在当前页面注入交互脚本（可能是浏览器受限页面）：${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }
}

/**
 * Direct-first IPC: skips the redundant CS_PING round-trip on already-injected tabs,
 * cutting browser action latency in half. Falls back to injecting once on miss.
 */
export async function sendContentAction(
  tabId: number,
  action: ContentScriptAction
): Promise<ContentScriptResponse> {
  try {
    const res = (await chrome.tabs.sendMessage(tabId, action)) as
      | ContentScriptResponse
      | undefined;
    if (res) return res;
  } catch {
    // Content script not injected yet on this tab — inject and retry once
  }

  await injectContentScript(tabId);
  const res = (await chrome.tabs.sendMessage(tabId, action)) as
    | ContentScriptResponse
    | undefined;
  if (!res) {
    return { ok: false, error: '页面脚本未返回响应' };
  }
  return res;
}

export async function setPageOverlay(
  tabId: number,
  active: boolean,
  statusText?: string
): Promise<void> {
  try {
    await sendContentAction(tabId, {
      type: 'CS_SET_OVERLAY',
      active,
      statusText,
    });
  } catch {
    // Ignore on restricted pages or closed tabs
  }
}

export async function getPageSnapshot(
  tabId: number,
  highlight: boolean
): Promise<PageSnapshot> {
  const res = await sendContentAction(tabId, {
    type: 'CS_GET_SNAPSHOT',
    highlight,
  });
  if (!res.ok || !res.snapshot) {
    throw new Error(!res.ok ? res.error : '获取页面快照失败');
  }
  return res.snapshot;
}

export async function findAnySailTabGroup(windowId: number): Promise<number | null> {
  try {
    if (!chrome.tabGroups?.query) return null;
    const groups = await chrome.tabGroups.query({ windowId, title: 'AnySail' });
    return groups[0]?.id ?? null;
  } catch {
    return null;
  }
}

export async function ensureTabsInAgentGroup(
  tabIds: number[],
  existingGroupId: number | null
): Promise<number | null> {
  const uniqueIds = Array.from(new Set(tabIds.filter((id) => Number.isFinite(id))));
  if (uniqueIds.length === 0) return existingGroupId;

  try {
    const tabs = (
      await Promise.all(uniqueIds.map((id) => chrome.tabs.get(id).catch(() => null)))
    ).filter((t): t is chrome.tabs.Tab => t !== null && t.id !== undefined);

    if (tabs.length === 0) return existingGroupId;
    const windowId = tabs[0].windowId;
    let targetGroupId = existingGroupId;

    if (targetGroupId !== null && chrome.tabGroups?.get) {
      const grp = await chrome.tabGroups.get(targetGroupId).catch(() => null);
      if (!grp || grp.windowId !== windowId) {
        targetGroupId = null;
      }
    }

    if (targetGroupId === null) {
      targetGroupId = await findAnySailTabGroup(windowId);
    }

    const toGroup = tabs
      .filter((t) => targetGroupId === null || t.groupId !== targetGroupId)
      .map((t) => t.id!);

    if (toGroup.length === 0) {
      return targetGroupId;
    }

    let groupId: number;
    if (targetGroupId !== null) {
      try {
        groupId = await chrome.tabs.group({
          groupId: targetGroupId,
          tabIds: toGroup as [number, ...number[]],
        });
      } catch {
        groupId = await chrome.tabs.group({
          tabIds: toGroup as [number, ...number[]],
        });
      }
    } else {
      groupId = await chrome.tabs.group({
        tabIds: toGroup as [number, ...number[]],
      });
    }

    if (chrome.tabGroups?.update) {
      await chrome.tabGroups.update(groupId, {
        title: 'AnySail',
        color: 'blue',
      });
    }
    return groupId;
  } catch {
    return existingGroupId;
  }
}

export async function ensureTabInAgentGroup(
  tabId: number,
  existingGroupId: number | null
): Promise<number | null> {
  return ensureTabsInAgentGroup([tabId], existingGroupId);
}

export async function waitForTabLoad(tabId: number, timeoutMs = 10_000): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.status === 'complete') return;

  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve();
    }, timeoutMs);

    const onUpdated = (
      updatedTabId: number,
      changeInfo: chrome.tabs.TabChangeInfo
    ) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

/**
 * Smart settle after an in-page interaction (click / enter / key press):
 * Waits a brief SPA micro-settle (~90ms). Only waits for full tab load if the
 * interaction actually initiated a navigation (`status === 'loading'` or URL changed).
 */
export async function waitForActionSettle(
  tabId: number,
  beforeUrl: string | undefined,
  navTimeoutMs = 6000,
  microSettleMs = 90
): Promise<void> {
  await new Promise((r) => setTimeout(r, microSettleMs));
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  if (tab.status === 'loading' || (beforeUrl && tab.url && tab.url !== beforeUrl)) {
    await waitForTabLoad(tabId, navTimeoutMs);
  }
}

export async function captureTabScreenshot(windowId?: number): Promise<string | undefined> {
  try {
    if (windowId === undefined) return undefined;
    return await chrome.tabs.captureVisibleTab(windowId, {
      format: 'jpeg',
      quality: 65,
    });
  } catch {
    return undefined;
  }
}

/**
 * Computes per-URL launch delays (ms) for parallel multi-tab opening:
 * - Different hostnames start immediately at 0ms (full parallelism).
 * - Repeated URLs on the same hostname are staggered by 260–440ms each to
 *   avoid triggering same-origin burst rate limits (HTTP 429 / WAF challenges).
 */
export function computeSameDomainStaggerDelays(
  urls: string[],
  minGapMs = 260,
  maxGapMs = 440,
  randomFn: () => number = Math.random
): number[] {
  const hostCumulative = new Map<string, number>();
  return urls.map((rawUrl) => {
    let host = '';
    try {
      host = new URL(rawUrl).hostname.toLowerCase();
    } catch {
      return 0;
    }
    const prev = hostCumulative.get(host);
    if (prev === undefined) {
      hostCumulative.set(host, 0);
      return 0;
    }
    const span = Math.max(0, maxGapMs - minGapMs);
    const jitteredGap = Math.round(minGapMs + randomFn() * span);
    const nextDelay = prev + jitteredGap;
    hostCumulative.set(host, nextDelay);
    return nextDelay;
  });
}
