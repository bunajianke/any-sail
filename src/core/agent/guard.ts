import type { LLMMessage, PageSnapshot } from '@/shared/types';

export const MAX_NEW_TABS_PER_RUN = 8;
export const CONSECUTIVE_FAILURE_LIMIT = 2;

export function normalizeUrlForDedup(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    u.hash = '';
    const path = u.pathname.replace(/\/+$/, '') || '/';
    return `${u.origin.toLowerCase()}${path}${u.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function buildSnapshotFingerprint(snapshot: PageSnapshot | null): string {
  if (!snapshot) return '';
  const textHead = (snapshot.viewportTextExcerpt || snapshot.textExcerpt || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  const iframeCount = snapshot.iframes?.length ?? 0;
  return `${snapshot.url}|${snapshot.scrollY}|${snapshot.elements.length}|${iframeCount}|${textHead}`;
}

/**
 * Ensures conversation history has no dangling assistant `toolCalls` without
 * matching `role: 'tool'` responses (which happens when a task is paused/stopped
 * mid-tool-execution and would otherwise cause LLM API HTTP 400 errors or lost context).
 */
export function sanitizeInterruptedMessages(
  messages: LLMMessage[],
  reason = '任务在执行该操作时已暂停，未完成执行'
): LLMMessage[] {
  const result: LLMMessage[] = [];
  let i = 0;
  while (i < messages.length) {
    const msg = messages[i];
    result.push(msg);

    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      const answeredIds = new Set<string>();
      let j = i + 1;
      while (j < messages.length && messages[j].role === 'tool') {
        if (messages[j].toolCallId) answeredIds.add(messages[j].toolCallId!);
        result.push(messages[j]);
        j += 1;
      }

      for (const tc of msg.toolCalls) {
        if (!answeredIds.has(tc.id)) {
          result.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({
              ok: false,
              interrupted: true,
              reason,
            }),
          });
        }
      }
      i = j;
      continue;
    }

    i += 1;
  }
  return result;
}

export interface ConvergenceDecision {
  shouldStop: boolean;
  shouldWarnStrategySwitch?: boolean;
  message?: string;
}

const NOOP_TRACKED_TOOLS = new Set([
  'click_element',
  'click_at',
  'select_option',
]);

/**
 * Prevents autonomous browser agents from getting stuck in infinite retry or
 * runaway tab-opening loops (e.g., repeatedly failing a sort/filter click and
 * opening new tabs over and over).
 */
export class RunConvergenceGuard {
  private openedTabsCount = 0;
  private openedUrls = new Set<string>();
  private lastFailedTool: string | null = null;
  private consecutiveFailedCount = 0;
  private lastNoOpKey: string | null = null;
  private consecutiveNoOpCount = 0;

  constructor(
    public readonly maxNewTabs = MAX_NEW_TABS_PER_RUN,
    public readonly maxConsecutiveFailures = CONSECUTIVE_FAILURE_LIMIT
  ) {}

  reset() {
    this.openedTabsCount = 0;
    this.openedUrls.clear();
    this.lastFailedTool = null;
    this.consecutiveFailedCount = 0;
    this.lastNoOpKey = null;
    this.consecutiveNoOpCount = 0;
  }

  getOpenedTabsCount(): number {
    return this.openedTabsCount;
  }

  checkCanOpenTabs(urls: string[]): { ok: true } | { ok: false; error: string } {
    if (this.openedTabsCount >= this.maxNewTabs) {
      return {
        ok: false,
        error: `已达到单次任务新建标签页上限（${this.maxNewTabs} 个），禁止继续开新标签页。请直接复用已有标签页（switch_tab）或向用户汇报当前进度。`,
      };
    }

    if (this.openedTabsCount + urls.length > this.maxNewTabs) {
      const remaining = this.maxNewTabs - this.openedTabsCount;
      return {
        ok: false,
        error: `本次尝试新建 ${urls.length} 个标签页，超过剩余配额（剩余 ${remaining} / 上限 ${this.maxNewTabs}）。请减少打开数量或复用已有标签页。`,
      };
    }

    for (const u of urls) {
      const norm = normalizeUrlForDedup(u);
      if (this.openedUrls.has(norm)) {
        return {
          ok: false,
          error: `页面 ${u} 已在本轮任务中打开过，禁止重复新建标签页重试。请使用 switch_tab 切回已有标签页，或换一种操作策略。`,
        };
      }
    }

    return { ok: true };
  }

  recordTabsOpened(urls: string[]) {
    this.openedTabsCount += urls.length;
    for (const u of urls) {
      this.openedUrls.add(normalizeUrlForDedup(u));
    }
  }

  recordFailure(toolName: string, detail: string): ConvergenceDecision {
    if (this.lastFailedTool === toolName) {
      this.consecutiveFailedCount += 1;
    } else {
      this.lastFailedTool = toolName;
      this.consecutiveFailedCount = 1;
    }
    this.lastNoOpKey = null;
    this.consecutiveNoOpCount = 0;

    if (this.consecutiveFailedCount >= this.maxConsecutiveFailures) {
      return {
        shouldStop: true,
        message: `同类操作「${toolName}」已连续失败 ${this.consecutiveFailedCount} 次（最近原因：${detail.slice(0, 140)}），已自动暂停避免死循环。你可以手动处理或给出更明确的提示后点击「继续执行」。`,
      };
    }

    return { shouldStop: false };
  }

  recordSuccess(
    toolName: string,
    actionSignature: string,
    beforeFingerprint: string,
    afterFingerprint: string
  ): ConvergenceDecision {
    this.lastFailedTool = null;
    this.consecutiveFailedCount = 0;

    if (
      NOOP_TRACKED_TOOLS.has(toolName) &&
      beforeFingerprint &&
      afterFingerprint &&
      beforeFingerprint === afterFingerprint
    ) {
      const key = `${toolName}:${actionSignature}`;
      if (this.lastNoOpKey === key) {
        this.consecutiveNoOpCount += 1;
      } else {
        this.lastNoOpKey = key;
        this.consecutiveNoOpCount = 1;
      }

      if (this.consecutiveNoOpCount >= this.maxConsecutiveFailures + 1) {
        return {
          shouldStop: true,
          message: `操作「${toolName}」连续 ${this.consecutiveNoOpCount} 次未引起页面变化，已自动暂停。请手动操作或提示新的查找方式后点击「继续执行」。`,
        };
      }
      if (this.consecutiveNoOpCount >= this.maxConsecutiveFailures) {
        return {
          shouldStop: false,
          shouldWarnStrategySwitch: true,
          message: `警告：你连续 ${this.consecutiveNoOpCount} 次执行相同的「${toolName}」但页面内容与位置没有任何变化。禁止继续重复点击或开新标签页重试，请立即更换策略（例如尝试其他排序/筛选控件、滚动页面、调用 get_page_state(full=true) 检查隐藏元素，或直接用 ask_user / finish_task 向用户汇报现状）。`,
        };
      }
      return { shouldStop: false };
    }

    this.lastNoOpKey = null;
    this.consecutiveNoOpCount = 0;
    return { shouldStop: false };
  }
}
