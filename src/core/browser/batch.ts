import { assessToolRisk, isBlockedDomain } from '@/core/safety/classifier';
import type { ExtensionSettings, PageSnapshot } from '@/shared/types';
import {
  ensureTabInAgentGroup,
  getPageSnapshot,
  sendContentAction,
  waitForActionSettle,
  waitForTabLoad,
} from './controller';
import { executePageExtraction, type ExtractSchema } from './extractor';
import { formatSnapshotForLLM } from './tools';

export const MAX_BATCH_STEPS = 30;

export interface BatchStep {
  action:
    | 'open_tab'
    | 'navigate'
    | 'switch_tab'
    | 'close_tab'
    | 'click'
    | 'type'
    | 'scroll'
    | 'wait'
    | 'get_state'
    | 'extract';
  label?: string;
  url?: string;
  tab_id?: number;
  selector?: string;
  element_id?: number;
  text?: string;
  in_iframes?: boolean;
  clear_first?: boolean;
  press_enter?: boolean;
  direction?: 'down' | 'up' | 'top' | 'bottom';
  amount?: number;
  ms?: number;
  timeout_ms?: number;
  full?: boolean;
  script?: string;
  schema?: ExtractSchema;
  max_bytes?: number;
  if_selector_exists?: string;
  if_text_contains?: string;
  if_text_not_contains?: string;
  optional?: boolean;
}

export type BatchJitterSpec = number | [number, number];

/**
 * Computes a bounded human-like pause (ms) between consecutive executed batch steps.
 */
export function computeBatchJitterMs(
  jitter: BatchJitterSpec | undefined,
  randomFn: () => number = Math.random
): number {
  if (jitter === undefined) return 0;
  if (typeof jitter === 'number') {
    if (!Number.isFinite(jitter) || jitter <= 0) return 0;
    const capped = Math.min(3000, Math.round(jitter));
    const min = Math.round(capped * 0.55);
    return Math.round(min + randomFn() * (capped - min));
  }
  if (Array.isArray(jitter) && jitter.length >= 2) {
    const lo = Math.max(0, Math.min(3000, Math.round(Number(jitter[0]) || 0)));
    const hi = Math.max(lo, Math.min(3000, Math.round(Number(jitter[1]) || lo)));
    if (hi <= 0) return 0;
    return Math.round(lo + randomFn() * (hi - lo));
  }
  return 0;
}

export interface BatchStepOutcome {
  index: number;
  action: BatchStep['action'];
  label?: string;
  status: 'ok' | 'skipped' | 'error';
  durationMs: number;
  summary?: string;
  reason?: string;
  error?: string;
  data?: unknown;
}

export interface BatchRunResult {
  ok: boolean;
  stoppedAtStep: number | null;
  error?: string;
  totalDurationMs: number;
  activeTabId: number;
  finalUrl?: string;
  steps: BatchStepOutcome[];
  finalData?: unknown;
  finalState?: string;
}

/**
 * Self-contained page probe used for minimal conditional guards and wait polling.
 */
