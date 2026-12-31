import { isBlockedDomain } from '@/core/safety/classifier';
import type { ContentScriptAction, ContentScriptResponse } from '@/shared/messages';
import type {
  IframeSnapshotSummary,
  InteractiveElementInfo,
  PageSnapshot,
} from '@/shared/types';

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

interface RawSubframeElement {
  localId: number;
  tag: string;
  role?: string;
  type?: string;
  text: string;
  placeholder?: string;
  ariaLabel?: string;
  name?: string;
  href?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  redacted?: boolean;
  rect: { x: number; y: number; width: number; height: number };
}

interface RawSubframeSnapshot {
  url: string;
  origin: string;
  title: string;
  textExcerpt: string;
  elements: RawSubframeElement[];
  redactedCount: number;
}

/**
 * Self-contained function executed inside every frame via chrome.scripting.executeScript({ allFrames: true }).
 * Captures cross-origin (and nested) iframes that the top-frame content script cannot access due to SOP,
 * such as login / QR-code / payment / verification modals (e.g. Xianyu / Taobao / Alipay).
 */
function extractCrossOriginSubframeInPage(): RawSubframeSnapshot | null {
  try {
    if (window === window.top) return null;
    const href = window.location.href;
    if (!href || !/^https?:\/\//i.test(href)) return null;

    // Skip direct same-origin children of top window because content.ts already walks them
    try {
      if (window.parent === window.top && window.parent.document) {
        return null;
      }
    } catch {
      // Cross-origin! This is exactly what we want to capture.
    }

    // Skip invisible or tiny tracking/ad iframes
    if (window.innerWidth < 40 || window.innerHeight < 30) return null;
    if (document.visibilityState === 'hidden') return null;

    const sensitivePattern =
      /(password|passwd|pwd|passcode|pin|cvv|cvc|cc-number|cc-csc|card.?num|otp|sms.?code|verify.?code|captcha|token|secret|api.?key|密码|验证码|银行卡|安全码|支付密码)/i;

    const isValidLuhn = (digits: string): boolean => {
      if (!/^\d{13,19}$/.test(digits) || /^0+$/.test(digits)) return false;
      let sum = 0;
      let shouldDouble = false;
      for (let i = digits.length - 1; i >= 0; i -= 1) {
        let d = digits.charCodeAt(i) - 48;
        if (shouldDouble) {
          d *= 2;
          if (d > 9) d -= 9;
        }
        sum += d;
        shouldDouble = !shouldDouble;
      }
      return sum % 10 === 0;
    };

    const urlPrefixRe = /^(?:https?:\/\/|\/\/|\/)/i;
    const urlIdSuffixRe =
      /(?:[?&](?:(?:(?:item|goods|product|sku|spu|offer|order|trade|shop|store|seller|user|post|article|video|comment|msg|message|room|live|feed|note|thread|topic|detail|deal|listing|auction|track|trace|req|request|log|event|page)_?)?id|tid|pid|gid|sid|uid|mid|cid|vid|bid|fid|nid|oid|sku|spu|timestamp|ts|t|v|version|seed|nonce|cursor|offset)=|\/(?:items?|products?|goods|details?|offers?|orders?|p|dp|gp\/product|status(?:es)?|posts?|articles?|videos?|notes?|listings?|deals?|threads?|topics?|users?|u|shop|store|sku|spu)\/)$/i;

    const redactText = (input: string): string =>
      input
        .replace(/\b(?:sk|pk|rk|ak|ghp|gho|glpat|xoxb|xoxp)[-_][A-Za-z0-9_-]{12,}\b/g, '[REDACTED_KEY]')
        .replace(/\b\d(?:[ -]?\d){12,18}\b/g, (match, offset: number, fullText: string) => {
          if (match.includes(' ') && match.includes('-')) return match;
          if (offset > 0 && fullText[offset - 1] === '.') return match;
          const digits = match.replace(/\D/g, '');
          if (!isValidLuhn(digits)) return match;
          if (/^\d{13,19}$/.test(match)) {
            const minStart = Math.max(0, offset - 2048);
            let start = offset;
            while (start > minStart && !/[\s"'<>`()[\]{}]/.test(fullText[start - 1])) {
              start -= 1;
            }
            const tokenBefore = fullText.slice(start, offset);
            if (urlPrefixRe.test(tokenBefore) && urlIdSuffixRe.test(tokenBefore)) return match;
          }
          return '[REDACTED_CARD]';
        });

    const isVisible = (el: HTMLElement): boolean => {
      const st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 2 && r.height > 2;
    };

    const isSensitive = (el: HTMLElement): boolean => {
      const tag = el.tagName.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea' && !el.isContentEditable) return false;
      const inputEl = el as HTMLInputElement;
      if (tag === 'input' && inputEl.type === 'password') return true;
      const meta = [
        inputEl.autocomplete,
        inputEl.name,
        el.id,
        el.getAttribute('aria-label'),
        el.getAttribute('placeholder'),
      ]
        .filter(Boolean)
        .join(' ');
      return sensitivePattern.test(meta);
    };

    const isClickableCandidate = (el: HTMLElement): boolean => {
      const tag = el.tagName.toLowerCase();
      if (['a', 'button', 'input', 'textarea', 'select', 'summary'].includes(tag)) {
        if (tag === 'input' && (el as HTMLInputElement).type === 'hidden') return false;
        return true;
      }
      const role = el.getAttribute('role')?.toLowerCase();
      if (
        role &&
        [
          'button',
          'link',
          'menuitem',
          'option',
          'tab',
          'checkbox',
          'radio',
          'switch',
          'textbox',
          'searchbox',
          'combobox',
        ].includes(role)
      ) {
        return true;
      }
      if (el.isContentEditable) return true;
      if (typeof el.onclick === 'function' || el.hasAttribute('onclick')) return true;
      const tabIndex = el.getAttribute('tabindex');
      if (tabIndex !== null && tabIndex !== '-1') return true;

      // Chinese login/payment modals often render CTA buttons (e.g. "快速进入", "立即登录")
      // as styled <div> or <span> with cursor: pointer
      if (tag === 'div' || tag === 'span' || tag === 'label') {
        const st = window.getComputedStyle(el);
        if (st.cursor === 'pointer') {
          const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt.length >= 1 && txt.length <= 40 && el.childElementCount <= 3) {
            return true;
          }
        }
      }
      return false;
    };

    const candidates: HTMLElement[] = [];
    const seen = new Set<HTMLElement>();

    const walkInteractive = (root: Document | ShadowRoot, depth = 0) => {
      if (depth > 4 || candidates.length >= 60) return;
      const nodes = Array.from(root.querySelectorAll<HTMLElement>('*'));
      for (const el of nodes) {
        if (candidates.length >= 60) break;
        if (seen.has(el)) continue;
        seen.add(el);
        if (isClickableCandidate(el) && isVisible(el)) {
          candidates.push(el);
        }
        if (el.shadowRoot) {
          walkInteractive(el.shadowRoot, depth + 1);
        }
      }
    };

    walkInteractive(document);

    // Deduplicate nested pointer-styled wrappers keeping the more specific interactive leaf
    const filtered = candidates.filter((el) => {
      const tag = el.tagName.toLowerCase();
      if (tag !== 'div' && tag !== 'span') return true;
      const txt = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      return !candidates.some(
        (other) =>
          other !== el &&
          el.contains(other) &&
          ((other.innerText || other.textContent || '').replace(/\s+/g, ' ').trim() === txt)
      );
    });

    const frameMap = new Map<number, HTMLElement>();
    const elements: RawSubframeElement[] = [];
    let redactedCount = 0;

    filtered.slice(0, 35).forEach((el, idx) => {
      const localId = idx + 1;
      frameMap.set(localId, el);
      const tag = el.tagName.toLowerCase();
      const inputEl = el as HTMLInputElement;
      const type = tag === 'input' ? inputEl.type || 'text' : undefined;
      const sensitive = isSensitive(el);
      if (sensitive) redactedCount += 1;

      let value: string | undefined;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (sensitive) {
          value = '[REDACTED_SENSITIVE_FIELD]';
        } else if (type !== 'checkbox' && type !== 'radio') {
          value = redactText(inputEl.value ?? '').slice(0, 100);
        }
      }

      const r = el.getBoundingClientRect();
      elements.push({
        localId,
        tag,
        role: el.getAttribute('role') ?? undefined,
        type,
        text: redactText((el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()).slice(
          0,
          100
        ),
        placeholder: el.getAttribute('placeholder')?.slice(0, 80) ?? undefined,
        ariaLabel: el.getAttribute('aria-label')?.slice(0, 80) ?? undefined,
        name: el.getAttribute('name')?.slice(0, 60) ?? undefined,
        href:
          tag === 'a' ? (el as HTMLAnchorElement).href?.slice(0, 140) : undefined,
        value,
        checked:
          tag === 'input' && (type === 'checkbox' || type === 'radio')
            ? inputEl.checked
            : undefined,
        disabled: Boolean((el as HTMLButtonElement).disabled) || undefined,
        redacted: sensitive || undefined,
        rect: {
          x: Math.round(r.x),
          y: Math.round(r.y),
          width: Math.round(r.width),
          height: Math.round(r.height),
        },
      });
    });

    (window as unknown as Record<string, unknown>).__ANYSAIL_FRAME_ELS__ = frameMap;

    const rawText = (document.body?.innerText || document.body?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    const textExcerpt = redactText(rawText).slice(0, 900);

    if (elements.length === 0 && textExcerpt.length < 2) {
      return null;
    }

    let origin = href;
    try {
      origin = new URL(href).host || new URL(href).origin;
    } catch {
      // Keep href
    }

    return {
      url: href,
      origin,
      title: document.title || '',
      textExcerpt,
      elements,
      redactedCount,
    };
  } catch {
    return null;
  }
}

/**
 * Self-contained action executor injected into a specific cross-origin subframe (`frameId`).
 */
function executeSubframeActionInPage(
  localId: number,
  action:
    | { kind: 'click' }
    | { kind: 'type'; text: string; clearFirst: boolean; pressEnter: boolean }
    | { kind: 'select'; value: string }
): { ok: boolean; message?: string; error?: string } {
  try {
    const map = (window as unknown as Record<string, unknown>).__ANYSAIL_FRAME_ELS__ as
      | Map<number, HTMLElement>
      | undefined;
    const el = map?.get(localId);
    if (!el || !el.isConnected) {
      return { ok: false, error: '跨源 iframe 中的目标元素已失效，请重新获取页面状态' };
    }

    el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    el.focus({ preventScroll: true });

    if (action.kind === 'click') {
      const rect = el.getBoundingClientRect();
      const clientX = rect.left + rect.width / 2;
      const clientY = rect.top + rect.height / 2;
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
        el.dispatchEvent(new PointerEvent('pointerover', ptrInit));
        el.dispatchEvent(new PointerEvent('pointerdown', ptrInit));
      }
      el.dispatchEvent(new MouseEvent('mouseover', mouseInit));
      el.dispatchEvent(new MouseEvent('mousedown', mouseInit));
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerup', { ...ptrInit, buttons: 0 }));
      }
      el.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));
      el.click();
      return { ok: true, message: '已点击跨源 iframe 中的目标元素' };
    }

    if (action.kind === 'type') {
      const tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') {
        const inputEl = el as HTMLInputElement | HTMLTextAreaElement;
        const proto =
          tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        const nextVal = action.clearFirst ? action.text : `${inputEl.value}${action.text}`;
        if (setter) setter.call(inputEl, nextVal);
        else inputEl.value = nextVal;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el.isContentEditable) {
        el.textContent = action.clearFirst
          ? action.text
          : `${el.textContent ?? ''}${action.text}`;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: action.text }));
      } else {
        return { ok: false, error: '跨源 iframe 中的目标元素不是可输入控件' };
      }

      if (action.pressEnter) {
        const keyInit: KeyboardEventInit = {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        };
        el.dispatchEvent(new KeyboardEvent('keydown', keyInit));
        el.dispatchEvent(new KeyboardEvent('keypress', keyInit));
        el.dispatchEvent(new KeyboardEvent('keyup', keyInit));
        const form = el.closest('form');
        if (form) {
          form.requestSubmit ? form.requestSubmit() : form.submit();
        }
      }
      return { ok: true, message: '已在跨源 iframe 中输入文本' };
    }

    if (action.kind === 'select') {
      if (el.tagName.toLowerCase() !== 'select') {
        return { ok: false, error: '跨源 iframe 中的目标元素不是下拉选择框' };
      }
      const selectEl = el as HTMLSelectElement;
      const targetLower = action.value.trim().toLowerCase();
      const option = Array.from(selectEl.options).find(
        (opt) =>
          opt.value.toLowerCase() === targetLower ||
          opt.text.trim().toLowerCase() === targetLower ||
          opt.text.trim().toLowerCase().includes(targetLower)
      );
      if (!option) {
        return { ok: false, error: `跨源 iframe 下拉框未找到选项 "${action.value}"` };
      }
      selectEl.value = option.value;
      selectEl.dispatchEvent(new Event('input', { bubbles: true }));
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, message: `已在跨源 iframe 中选择 "${option.text.trim()}"` };
    }

    return { ok: false, error: '不支持的跨源 iframe 操作' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function executeSubframeElementAction(
  tabId: number,
  frameId: number,
  localId: number,
  action:
    | { kind: 'click' }
    | { kind: 'type'; text: string; clearFirst: boolean; pressEnter: boolean }
    | { kind: 'select'; value: string }
): Promise<{ ok: boolean; message?: string; error?: string }> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: executeSubframeActionInPage,
      args: [localId, action],
    });
    const first = results[0]?.result as
      | { ok: boolean; message?: string; error?: string }
      | undefined;
    return first ?? { ok: false, error: '跨源 iframe 未返回操作结果' };
  } catch (err) {
    return {
      ok: false,
      error: `无法操作跨源 iframe：${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function collectCrossOriginSubframes(
  tabId: number,
  blockedDomains: string[]
): Promise<Array<{ frameId: number; data: RawSubframeSnapshot }>> {
  if (!chrome.scripting?.executeScript) return [];
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: extractCrossOriginSubframeInPage,
    });
    const collected: Array<{ frameId: number; data: RawSubframeSnapshot }> = [];
    for (const item of results) {
      if (!item.result || item.frameId === 0) continue;
      const data = item.result as RawSubframeSnapshot;
      if (isBlockedDomain(data.url, blockedDomains)) continue;
      collected.push({ frameId: item.frameId, data });
    }
    return collected;
  } catch {
    return [];
  }
}

export async function getPageSnapshot(
  tabId: number,
  highlight: boolean,
  blockedDomains: string[] = []
): Promise<PageSnapshot> {
  const [res, subframes] = await Promise.all([
    sendContentAction(tabId, {
      type: 'CS_GET_SNAPSHOT',
      highlight,
    }),
    collectCrossOriginSubframes(tabId, blockedDomains),
  ]);

  if (!res.ok || !res.snapshot) {
    throw new Error(!res.ok ? res.error : '获取页面快照失败');
  }

  const snapshot: PageSnapshot = {
    ...res.snapshot,
    elements: [...res.snapshot.elements],
  };

  if (subframes.length > 0) {
    let nextId =
      snapshot.elements.reduce((max, el) => (el.id > max ? el.id : max), 0) + 1;
    const iframeSummaries: IframeSnapshotSummary[] = [];

    for (const { frameId, data } of subframes) {
      const assignedIds: number[] = [];
      for (const rawEl of data.elements) {
        const id = nextId++;
        assignedIds.push(id);
        const merged: InteractiveElementInfo = {
          id,
          tag: rawEl.tag,
          role: rawEl.role,
          type: rawEl.type,
          text: rawEl.text,
          placeholder: rawEl.placeholder,
          ariaLabel: rawEl.ariaLabel,
          name: rawEl.name,
          href: rawEl.href,
          value: rawEl.value,
          checked: rawEl.checked,
          disabled: rawEl.disabled,
          redacted: rawEl.redacted,
          inViewport: true,
          frameId,
          frameOrigin: data.origin,
          frameLocalId: rawEl.localId,
          rect: rawEl.rect,
        };
        snapshot.elements.push(merged);
      }

      snapshot.redactedCount += data.redactedCount;
      iframeSummaries.push({
        frameId,
        url: data.url,
        origin: data.origin,
        title: data.title || undefined,
        textExcerpt: data.textExcerpt,
        elementIds: assignedIds,
      });
    }

    snapshot.iframes = iframeSummaries;
  }

  return snapshot;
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
