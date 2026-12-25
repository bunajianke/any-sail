import { isSensitiveFieldMeta, redactSensitiveText } from '@/core/safety/redact';
import type {
  ContentScriptAction,
  ContentScriptResponse,
  ContentToBackgroundMessage,
} from '@/shared/messages';
import type { InteractiveElementInfo, PageSnapshot } from '@/shared/types';

const OVERLAY_ROOT_ID = 'anysail-overlay-root';
const SOM_ROOT_ID = 'anysail-som-root';
const MAX_ELEMENTS = 120;
const MAX_TEXT_LENGTH = 9000;
const MAX_SIDEBAR_TEXT_LENGTH = 1800;

export default defineContentScript({
  matches: ['<all_urls>'],
  runAt: 'document_idle',
  main() {
    // Prevent duplicate listeners on hot reload or programmatic re-injection
    const globalAny = window as unknown as Record<string, unknown>;
    if (globalAny.__ANYSAIL_CONTENT_INITIALIZED__) return;
    globalAny.__ANYSAIL_CONTENT_INITIALIZED__ = true;

    interface TrackedElement {
      el: HTMLElement;
      frameChain: HTMLIFrameElement[];
    }

    const elementMap = new Map<number, TrackedElement>();
    let agentActive = false;

    function getFrameChainOffset(frameChain: HTMLIFrameElement[]): {
      x: number;
      y: number;
    } {
      let x = 0;
      let y = 0;
      for (const frame of frameChain) {
        const r = frame.getBoundingClientRect();
        x += r.left;
        y += r.top;
      }
      return { x, y };
    }

    function getTopViewportRect(el: HTMLElement, frameChain: HTMLIFrameElement[]) {
      const rect = el.getBoundingClientRect();
      const offset = getFrameChainOffset(frameChain);
      return {
        x: rect.left + offset.x,
        y: rect.top + offset.y,
        width: rect.width,
        height: rect.height,
        left: rect.left + offset.x,
        top: rect.top + offset.y,
        right: rect.right + offset.x,
        bottom: rect.bottom + offset.y,
      };
    }

    function notifyInterrupt(reason: string) {
      if (!agentActive) return;
      setOverlay(false);
      clearHighlights();
      const msg: ContentToBackgroundMessage = {
        type: 'CS_USER_INTERRUPT',
        reason,
      };
      chrome.runtime.sendMessage(msg).catch(() => {});
    }

    // Instant override: Esc key or genuine user click outside AnySail's own banner
    window.addEventListener(
      'keydown',
      (event) => {
        if (!agentActive) return;
        if (event.key === 'Escape' && event.isTrusted) {
          notifyInterrupt('已按 Esc 接管控制权');
        }
      },
      true
    );

    window.addEventListener(
      'pointerdown',
      (event) => {
        if (!agentActive || !event.isTrusted) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest(`#${OVERLAY_ROOT_ID}`)) return;
        notifyInterrupt('你已点击页面，控制权已交还');
      },
      true
    );

    function isElementVisible(el: HTMLElement): boolean {
      const view = el.ownerDocument?.defaultView ?? window;
      const style = view.getComputedStyle(el);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        parseFloat(style.opacity) === 0
      ) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 1 && rect.height > 1;
    }

    function isInteractiveElement(el: HTMLElement): boolean {
      if (el.closest(`#${OVERLAY_ROOT_ID}`) || el.closest(`#${SOM_ROOT_ID}`)) {
        return false;
      }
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
      const tabIndex = el.getAttribute('tabindex');
      if (tabIndex !== null && tabIndex !== '-1') return true;
      if (typeof el.onclick === 'function' || el.hasAttribute('onclick')) return true;
      return false;
    }

    function getCleanLabel(el: HTMLElement): string {
      const raw = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      return redactSensitiveText(raw).slice(0, 140);
    }

    function clearHighlights() {
      document.getElementById(SOM_ROOT_ID)?.remove();
    }

    function renderHighlights(elements: InteractiveElementInfo[]) {
      clearHighlights();
      const container = document.createElement('div');
      container.id = SOM_ROOT_ID;
      container.style.cssText =
        'position:fixed;inset:0;pointer-events:none;z-index:2147483645;font-family:-apple-system,BlinkMacSystemFont,sans-serif;';

      for (const el of elements) {
        if (!el.inViewport) continue;
        const badge = document.createElement('div');
        badge.textContent = String(el.id);
        const left = Math.max(4, Math.min(window.innerWidth - 26, Math.round(el.rect.x) - 2));
        const top = Math.max(4, Math.min(window.innerHeight - 18, Math.round(el.rect.y) - 6));
        badge.style.cssText = [
          'position:fixed',
          `left:${left}px`,
          `top:${top}px`,
          'background:#1d4ed8',
          'color:#ffffff',
          'font-size:10px',
          'font-weight:700',
          'line-height:1',
          'padding:2px 4px',
          'border-radius:4px',
          'box-shadow:0 1px 4px rgba(0,0,0,0.35)',
          'border:1px solid rgba(255,255,255,0.85)',
        ].join(';');
        container.appendChild(badge);
      }

      document.documentElement.appendChild(container);
    }

    function setOverlay(active: boolean, statusText?: string) {
      agentActive = active;
      const existing = document.getElementById(OVERLAY_ROOT_ID);
      if (!active) {
        existing?.remove();
        clearHighlights();
        return;
      }

      if (existing) {
        const textNode = existing.querySelector('[data-anysail-status]');
        if (textNode && statusText) {
          textNode.textContent = statusText;
        }
        return;
      }

      const root = document.createElement('div');
      root.id = OVERLAY_ROOT_ID;
      root.style.cssText = [
        'position:fixed',
        'inset:0',
        'pointer-events:none',
        'z-index:2147483646',
        'box-sizing:border-box',
        'border-radius:12px',
        'border:2.5px solid rgba(0,113,227,0.78)',
        'box-shadow:inset 0 0 22px rgba(0,113,227,0.14)',
        'font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif',
      ].join(';');

      const pill = document.createElement('div');
      pill.style.cssText = [
        'position:fixed',
        'top:14px',
        'left:50%',
        'transform:translateX(-50%)',
        'pointer-events:auto',
        'display:flex',
        'align-items:center',
        'gap:10px',
        'background:rgba(255,255,255,0.68)',
        'backdrop-filter:blur(24px) saturate(190%)',
        '-webkit-backdrop-filter:blur(24px) saturate(190%)',
        'color:#1d1d1f',
        'padding:6px 8px 6px 14px',
        'border-radius:999px',
        'box-shadow:0 2px 8px rgba(0,0,0,0.08),0 14px 36px rgba(0,0,0,0.14),inset 0 1px 0 rgba(255,255,255,0.9)',
        'border:0.5px solid rgba(0,0,0,0.08)',
        'font-size:12px',
        'font-weight:500',
        'letter-spacing:-0.01em',
        'line-height:1.2',
      ].join(';');

      const dot = document.createElement('span');
      dot.style.cssText =
        'width:7px;height:7px;border-radius:999px;background:#30d158;display:inline-block;flex-shrink:0;box-shadow:0 0 0 3px rgba(48,209,88,0.22);';

      const label = document.createElement('span');
      label.setAttribute('data-anysail-status', 'true');
      label.textContent = statusText || 'AnySail 正在操作，按 Esc 接管';

      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.textContent = '停止';
      stopBtn.style.cssText = [
        'background:#ff3b30',
        'color:#ffffff',
        'border:none',
        'border-radius:999px',
        'padding:4px 11px',
        'font-size:11px',
        'font-weight:600',
        'cursor:pointer',
      ].join(';');
      stopBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        notifyInterrupt('已手动停止操作');
      });

      pill.append(dot, label, stopBtn);
      root.appendChild(pill);
      document.documentElement.appendChild(root);
    }

    function extractTextFromRoot(rootEl: Node, limit: number, maxDepth = 5): string {
      const chunks: string[] = [];
      let total = 0;
      let lastChunk = '';

      function walk(node: Node, depth: number) {
        if (total >= limit || depth > maxDepth) return;

        if (node.nodeType === Node.TEXT_NODE) {
          const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
          if (text && text !== lastChunk) {
            chunks.push(text);
            lastChunk = text;
            total += text.length + 1;
          }
          return;
        }

        if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
          return;
        }

        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as HTMLElement;
          const tag = el.tagName.toLowerCase();
          if (['script', 'style', 'noscript', 'svg', 'template'].includes(tag)) {
            return;
          }
          if (el.id === OVERLAY_ROOT_ID || el.id === SOM_ROOT_ID) {
            return;
          }

          // Traverse open Shadow DOM if present
          if (el.shadowRoot) {
            for (const child of Array.from(el.shadowRoot.childNodes)) {
              walk(child, depth + 1);
              if (total >= limit) return;
            }
          }

          // Traverse same-origin iframe content if visible
          if (tag === 'iframe') {
            try {
              const iframe = el as HTMLIFrameElement;
              const doc = iframe.contentDocument;
              if (doc?.body && isElementVisible(iframe)) {
                walk(doc.body, depth + 1);
              }
            } catch {
              // Cross-origin iframe — skip cleanly
            }
            return;
          }
        }

        for (const child of Array.from(node.childNodes)) {
          walk(child, depth);
          if (total >= limit) return;
        }
      }

      walk(rootEl, 0);
      return redactSensitiveText(chunks.join(' ')).slice(0, limit);
    }

    function extractPageText(): string {
      const parts: string[] = [];

      // Surface sidebar / metadata cards first (e.g. GitHub About/Stars/Releases/License, Wiki infobox)
      const sidebarCandidates = Array.from(
        document.querySelectorAll<HTMLElement>(
          'aside, [class*="Layout-sidebar"], [class*="infobox"], [role="complementary"]'
        )
      ).filter((el) => isElementVisible(el));

      if (sidebarCandidates.length > 0) {
        const sidebarText = sidebarCandidates
          .map((el) => extractTextFromRoot(el, MAX_SIDEBAR_TEXT_LENGTH))
          .filter(Boolean)
          .join(' | ')
          .slice(0, MAX_SIDEBAR_TEXT_LENGTH);
        if (sidebarText) {
          parts.push(`[Sidebar / Key Metadata] ${sidebarText}`);
        }
      }

      const remainingBudget = Math.max(3000, MAX_TEXT_LENGTH - parts.join('\n').length);
      const bodyText = extractTextFromRoot(
        document.body || document.documentElement,
        remainingBudget
      );
      if (bodyText) {
        parts.push(bodyText);
      }

      return parts.join('\n\n').slice(0, MAX_TEXT_LENGTH);
    }

    const INTERACTIVE_SELECTOR =
      'a,button,input,textarea,select,summary,[role],[tabindex],[onclick],[contenteditable="true"]';

    function collectInteractiveDeep(
      root: Document | ShadowRoot,
      frameChain: HTMLIFrameElement[],
      out: TrackedElement[],
      seen: Set<HTMLElement>,
      depth = 0
    ) {
      if (depth > 5 || out.length >= MAX_ELEMENTS * 4) return;

      const directMatches = Array.from(
        root.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)
      );
      for (const el of directMatches) {
        if (seen.has(el)) continue;
        seen.add(el);
        if (isInteractiveElement(el) && isElementVisible(el)) {
          out.push({ el, frameChain });
        }
      }

      // Walk descendants for open Shadow Roots & same-origin iframes
      const allNodes = Array.from(root.querySelectorAll<HTMLElement>('*'));
      for (const node of allNodes) {
        if (node.id === OVERLAY_ROOT_ID || node.id === SOM_ROOT_ID) continue;

        if (node.shadowRoot) {
          collectInteractiveDeep(node.shadowRoot, frameChain, out, seen, depth + 1);
        }

        if (node.tagName.toLowerCase() === 'iframe') {
          try {
            const iframe = node as HTMLIFrameElement;
            const doc = iframe.contentDocument;
            if (doc && isElementVisible(iframe)) {
              collectInteractiveDeep(
                doc,
                [...frameChain, iframe],
                out,
                seen,
                depth + 1
              );
            }
          } catch {
            // Cross-origin iframe — skip cleanly
          }
        }
      }
    }

    function captureSnapshot(highlight: boolean): PageSnapshot {
      elementMap.clear();
      const allCandidates: TrackedElement[] = [];
      collectInteractiveDeep(document, [], allCandidates, new Set());

      const viewportH = window.innerHeight;
      const viewportW = window.innerWidth;
      const inView: TrackedElement[] = [];
      const outView: TrackedElement[] = [];

      for (const entry of allCandidates) {
        const rect = getTopViewportRect(entry.el, entry.frameChain);
        const visibleInViewport =
          rect.bottom >= 0 &&
          rect.top <= viewportH &&
          rect.right >= 0 &&
          rect.left <= viewportW;
        if (visibleInViewport) {
          inView.push(entry);
        } else {
          outView.push(entry);
        }
      }

      const ordered = [...inView, ...outView].slice(0, MAX_ELEMENTS);
      const elements: InteractiveElementInfo[] = [];
      let redactedCount = 0;

      ordered.forEach((entry, idx) => {
        const { el, frameChain } = entry;
        const id = idx + 1;
        elementMap.set(id, entry);

        const tag = el.tagName.toLowerCase();
        const rect = getTopViewportRect(el, frameChain);
        const inViewport =
          rect.bottom >= 0 &&
          rect.top <= viewportH &&
          rect.right >= 0 &&
          rect.left <= viewportW;

        const inputEl = el as HTMLInputElement;
        const type = tag === 'input' ? inputEl.type || 'text' : undefined;
        const autocomplete = el.getAttribute('autocomplete') ?? undefined;
        const name = el.getAttribute('name') ?? undefined;
        const ariaLabel = el.getAttribute('aria-label') ?? undefined;
        const placeholder = el.getAttribute('placeholder') ?? undefined;

        const sensitive =
          (tag === 'input' || tag === 'textarea' || el.isContentEditable) &&
          isSensitiveFieldMeta({
            tag,
            type,
            autocomplete,
            name,
            id: el.id,
            ariaLabel,
            placeholder,
          });

        if (sensitive) redactedCount += 1;

        let value: string | undefined;
        if (tag === 'input' || tag === 'textarea' || tag === 'select') {
          if (sensitive) {
            value = '[REDACTED_SENSITIVE_FIELD]';
          } else if (type !== 'checkbox' && type !== 'radio') {
            value = redactSensitiveText(inputEl.value ?? '').slice(0, 120);
          }
        }

        elements.push({
          id,
          tag,
          role: el.getAttribute('role') ?? undefined,
          type,
          text: getCleanLabel(el),
          placeholder: placeholder?.slice(0, 80),
          ariaLabel: ariaLabel?.slice(0, 80),
          name: name?.slice(0, 60),
          href:
            tag === 'a'
              ? (el as HTMLAnchorElement).href?.slice(0, 200)
              : undefined,
          value,
          checked:
            tag === 'input' && (type === 'checkbox' || type === 'radio')
              ? inputEl.checked
              : undefined,
          disabled: Boolean((el as HTMLButtonElement).disabled) || undefined,
          redacted: sensitive || undefined,
          inViewport,
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
        });
      });

      if (highlight && agentActive) {
        renderHighlights(elements);
      } else {
        clearHighlights();
      }

      return {
        url: window.location.href,
        title: document.title,
        scrollY: Math.round(window.scrollY),
        scrollHeight: Math.round(document.documentElement.scrollHeight),
        viewportHeight: viewportH,
        viewportWidth: viewportW,
        textExcerpt: extractPageText(),
        elements,
        redactedCount,
        capturedAt: Date.now(),
      };
    }

    function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
      const view = el.ownerDocument?.defaultView ?? window;
      const isTextArea = el.tagName.toLowerCase() === 'textarea';
      const proto = isTextArea
        ? view.HTMLTextAreaElement?.prototype ?? HTMLTextAreaElement.prototype
        : view.HTMLInputElement?.prototype ?? HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      if (descriptor?.set) {
        descriptor.set.call(el, value);
      } else {
        el.value = value;
      }
    }

    function executePrepareElement(
      elementId: number,
      focus = false,
      clearValue = false
    ): ContentScriptResponse {
      const entry = elementMap.get(elementId);
      const el = entry?.el;
      if (!entry || !el || !el.isConnected) {
        return { ok: false, error: `找不到元素 [${elementId}]，请先重新获取页面状态` };
      }
      el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      if (focus) {
        el.focus({ preventScroll: true });
      }
      if (clearValue) {
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea') {
          setNativeValue(el as HTMLInputElement | HTMLTextAreaElement, '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (el.isContentEditable) {
          el.textContent = '';
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: '' }));
        }
      }
      const rect = getTopViewportRect(el, entry.frameChain);
      return {
        ok: true,
        point: {
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
        },
      };
    }

    function executeClick(elementId: number): ContentScriptResponse {
      const entry = elementMap.get(elementId);
      const el = entry?.el;
      if (!entry || !el || !el.isConnected) {
        return { ok: false, error: `找不到元素 [${elementId}]，请先重新获取页面状态` };
      }
      el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      el.focus({ preventScroll: true });
      const rect = el.getBoundingClientRect();
      const clientX = rect.left + rect.width / 2;
      const clientY = rect.top + rect.height / 2;
      const view = el.ownerDocument?.defaultView ?? window;
      const eventInit: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        view,
      };
      el.dispatchEvent(new MouseEvent('mouseover', eventInit));
      el.dispatchEvent(new MouseEvent('mousedown', eventInit));
      el.dispatchEvent(new MouseEvent('mouseup', eventInit));
      el.click();
      return { ok: true, message: `已点击元素 [${elementId}]` };
    }

    function executeType(
      elementId: number,
      text: string,
      clearFirst = true,
      pressEnter = false
    ): ContentScriptResponse {
      const entry = elementMap.get(elementId);
      const el = entry?.el;
      if (!entry || !el || !el.isConnected) {
        return { ok: false, error: `找不到元素 [${elementId}]，请先重新获取页面状态` };
      }
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      el.focus({ preventScroll: true });

      const tag = el.tagName.toLowerCase();
      if (tag === 'input' || tag === 'textarea') {
        const inputEl = el as HTMLInputElement | HTMLTextAreaElement;
        const nextVal = clearFirst ? text : `${inputEl.value}${text}`;
        setNativeValue(inputEl, nextVal);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (el.isContentEditable) {
        el.textContent = clearFirst ? text : `${el.textContent ?? ''}${text}`;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text }));
      } else {
        return { ok: false, error: `元素 [${elementId}] 不是可输入控件` };
      }

      if (pressEnter) {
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

      return { ok: true, message: `已向元素 [${elementId}] 输入文本` };
    }

    function executeSelect(elementId: number, value: string): ContentScriptResponse {
      const entry = elementMap.get(elementId);
      const el = entry?.el;
      if (!entry || !el || el.tagName.toLowerCase() !== 'select') {
        return { ok: false, error: `元素 [${elementId}] 不是下拉选择框 (<select>)` };
      }
      const selectEl = el as HTMLSelectElement;
      selectEl.scrollIntoView({ behavior: 'instant', block: 'center' });
      const targetLower = value.trim().toLowerCase();
      const option = Array.from(selectEl.options).find(
        (opt) =>
          opt.value.toLowerCase() === targetLower ||
          opt.text.trim().toLowerCase() === targetLower ||
          opt.text.trim().toLowerCase().includes(targetLower)
      );
      if (!option) {
        return {
          ok: false,
          error: `下拉框 [${elementId}] 中未找到选项 "${value}"`,
        };
      }
      selectEl.value = option.value;
      selectEl.dispatchEvent(new Event('input', { bubbles: true }));
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, message: `已选择 "${option.text.trim()}"` };
    }

    function executeScroll(
      direction: 'up' | 'down' | 'top' | 'bottom',
      amount?: number
    ): ContentScriptResponse {
      const step = amount ?? Math.round(window.innerHeight * 0.8);
      if (direction === 'top') {
        window.scrollTo({ top: 0, behavior: 'instant' });
      } else if (direction === 'bottom') {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      } else if (direction === 'up') {
        window.scrollBy({ top: -step, behavior: 'instant' });
      } else {
        window.scrollBy({ top: step, behavior: 'instant' });
      }
      return {
        ok: true,
        message: `页面已滚动（当前 scrollY=${Math.round(window.scrollY)}/${Math.round(document.documentElement.scrollHeight)}）`,
      };
    }

    function executePressKey(key: string): ContentScriptResponse {
      const target = (document.activeElement as HTMLElement | null) ?? document.body;
      const init: KeyboardEventInit = { key, bubbles: true, cancelable: true };
      target.dispatchEvent(new KeyboardEvent('keydown', init));
      target.dispatchEvent(new KeyboardEvent('keyup', init));
      return { ok: true, message: `已发送按键 ${key}` };
    }

    chrome.runtime.onMessage.addListener(
      (message: ContentScriptAction, _sender, sendResponse) => {
        if (!message || typeof message !== 'object' || !('type' in message)) return;
        try {
          switch (message.type) {
            case 'CS_PING':
              sendResponse({ ok: true, message: 'pong' } satisfies ContentScriptResponse);
              return;
            case 'CS_SET_OVERLAY':
              setOverlay(message.active, message.statusText);
              sendResponse({ ok: true } satisfies ContentScriptResponse);
              return;
            case 'CS_CLEAR_HIGHLIGHTS':
              clearHighlights();
              sendResponse({ ok: true } satisfies ContentScriptResponse);
              return;
            case 'CS_GET_SNAPSHOT':
              sendResponse({
                ok: true,
                snapshot: captureSnapshot(message.highlight),
              } satisfies ContentScriptResponse);
              return;
            case 'CS_PREPARE_ELEMENT':
              sendResponse(
                executePrepareElement(
                  message.elementId,
                  Boolean(message.focus),
                  Boolean(message.clearValue)
                )
              );
              return;
            case 'CS_CLICK':
              sendResponse(executeClick(message.elementId));
              return;
            case 'CS_TYPE':
              sendResponse(
                executeType(
                  message.elementId,
                  message.text,
                  message.clearFirst ?? true,
                  message.pressEnter ?? false
                )
              );
              return;
            case 'CS_SELECT':
              sendResponse(executeSelect(message.elementId, message.value));
              return;
            case 'CS_SCROLL':
              sendResponse(executeScroll(message.direction, message.amount));
              return;
            case 'CS_PRESS_KEY':
              sendResponse(executePressKey(message.key));
              return;
          }
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          } satisfies ContentScriptResponse);
        }
      }
    );
  },
});