function probePageConditionInPage(query: {
  selector?: string;
  textContains?: string;
  textNotContains?: string;
}): {
  selectorExists: boolean;
  textContainsMatched: boolean;
  textNotContainsMatched: boolean;
} {
  const isVisible = (el: Element | null): boolean => {
    if (!el) return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  let selectorExists = true;
  if (query.selector) {
    try {
      const nodes = Array.from(document.querySelectorAll(query.selector));
      selectorExists = nodes.some((n) => isVisible(n));
    } catch {
      selectorExists = false;
    }
  }

  let textContainsMatched = true;
  let textNotContainsMatched = true;
  if (query.textContains || query.textNotContains) {
    const bodyText = (document.body?.innerText || document.body?.textContent || '').replace(
      /\s+/g,
      ' '
    );
    if (query.textContains) {
      textContainsMatched = bodyText.includes(query.textContains);
    }
    if (query.textNotContains) {
      textNotContainsMatched = !bodyText.includes(query.textNotContains);
    }
  }

  return { selectorExists, textContainsMatched, textNotContainsMatched };
}

/**
 * Self-contained locator & inspector for deterministic click/type steps inside a batch.
 */
function inspectOrActBySelectorInPage(args: {
  mode: 'inspect_click' | 'click' | 'type';
  selector?: string;
  matchText?: string;
  typeText?: string;
  clearFirst?: boolean;
  pressEnter?: boolean;
}): {
  ok: boolean;
  tag?: string;
  text?: string;
  message?: string;
  error?: string;
} {
  const isVisible = (el: Element): boolean => {
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };

  let target: HTMLElement | null = null;
  if (args.selector) {
    try {
      const nodes = Array.from(document.querySelectorAll<HTMLElement>(args.selector));
      target = nodes.find((n) => isVisible(n)) ?? nodes[0] ?? null;
    } catch (err) {
      return {
        ok: false,
        error: `无效 CSS 选择器 "${args.selector}"：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  } else if (args.matchText) {
    const needle = args.matchText.trim();
    const candidates = Array.from(
      document.querySelectorAll<HTMLElement>(
        'button, a, [role="button"], [role="tab"], [role="link"], input[type="submit"], div, span'
      )
    );
    target =
      candidates.find((el) => {
        if (!isVisible(el)) return false;
        const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        if (t === needle) return true;
        return false;
      }) ??
      candidates.find((el) => {
        if (!isVisible(el)) return false;
        const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
        return t.length <= 40 && t.includes(needle) && el.childElementCount <= 2;
      }) ??
      null;
  }

  if (!target) {
    return {
      ok: false,
      error: `未找到目标元素（${args.selector ? `selector=${args.selector}` : `text=${args.matchText}`}）`,
    };
  }

  const label = (target.innerText || target.textContent || target.getAttribute('aria-label') || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

  if (args.mode === 'inspect_click') {
    return { ok: true, tag: target.tagName.toLowerCase(), text: label };
  }

  target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
  target.focus({ preventScroll: true });

  if (args.mode === 'click') {
    const r = target.getBoundingClientRect();
    const clientX = r.left + r.width / 2;
    const clientY = r.top + r.height / 2;
    const ptrInit: PointerEventInit = {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      buttons: 1,
      view: window,
    };
    const mouseInit: MouseEventInit = {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      button: 0,
      buttons: 1,
      view: window,
    };
    if (typeof PointerEvent === 'function') {
      target.dispatchEvent(new PointerEvent('pointerover', ptrInit));
      target.dispatchEvent(new PointerEvent('pointerdown', ptrInit));
    }
    target.dispatchEvent(new MouseEvent('mouseover', mouseInit));
    target.dispatchEvent(new MouseEvent('mousedown', mouseInit));
    if (typeof PointerEvent === 'function') {
      target.dispatchEvent(new PointerEvent('pointerup', { ...ptrInit, buttons: 0 }));
    }
    target.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));
    target.click();
    return { ok: true, tag: target.tagName.toLowerCase(), text: label, message: `已点击「${label || args.selector}」` };
  }

  // mode === 'type'
  const text = args.typeText ?? '';
  const clearFirst = args.clearFirst !== false;
  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    const inp = target as HTMLInputElement | HTMLTextAreaElement;
    const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    const nextVal = clearFirst ? text : `${inp.value}${text}`;
    if (setter) setter.call(inp, nextVal);
    else inp.value = nextVal;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.dispatchEvent(new Event('change', { bubbles: true }));
  } else if (target.isContentEditable) {
    target.textContent = clearFirst ? text : `${target.textContent ?? ''}${text}`;
    target.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
  } else {
    return { ok: false, error: `目标元素 <${tag}> 不是可输入控件` };
  }

  if (args.pressEnter) {
    const keyInit: KeyboardEventInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    };
    target.dispatchEvent(new KeyboardEvent('keydown', keyInit));
    target.dispatchEvent(new KeyboardEvent('keypress', keyInit));
    target.dispatchEvent(new KeyboardEvent('keyup', keyInit));
    const form = target.closest('form');
    if (form) {
      form.requestSubmit ? form.requestSubmit() : form.submit();
    }
  }

  return { ok: true, message: `已向 ${args.selector ?? tag} 输入内容` };
}

export interface BatchExecutionContext {
  initialTabId: number;
  tabGroupId: number | null;
  settings: ExtensionSettings;
  signal?: AbortSignal;
  onActiveTabChanged?: (tabId: number, url?: string, title?: string) => void;
  onTabGroupChanged?: (groupId: number | null) => void;
  onBeforeCloseTab?: (tabId: number) => void;
  onSnapshotUpdated?: (snapshot: PageSnapshot) => void;
}

export async function runDeterministicBatch(
  steps: BatchStep[],
  ctx: BatchExecutionContext,
  stopOnError = true,
  jitterMs?: BatchJitterSpec
): Promise<BatchRunResult> {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('run_batch 需要至少 1 个动作步骤');
  }
  if (steps.length > MAX_BATCH_STEPS) {
    throw new Error(`单次批量序列最多支持 ${MAX_BATCH_STEPS} 步（当前 ${steps.length} 步）`);
  }

  const batchStartMs = Date.now();
  let activeTabId = ctx.initialTabId;
  let tabGroupId = ctx.tabGroupId;
  const outcomes: BatchStepOutcome[] = [];
  let finalData: unknown = undefined;
  let finalState: string | undefined = undefined;
  let executedAnyStep = false;
  const { safety } = ctx.settings;

  const ensureGroup = async (tid: number) => {
    if (!safety.useTabGroup) return;
    tabGroupId = await ensureTabInAgentGroup(tid, tabGroupId);
    ctx.onTabGroupChanged?.(tabGroupId);
  };

  const evaluateGuards = async (
    step: BatchStep
  ): Promise<{ pass: true } | { pass: false; reason: string }> => {
    if (!step.if_selector_exists && !step.if_text_contains && !step.if_text_not_contains) {
      return { pass: true };
    }
    const res = await chrome.scripting.executeScript({
      target: step.in_iframes
        ? { tabId: activeTabId, allFrames: true }
        : { tabId: activeTabId },
      world: 'ISOLATED',
      func: probePageConditionInPage,
      args: [
        {
          selector: step.if_selector_exists,
          textContains: step.if_text_contains,
          textNotContains: step.if_text_not_contains,
        },
      ],
    });
    const probes = res
      .map((r) => r.result as
        | {
            selectorExists: boolean;
            textContainsMatched: boolean;
            textNotContainsMatched: boolean;
          }
        | undefined)
      .filter((p): p is NonNullable<typeof p> => Boolean(p));

    if (probes.length === 0) {
      return { pass: false, reason: '无法读取页面条件状态' };
    }
    const anySelectorExists = probes.some((p) => p.selectorExists);
    const anyTextContains = probes.some((p) => p.textContainsMatched);
    const allTextNotContains = probes.every((p) => p.textNotContainsMatched);

    if (step.if_selector_exists && !anySelectorExists) {
      return { pass: false, reason: `条件未满足：元素 ${step.if_selector_exists} 不存在` };
    }
    if (step.if_text_contains && !anyTextContains) {
      return { pass: false, reason: `条件未满足：页面不包含文本「${step.if_text_contains}」` };
    }
    if (step.if_text_not_contains && !allTextNotContains) {
      return { pass: false, reason: `条件未满足：页面已包含排除文本「${step.if_text_not_contains}」` };
    }
    return { pass: true };
  };

  for (let i = 0; i < steps.length; i++) {
    if (ctx.signal?.aborted) {
      const tab = await chrome.tabs.get(activeTabId).catch(() => null);
      return {
        ok: false,
        stoppedAtStep: i,
        error: '批量动作已被用户中止',
        totalDurationMs: Date.now() - batchStartMs,
        activeTabId,
        finalUrl: tab?.url,
        steps: outcomes,
        finalData,
        finalState,
      };
    }

    const step = steps[i];
    const stepStart = Date.now();

    try {
      // Evaluate optional conditional branch before executing
      const guard = await evaluateGuards(step);
      if (!guard.pass) {
        outcomes.push({
          index: i,
          action: step.action,
          label: step.label,
          status: 'skipped',
          durationMs: Date.now() - stepStart,
          reason: guard.reason,
        });
        continue;
      }

      // Natural randomized inter-step pacing when jitter_ms is configured
      if (executedAnyStep && jitterMs !== undefined) {
        const pause = computeBatchJitterMs(jitterMs);
        if (pause > 0) {
          await new Promise((r) => setTimeout(r, pause));
          if (ctx.signal?.aborted) {
            throw new Error('批量动作已被用户中止');
          }
        }
      }
      executedAnyStep = true;

      switch (step.action) {
        case 'open_tab': {
          const url = String(step.url ?? '').trim();
          if (!/^https?:\/\//i.test(url)) {
            throw new Error('open_tab 的 url 必须以 http:// 或 https:// 开头');
          }
          if (isBlockedDomain(url, safety.blockedDomains)) {
            throw new Error(`安全黑名单已阻止打开：${url}`);
          }
          const created = await chrome.tabs.create({ url, active: true });
          if (created.id === undefined) throw new Error('创建新标签页失败');
          activeTabId = created.id;
          await ensureGroup(activeTabId);
          await waitForTabLoad(activeTabId, step.timeout_ms ?? 10_000);
          await new Promise((r) => setTimeout(r, 80));
          const info = await chrome.tabs.get(activeTabId).catch(() => null);
          ctx.onActiveTabChanged?.(activeTabId, info?.url ?? url, info?.title);
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary: `已打开新标签页 ${info?.url ?? url} (tab_id=${activeTabId})`,
          });
          break;
        }

        case 'navigate': {
          const url = String(step.url ?? '').trim();
          if (!/^https?:\/\//i.test(url)) {
            throw new Error('navigate 的 url 必须以 http:// 或 https:// 开头');
          }
          if (isBlockedDomain(url, safety.blockedDomains)) {
            throw new Error(`安全黑名单已阻止访问：${url}`);
          }
          await chrome.tabs.update(activeTabId, { url });
          await waitForTabLoad(activeTabId, step.timeout_ms ?? 10_000);
          await new Promise((r) => setTimeout(r, 80));
          await ensureGroup(activeTabId);
          const info = await chrome.tabs.get(activeTabId).catch(() => null);
          ctx.onActiveTabChanged?.(activeTabId, info?.url ?? url, info?.title);
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary: `已跳转至 ${info?.url ?? url}`,
          });
          break;
        }

        case 'switch_tab': {
          const targetId = Number(step.tab_id);
          if (!Number.isFinite(targetId)) {
            throw new Error('switch_tab 需要有效的 tab_id');
          }
          const targetTab = await chrome.tabs.get(targetId).catch(() => null);
          if (!targetTab) throw new Error(`找不到标签页 ${targetId}`);
          if (targetTab.url && isBlockedDomain(targetTab.url, safety.blockedDomains)) {
            throw new Error(`安全黑名单已阻止切换至受限域名：${targetTab.url}`);
          }
          await chrome.tabs.update(targetId, { active: true });
          activeTabId = targetId;
          ctx.onActiveTabChanged?.(activeTabId, targetTab.url, targetTab.title);
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary: `已切换至标签页「${targetTab.title ?? targetId}」`,
          });
          break;
        }

        case 'close_tab': {
          const targetId =
            step.tab_id !== undefined && Number.isFinite(Number(step.tab_id))
              ? Number(step.tab_id)
              : activeTabId;
          const windowTabs = await chrome.tabs.query({ currentWindow: true });
          if (windowTabs.length <= 1) {
            throw new Error('当前窗口仅剩最后一个标签页，无法关闭');
          }
          ctx.onBeforeCloseTab?.(targetId);
          await chrome.tabs.remove(targetId);
          if (targetId === activeTabId) {
            const remaining = await chrome.tabs.query({ currentWindow: true });
            const nextTab =
              remaining.find((t) => tabGroupId !== null && t.groupId === tabGroupId) ??
              remaining.find((t) => t.active) ??
              remaining[0];
            if (nextTab?.id !== undefined) {
              activeTabId = nextTab.id;
              await chrome.tabs.update(nextTab.id, { active: true }).catch(() => {});
              ctx.onActiveTabChanged?.(nextTab.id, nextTab.url, nextTab.title);
            }
          }
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary: `已关闭标签页 ${targetId}`,
          });
          break;
        }

        case 'click': {
          const tab = await chrome.tabs.get(activeTabId).catch(() => null);
          if (!tab?.url || isBlockedDomain(tab.url, safety.blockedDomains)) {
            throw new Error('当前页面属于受限域名，无法执行点击');
          }
          let summary = '';
          if (step.element_id !== undefined && Number.isFinite(Number(step.element_id))) {
            const res = await sendContentAction(activeTabId, {
              type: 'CS_CLICK',
              elementId: Number(step.element_id),
            });
            if (!res.ok) throw new Error(res.error);
            summary = res.message ?? `已点击元素 [${step.element_id}]`;
          } else if (step.selector || step.text) {
            // Inspect first across main frame (or allFrames when in_iframes=true) to enforce high-risk click guard
            const inspectResults = await chrome.scripting.executeScript({
              target: step.in_iframes
                ? { tabId: activeTabId, allFrames: true }
                : { tabId: activeTabId },
              world: 'ISOLATED',
              func: inspectOrActBySelectorInPage,
              args: [{ mode: 'inspect_click', selector: step.selector, matchText: step.text }],
            });
            const matched = inspectResults.find(
              (r) => (r.result as { ok?: boolean } | undefined)?.ok
            );
            const info = matched?.result as
              | { ok: boolean; tag?: string; text?: string; error?: string }
              | undefined;
            if (!matched || !info?.ok) {
              const firstErr = (inspectResults[0]?.result as { error?: string } | undefined)?.error;
              throw new Error(firstErr ?? '未找到要点击的元素');
            }
            const risk = assessToolRisk(
              'click_element',
              {},
              {
                id: 0,
                tag: info.tag ?? 'button',
                text: info.text ?? '',
                inViewport: true,
                rect: { x: 0, y: 0, width: 10, height: 10 },
              },
              tab.url
            );
            if (risk.level === 'high') {
              throw new Error(
                `批量模式已拦截高风险点击（${risk.reason}）：「${info.text ?? step.selector}」`
              );
            }

            const clicked = await chrome.scripting.executeScript({
              target: { tabId: activeTabId, frameIds: [matched.frameId] },
              world: 'ISOLATED',
              func: inspectOrActBySelectorInPage,
              args: [{ mode: 'click', selector: step.selector, matchText: step.text }],
            });
            const clickRes = clicked[0]?.result as
              | { ok: boolean; message?: string; error?: string }
              | undefined;
            if (!clickRes?.ok) {
              throw new Error(clickRes?.error ?? '点击失败');
            }
            summary = `${clickRes.message ?? `已点击 ${step.selector ?? step.text}`}${
              matched.frameId !== 0 ? `（iframe #${matched.frameId}）` : ''
            }`;
          } else {
            throw new Error('click 步骤需要提供 selector、text 或 element_id');
          }

          await ensureGroup(activeTabId);
          await waitForActionSettle(activeTabId, tab.url, 6000, 100);
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary,
          });
          break;
        }

        case 'type': {
          const tab = await chrome.tabs.get(activeTabId).catch(() => null);
          if (!tab?.url || isBlockedDomain(tab.url, safety.blockedDomains)) {
            throw new Error('当前页面属于受限域名，无法输入文本');
          }
          const text = String(step.text ?? '');
          let summary = '';
          if (step.element_id !== undefined && Number.isFinite(Number(step.element_id))) {
            const res = await sendContentAction(activeTabId, {
              type: 'CS_TYPE',
              elementId: Number(step.element_id),
              text,
              clearFirst: step.clear_first !== false,
              pressEnter: Boolean(step.press_enter),
            });
            if (!res.ok) throw new Error(res.error);
            summary = res.message ?? `已输入内容至 [${step.element_id}]`;
          } else if (step.selector) {
            const typed = await chrome.scripting.executeScript({
              target: { tabId: activeTabId },
              world: 'ISOLATED',
              func: inspectOrActBySelectorInPage,
              args: [
                {
                  mode: 'type',
                  selector: step.selector,
                  typeText: text,
                  clearFirst: step.clear_first !== false,
                  pressEnter: Boolean(step.press_enter),
                },
              ],
            });
            const typeRes = typed[0]?.result as
              | { ok: boolean; message?: string; error?: string }
              | undefined;
            if (!typeRes?.ok) throw new Error(typeRes?.error ?? '输入失败');
            summary = typeRes.message ?? `已输入至 ${step.selector}`;
          } else {
            throw new Error('type 步骤需要提供 selector 或 element_id');
          }

          await ensureGroup(activeTabId);
          if (step.press_enter) {
            await waitForActionSettle(activeTabId, tab.url, 8000, 140);
          }
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary,
          });
          break;
        }

        case 'scroll': {
          const direction = step.direction ?? 'down';
          const res = await sendContentAction(activeTabId, {
            type: 'CS_SCROLL',
            direction,
            amount: typeof step.amount === 'number' ? step.amount : undefined,
            elementId:
              step.element_id !== undefined ? Number(step.element_id) : undefined,
          });
          if (!res.ok) throw new Error(res.error);
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary: res.message ?? `已滚动 (${direction})`,
          });
          break;
        }

        case 'wait': {
          if (step.selector || step.text) {
            const timeout = Math.min(12_000, Math.max(500, Math.round(step.timeout_ms ?? 5000)));
            const deadline = Date.now() + timeout;
            let matched = false;
            while (Date.now() <= deadline) {
              if (ctx.signal?.aborted) break;
              const check = await chrome.scripting.executeScript({
                target: { tabId: activeTabId },
                world: 'ISOLATED',
                func: probePageConditionInPage,
                args: [{ selector: step.selector, textContains: step.text }],
              });
              const probe = check[0]?.result as
                | { selectorExists: boolean; textContainsMatched: boolean }
                | undefined;
              if (
                probe &&
                (!step.selector || probe.selectorExists) &&
                (!step.text || probe.textContainsMatched)
              ) {
                matched = true;
                break;
              }
              await new Promise((r) => setTimeout(r, 160));
            }
            if (!matched) {
              throw new Error(
                `等待超时（${timeout}ms）：未出现 ${step.selector ? `selector=${step.selector}` : `文本「${step.text}」`}`
              );
            }
            outcomes.push({
              index: i,
              action: step.action,
              label: step.label,
              status: 'ok',
              durationMs: Date.now() - stepStart,
              summary: `已等到目标出现（${step.selector ?? step.text}）`,
            });
          } else {
            const ms = Math.min(8000, Math.max(100, Math.round(step.ms ?? 600)));
            await new Promise((r) => setTimeout(r, ms));
            outcomes.push({
              index: i,
              action: step.action,
              label: step.label,
              status: 'ok',
              durationMs: Date.now() - stepStart,
              summary: `已等待 ${ms}ms`,
            });
          }
          break;
        }

        case 'get_state': {
          const snap = await getPageSnapshot(
            activeTabId,
            safety.highlightElements,
            safety.blockedDomains
          );
          ctx.onSnapshotUpdated?.(snap);
          finalState = formatSnapshotForLLM(snap, { full: Boolean(step.full) });
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary: `已读取页面状态（${snap.elements.length} 个元素）`,
          });
          break;
        }

        case 'extract': {
          const extracted = await executePageExtraction(
            {
              tabId: activeTabId,
              script: step.script,
              schema: step.schema,
              maxBytes: step.max_bytes,
              timeoutMs: step.timeout_ms,
            },
            ctx.settings
          );
          finalData = extracted.data;
          outcomes.push({
            index: i,
            action: step.action,
            label: step.label,
            status: 'ok',
            durationMs: Date.now() - stepStart,
            summary: `已结构化提取（${extracted.mode}, ${extracted.bytes}B${extracted.truncated ? ', 已截断' : ''}）`,
            data: extracted.data,
          });
          break;
        }

        default:
          throw new Error(`不支持的批量动作类型：${String((step as { action: unknown }).action)}`);
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      if (step.optional) {
        outcomes.push({
          index: i,
          action: step.action,
          label: step.label,
          status: 'skipped',
          durationMs: Date.now() - stepStart,
          reason: `可选步骤跳过：${errorMsg}`,
        });
        continue;
      }

      outcomes.push({
        index: i,
        action: step.action,
        label: step.label,
        status: 'error',
        durationMs: Date.now() - stepStart,
        error: errorMsg,
      });

      if (stopOnError) {
        const tab = await chrome.tabs.get(activeTabId).catch(() => null);
        return {
          ok: false,
          stoppedAtStep: i,
          error: `第 ${i + 1} 步（${step.label || step.action}）执行失败：${errorMsg}`,
          totalDurationMs: Date.now() - batchStartMs,
          activeTabId,
          finalUrl: tab?.url,
          steps: outcomes,
          finalData,
          finalState,
        };
      }
    }
  }

  const finalTab = await chrome.tabs.get(activeTabId).catch(() => null);
  return {
    ok: true,
    stoppedAtStep: null,
    totalDurationMs: Date.now() - batchStartMs,
    activeTabId,
    finalUrl: finalTab?.url,
    steps: outcomes,
    finalData,
    finalState,
  };
}
