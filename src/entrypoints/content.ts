import {
  buildStableSelectorFromMeta,
  type RecordedEvent,
} from '@/core/recorder/generator';
import { isSensitiveFieldMeta, redactSensitiveText } from '@/core/safety/redact';
import type {
  ContentScriptAction,
  ContentScriptResponse,
  ContentToBackgroundMessage,
  VirtualCursorEffect,
} from '@/shared/messages';
import type { InteractiveElementInfo, PageSnapshot } from '@/shared/types';

const OVERLAY_ROOT_ID = 'anysail-overlay-root';
const SOM_ROOT_ID = 'anysail-som-root';
const CURSOR_ROOT_ID = 'anysail-cursor-root';
const RECORDER_ROOT_ID = 'anysail-recorder-root';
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
    let suppressInterruptUntil = 0;

    // Virtual cursor state (Shadow DOM isolated)
    let cursorPos: { x: number; y: number } | null = null;
    let cursorResetTimer: ReturnType<typeof setTimeout> | null = null;

    function sleep(ms: number): Promise<void> {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }

    function removeVirtualCursor() {
      if (cursorResetTimer) {
        clearTimeout(cursorResetTimer);
        cursorResetTimer = null;
      }
      document.getElementById(CURSOR_ROOT_ID)?.remove();
      cursorPos = null;
    }

    function ensureVirtualCursor(): {
      host: HTMLDivElement;
      wrap: HTMLDivElement;
      svg: SVGSVGElement;
      badge: HTMLDivElement;
      rippleLayer: HTMLDivElement;
    } {
      let host = document.getElementById(CURSOR_ROOT_ID) as HTMLDivElement | null;
      if (host?.shadowRoot) {
        return {
          host,
          wrap: host.shadowRoot.querySelector('.as-cursor-wrap') as HTMLDivElement,
          svg: host.shadowRoot.querySelector('.as-cursor-svg') as SVGSVGElement,
          badge: host.shadowRoot.querySelector('.as-cursor-badge') as HTMLDivElement,
          rippleLayer: host.shadowRoot.querySelector('.as-ripple-layer') as HTMLDivElement,
        };
      }

      host = document.createElement('div');
      host.id = CURSOR_ROOT_ID;
      host.style.cssText =
        'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          @keyframes as-ripple {
            0% { transform: translate(-50%, -50%) scale(0.25); opacity: 0.9; }
            100% { transform: translate(-50%, -50%) scale(2.4); opacity: 0; }
          }
          @keyframes as-scroll-bob {
            0%, 100% { transform: translateY(0); }
            50% { transform: translateY(var(--bob-y, 3px)); }
          }
          .as-ripple-layer {
            position: fixed;
            inset: 0;
            pointer-events: none;
          }
          .as-ripple {
            position: fixed;
            width: 24px;
            height: 24px;
            border-radius: 999px;
            border: 2px solid rgba(0, 113, 227, 0.88);
            background: rgba(0, 113, 227, 0.18);
            box-shadow: 0 0 12px rgba(0, 113, 227, 0.35);
            pointer-events: none;
            animation: as-ripple 380ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
          }
          .as-cursor-wrap {
            position: fixed;
            left: 0;
            top: 0;
            pointer-events: none;
            will-change: transform, opacity;
            transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease;
            opacity: 0;
          }
          .as-cursor-wrap.visible {
            opacity: 1;
          }
          .as-cursor-svg {
            display: block;
            width: 22px;
            height: 22px;
            margin-left: -2px;
            margin-top: -1px;
            filter: drop-shadow(0 2px 5px rgba(0, 0, 0, 0.28));
            transform-origin: 2px 2px;
            transition: transform 110ms cubic-bezier(0.22, 1, 0.36, 1);
          }
          .as-cursor-svg.pressing {
            transform: scale(0.84);
          }
          .as-cursor-svg.scrolling {
            animation: as-scroll-bob 260ms ease-in-out 2;
          }
          .as-cursor-badge {
            position: absolute;
            left: 16px;
            top: 16px;
            white-space: nowrap;
            padding: 2.5px 8px;
            border-radius: 999px;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
            font-size: 10.5px;
            font-weight: 600;
            letter-spacing: -0.01em;
            line-height: 1.35;
            color: #ffffff;
            background: linear-gradient(135deg, rgba(0, 113, 227, 0.94), rgba(94, 92, 230, 0.92));
            box-shadow: 0 3px 10px rgba(0, 113, 227, 0.32), inset 0 0.5px 0 rgba(255, 255, 255, 0.45);
            backdrop-filter: blur(8px);
          }
        </style>
        <div class="as-ripple-layer"></div>
        <div class="as-cursor-wrap">
          <svg class="as-cursor-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M4.5 3.2L19.6 11.4L12.7 13.4L9.7 19.9L4.5 3.2Z" fill="#111827" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>
          </svg>
          <div class="as-cursor-badge">AnySail</div>
        </div>
      `;
      document.documentElement.appendChild(host);

      return {
        host,
        wrap: shadow.querySelector('.as-cursor-wrap') as HTMLDivElement,
        svg: shadow.querySelector('.as-cursor-svg') as SVGSVGElement,
        badge: shadow.querySelector('.as-cursor-badge') as HTMLDivElement,
        rippleLayer: shadow.querySelector('.as-ripple-layer') as HTMLDivElement,
      };
    }

    function moveVirtualCursor(
      x: number,
      y: number,
      effect: VirtualCursorEffect = 'move',
      label?: string,
      suppressInterruptMs?: number
    ): number {
      if (suppressInterruptMs && suppressInterruptMs > 0) {
        suppressInterruptUntil = Math.max(
          suppressInterruptUntil,
          Date.now() + suppressInterruptMs
        );
      }

      const clampedX = Math.max(4, Math.min(window.innerWidth - 4, Math.round(x)));
      const clampedY = Math.max(4, Math.min(window.innerHeight - 4, Math.round(y)));
      const { wrap, svg, badge, rippleLayer } = ensureVirtualCursor();

      const startPos = cursorPos ?? {
        x: Math.round(window.innerWidth * 0.52),
        y: Math.round(Math.min(110, window.innerHeight * 0.16)),
      };
      const dist = Math.hypot(clampedX - startPos.x, clampedY - startPos.y);
      const durationMs = Math.max(110, Math.min(220, Math.round(95 + dist * 0.14)));

      if (!cursorPos) {
        wrap.style.transition = 'none';
        wrap.style.transform = `translate3d(${startPos.x}px, ${startPos.y}px, 0)`;
        // Force style flush so initial glide animates smoothly from startPos
        void wrap.getBoundingClientRect();
      }

      wrap.style.transition = `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease`;
      wrap.classList.add('visible');
      wrap.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;
      cursorPos = { x: clampedX, y: clampedY };

      const effectLabel =
        label ??
        (effect === 'click'
          ? '点击'
          : effect === 'type'
            ? '输入'
            : effect === 'scroll_up'
              ? '↑ 向上滚动'
              : effect === 'scroll_down'
                ? '↓ 向下滚动'
                : 'AnySail');
      badge.textContent = effectLabel;

      svg.classList.remove('pressing', 'scrolling');
      if (effect === 'click') {
        setTimeout(() => {
          svg.classList.add('pressing');
          const ripple = document.createElement('div');
          ripple.className = 'as-ripple';
          ripple.style.left = `${clampedX}px`;
          ripple.style.top = `${clampedY}px`;
          rippleLayer.appendChild(ripple);
          setTimeout(() => {
            svg.classList.remove('pressing');
          }, 120);
          setTimeout(() => ripple.remove(), 420);
        }, Math.max(40, durationMs - 40));
      } else if (effect === 'scroll_up' || effect === 'scroll_down') {
        svg.style.setProperty('--bob-y', effect === 'scroll_up' ? '-4px' : '4px');
        void svg.getBoundingClientRect();
        svg.classList.add('scrolling');
      }

      if (cursorResetTimer) clearTimeout(cursorResetTimer);
      cursorResetTimer = setTimeout(() => {
        badge.textContent = 'AnySail';
        svg.classList.remove('pressing', 'scrolling');
      }, durationMs + 520);

      return durationMs;
    }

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
        if (Date.now() < suppressInterruptUntil) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest(`#${OVERLAY_ROOT_ID}`) || target?.closest(`#${CURSOR_ROOT_ID}`)) return;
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
      if (
        el.closest(`#${OVERLAY_ROOT_ID}`) ||
        el.closest(`#${SOM_ROOT_ID}`) ||
        el.closest(`#${CURSOR_ROOT_ID}`) ||
        el.closest(`#${RECORDER_ROOT_ID}`)
      ) {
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

    function formatOverlayStatus(raw?: string): string {
      const text = (raw ?? '').trim();
      if (!text) return 'AnySail 正在操作页面';
      return text.replace(/[，,]\s*按\s*Esc\s*接管\s*$/i, '').trim() || 'AnySail 正在操作页面';
    }

    function setOverlay(active: boolean, statusText?: string) {
      agentActive = active;
      const existing = document.getElementById(OVERLAY_ROOT_ID);
      if (!active) {
        existing?.remove();
        clearHighlights();
        removeVirtualCursor();
        return;
      }

      const cleanStatus = formatOverlayStatus(statusText);

      if (existing?.shadowRoot) {
        const textNode = existing.shadowRoot.querySelector('[data-anysail-status]');
        if (textNode && statusText) {
          textNode.textContent = cleanStatus;
        }
        return;
      }
      existing?.remove();

      const host = document.createElement('div');
      host.id = OVERLAY_ROOT_ID;
      host.style.cssText =
        'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
      const shadow = host.attachShadow({ mode: 'open' });

      shadow.innerHTML = `
        <style>
          @keyframes as-frame-breathe {
            0%, 100% {
              box-shadow:
                inset 0 0 0 2.5px rgba(0, 122, 255, 0.72),
                inset 0 0 24px rgba(59, 130, 246, 0.16),
                inset 0 0 48px rgba(99, 102, 241, 0.08);
            }
            50% {
              box-shadow:
                inset 0 0 0 2.5px rgba(99, 102, 241, 0.85),
                inset 0 0 32px rgba(99, 102, 241, 0.22),
                inset 0 0 60px rgba(0, 122, 255, 0.12);
            }
          }
          @keyframes as-dock-in {
            0% {
              opacity: 0;
              transform: translateX(-50%) translateY(12px) scale(0.96);
            }
            100% {
              opacity: 1;
              transform: translateX(-50%) translateY(0) scale(1);
            }
          }
          @keyframes as-orb-pulse {
            0%, 100% {
              box-shadow: 0 0 0 0 rgba(79, 134, 255, 0.45), 0 2px 8px rgba(0, 113, 227, 0.38);
            }
            50% {
              box-shadow: 0 0 0 5px rgba(79, 134, 255, 0), 0 2px 12px rgba(124, 92, 255, 0.48);
            }
          }
          @keyframes as-shimmer {
            0% { background-position: 180% 0; }
            100% { background-position: -180% 0; }
          }
          .as-frame {
            position: fixed;
            inset: 0;
            pointer-events: none;
            border-radius: 10px;
            animation: as-frame-breathe 2.8s ease-in-out infinite;
          }
          .as-dock {
            position: fixed;
            left: 50%;
            bottom: 20px;
            transform: translateX(-50%);
            pointer-events: auto;
            display: inline-flex;
            align-items: center;
            gap: 10px;
            max-width: calc(100vw - 32px);
            padding: 7px 8px 7px 10px;
            border-radius: 999px;
            background: rgba(18, 20, 26, 0.84);
            backdrop-filter: blur(22px) saturate(180%);
            -webkit-backdrop-filter: blur(22px) saturate(180%);
            border: 1px solid rgba(255, 255, 255, 0.14);
            box-shadow:
              0 12px 34px rgba(0, 0, 0, 0.34),
              0 2px 8px rgba(0, 0, 0, 0.22),
              inset 0 1px 0 rgba(255, 255, 255, 0.18);
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
            color: rgba(255, 255, 255, 0.94);
            animation: as-dock-in 220ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
            transition: top 200ms cubic-bezier(0.22, 1, 0.36, 1), bottom 200ms cubic-bezier(0.22, 1, 0.36, 1);
            user-select: none;
          }
          .as-dock.at-top {
            bottom: auto;
            top: 16px;
          }
          .as-orb {
            width: 24px;
            height: 24px;
            border-radius: 999px;
            flex-shrink: 0;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            background: linear-gradient(135deg, #0082fb 0%, #4f86ff 52%, #7c5cff 100%);
            animation: as-orb-pulse 2s ease-in-out infinite;
          }
          .as-status {
            font-size: 12.5px;
            font-weight: 500;
            letter-spacing: -0.01em;
            line-height: 1.25;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            max-width: 320px;
            background: linear-gradient(
              90deg,
              rgba(255, 255, 255, 0.78) 0%,
              rgba(255, 255, 255, 1) 45%,
              rgba(186, 214, 255, 0.95) 55%,
              rgba(255, 255, 255, 0.78) 100%
            );
            background-size: 220% 100%;
            -webkit-background-clip: text;
            background-clip: text;
            color: transparent;
            animation: as-shimmer 3.2s linear infinite;
          }
          .as-sep {
            width: 1px;
            height: 14px;
            background: rgba(255, 255, 255, 0.14);
            flex-shrink: 0;
          }
          .as-kbd {
            font-size: 10px;
            font-weight: 600;
            letter-spacing: 0.02em;
            line-height: 1;
            padding: 3.5px 6px;
            border-radius: 6px;
            color: rgba(255, 255, 255, 0.72);
            background: rgba(255, 255, 255, 0.08);
            border: 0.5px solid rgba(255, 255, 255, 0.14);
            flex-shrink: 0;
          }
          .as-pos-btn {
            width: 24px;
            height: 24px;
            border: none;
            border-radius: 999px;
            background: transparent;
            color: rgba(255, 255, 255, 0.62);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            padding: 0;
            flex-shrink: 0;
            transition: background 150ms ease, color 150ms ease;
          }
          .as-pos-btn:hover {
            background: rgba(255, 255, 255, 0.12);
            color: #ffffff;
          }
          .as-stop-btn {
            display: inline-flex;
            align-items: center;
            gap: 5px;
            border: none;
            border-radius: 999px;
            padding: 5px 12px;
            background: rgba(255, 255, 255, 0.94);
            color: #111318;
            font-size: 11.5px;
            font-weight: 600;
            letter-spacing: -0.01em;
            line-height: 1.2;
            cursor: pointer;
            flex-shrink: 0;
            transition: background 150ms ease, transform 120ms ease;
          }
          .as-stop-btn:hover {
            background: #ffffff;
            transform: scale(1.02);
          }
          .as-stop-btn:active {
            transform: scale(0.97);
          }
          .as-stop-sq {
            width: 7px;
            height: 7px;
            border-radius: 2px;
            background: #ff3b30;
            display: inline-block;
            flex-shrink: 0;
          }
        </style>
        <div class="as-frame"></div>
        <div class="as-dock" part="dock">
          <span class="as-orb" aria-hidden="true">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
              <path d="M12 3.5L19.5 18.5H12V3.5Z" fill="#FFFFFF"/>
              <path d="M10.5 7L5 18.5H10.5V7Z" fill="rgba(255,255,255,0.68)"/>
              <path d="M4 20.5H20" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round"/>
            </svg>
          </span>
          <span class="as-status" data-anysail-status="true"></span>
          <span class="as-sep" aria-hidden="true"></span>
          <span class="as-kbd" title="按 Esc 随时接管">Esc</span>
          <button type="button" class="as-pos-btn" data-anysail-flip="true" title="切换顶部或底部显示" aria-label="切换顶部或底部显示">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 19V5"/>
              <path d="M5 12l7-7 7 7"/>
            </svg>
          </button>
          <button type="button" class="as-stop-btn" data-anysail-stop="true">
            <span class="as-stop-sq" aria-hidden="true"></span>
            <span>接管</span>
          </button>
        </div>
      `;

      const statusEl = shadow.querySelector('[data-anysail-status]') as HTMLElement;
      statusEl.textContent = cleanStatus;

      const dockEl = shadow.querySelector('.as-dock') as HTMLElement;
      const flipBtn = shadow.querySelector('[data-anysail-flip]') as HTMLButtonElement;
      flipBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isTop = dockEl.classList.toggle('at-top');
        flipBtn.style.transform = isTop ? 'rotate(180deg)' : 'rotate(0deg)';
      });

      const stopBtn = shadow.querySelector('[data-anysail-stop]') as HTMLButtonElement;
      stopBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        notifyInterrupt('已手动停止操作');
      });

      document.documentElement.appendChild(host);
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
          if (
            el.id === OVERLAY_ROOT_ID ||
            el.id === SOM_ROOT_ID ||
            el.id === CURSOR_ROOT_ID
          ) {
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

    function extractViewportText(limit = 2200): string {
      const viewportH = window.innerHeight;
      const viewportW = window.innerWidth;
      const chunks: string[] = [];
      let total = 0;
      let lastChunk = '';

      const pushText = (raw: string) => {
        const text = raw.replace(/\s+/g, ' ').trim();
        if (!text || text === lastChunk) return;
        chunks.push(text);
        lastChunk = text;
        total += text.length + 1;
      };

      // Prioritize visible modal dialogs first (login, checkout, confirm popups)
      const modals = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"], dialog[open]')
      ).filter((m) => isElementVisible(m));
      for (const modal of modals) {
        const txt = extractTextFromRoot(modal, 600, 4);
        if (txt) pushText(`[Dialog] ${txt}`);
      }

      const walker = document.createTreeWalker(
        document.body || document.documentElement,
        NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            const tag = parent.tagName.toLowerCase();
            if (['script', 'style', 'noscript', 'svg', 'template'].includes(tag)) {
              return NodeFilter.FILTER_REJECT;
            }
            if (
              parent.closest(`#${OVERLAY_ROOT_ID}`) ||
              parent.closest(`#${SOM_ROOT_ID}`) ||
              parent.closest(`#${CURSOR_ROOT_ID}`)
            ) {
              return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
          },
        }
      );

      let current: Node | null = walker.nextNode();
      let visited = 0;
      while (current && total < limit && visited < 1600) {
        visited += 1;
        const raw = current.textContent?.trim();
        if (raw) {
          const parent = current.parentElement;
          if (parent && isElementVisible(parent)) {
            const r = parent.getBoundingClientRect();
            if (r.bottom >= 0 && r.top <= viewportH && r.right >= 0 && r.left <= viewportW) {
              pushText(raw);
            }
          }
        }
        current = walker.nextNode();
      }

      return redactSensitiveText(chunks.join(' ')).slice(0, limit);
    }

    function isNavOrCategoryLink(el: HTMLElement): boolean {
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role')?.toLowerCase();
      if (tag !== 'a' && role !== 'link' && role !== 'menuitem') return false;
      if (el.closest('nav, header, footer, [role="navigation"], [role="menubar"]')) {
        return true;
      }
      // Detect dense category bars (e.g. e-commerce homepages) that use <ul>/<div> instead of <nav>
      const listContainer = el.closest('ul, ol') ?? el.parentElement;
      if (listContainer && listContainer !== document.body) {
        const siblingLinks = listContainer.querySelectorAll('a');
        if (siblingLinks.length >= 6) {
          let shortCount = 0;
          for (let i = 0; i < Math.min(siblingLinks.length, 12); i++) {
            const txt = (siblingLinks[i].textContent ?? '').trim();
            if (txt.length > 0 && txt.length <= 12) shortCount += 1;
          }
          if (shortCount >= 5) return true;
        }
      }
      return false;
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
          inNav: isNavOrCategoryLink(el) || undefined,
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

      const fullText = extractPageText();
      const viewportText = extractViewportText(2400);

      return {
        url: window.location.href,
        title: document.title,
        scrollY: Math.round(window.scrollY),
        scrollHeight: Math.round(document.documentElement.scrollHeight),
        viewportHeight: viewportH,
        viewportWidth: viewportW,
        textExcerpt: fullText,
        viewportTextExcerpt: viewportText || undefined,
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

    async function executeClick(elementId: number): Promise<ContentScriptResponse> {
      const entry = elementMap.get(elementId);
      const el = entry?.el;
      if (!entry || !el || !el.isConnected) {
        return { ok: false, error: `找不到元素 [${elementId}]，请先重新获取页面状态` };
      }
      el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      const topRect = getTopViewportRect(el, entry.frameChain);
      const topX = topRect.left + topRect.width / 2;
      const topY = topRect.top + topRect.height / 2;
      const glideMs = moveVirtualCursor(topX, topY, 'click', '点击');
      await sleep(Math.min(180, glideMs));

      if (!el.isConnected) {
        return { ok: false, error: `元素 [${elementId}] 已从页面移除` };
      }
      el.focus({ preventScroll: true });
      const rect = el.getBoundingClientRect();
      const clientX = rect.left + rect.width / 2;
      const clientY = rect.top + rect.height / 2;
      const view = el.ownerDocument?.defaultView ?? window;
      const pointerInit: PointerEventInit = {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        buttons: 1,
        view,
      };
      const mouseInit: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        button: 0,
        buttons: 1,
        view,
      };
      if (typeof view.PointerEvent === 'function') {
        el.dispatchEvent(new view.PointerEvent('pointerover', pointerInit));
        el.dispatchEvent(new view.PointerEvent('pointerenter', { ...pointerInit, bubbles: false }));
      }
      el.dispatchEvent(new MouseEvent('mouseover', mouseInit));
      if (typeof view.PointerEvent === 'function') {
        el.dispatchEvent(new view.PointerEvent('pointerdown', pointerInit));
      }
      el.dispatchEvent(new MouseEvent('mousedown', mouseInit));
      await sleep(45);
      if (typeof view.PointerEvent === 'function') {
        el.dispatchEvent(new view.PointerEvent('pointerup', { ...pointerInit, buttons: 0 }));
      }
      el.dispatchEvent(new MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));
      el.click();
      return {
        ok: true,
        message: `已点击元素 [${elementId}]`,
        point: { x: Math.round(topX), y: Math.round(topY) },
      };
    }

    async function executeType(
      elementId: number,
      text: string,
      clearFirst = true,
      pressEnter = false
    ): Promise<ContentScriptResponse> {
      const entry = elementMap.get(elementId);
      const el = entry?.el;
      if (!entry || !el || !el.isConnected) {
        return { ok: false, error: `找不到元素 [${elementId}]，请先重新获取页面状态` };
      }
      el.scrollIntoView({ behavior: 'instant', block: 'center' });
      const topRect = getTopViewportRect(el, entry.frameChain);
      const topX = topRect.left + topRect.width / 2;
      const topY = topRect.top + topRect.height / 2;
      const glideMs = moveVirtualCursor(topX, topY, 'type', '输入');
      await sleep(Math.min(160, glideMs));

      if (!el.isConnected) {
        return { ok: false, error: `元素 [${elementId}] 已从页面移除` };
      }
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

      return {
        ok: true,
        message: `已向元素 [${elementId}] 输入文本`,
        point: { x: Math.round(topX), y: Math.round(topY) },
      };
    }

    function executeSelect(elementId: number, value: string): ContentScriptResponse {
      const entry = elementMap.get(elementId);
      const el = entry?.el;
      if (!entry || !el || el.tagName.toLowerCase() !== 'select') {
        return { ok: false, error: `元素 [${elementId}] 不是下拉选择框 (<select>)` };
      }
      const selectEl = el as HTMLSelectElement;
      selectEl.scrollIntoView({ behavior: 'instant', block: 'center' });
      const topRect = getTopViewportRect(selectEl, entry.frameChain);
      moveVirtualCursor(
        topRect.left + topRect.width / 2,
        topRect.top + topRect.height / 2,
        'click',
        '选择'
      );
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

    function isScrollableOverflow(el: HTMLElement): boolean {
      const view = el.ownerDocument?.defaultView ?? window;
      const style = view.getComputedStyle(el);
      const oy = style.overflowY;
      return (
        (oy === 'auto' || oy === 'scroll' || oy === 'overlay') &&
        el.scrollHeight > el.clientHeight + 20 &&
        el.clientHeight >= 80
      );
    }

    function canScrollInDirection(
      el: HTMLElement | Element,
      direction: 'up' | 'down' | 'top' | 'bottom'
    ): boolean {
      if (el.scrollHeight <= el.clientHeight + 16) return false;
      if (direction === 'down') return el.scrollTop + el.clientHeight < el.scrollHeight - 4;
      if (direction === 'up') return el.scrollTop > 4;
      return true;
    }

    function findScrollableAncestor(
      startEl: HTMLElement,
      direction: 'up' | 'down' | 'top' | 'bottom'
    ): HTMLElement | null {
      let cur: HTMLElement | null = startEl;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (isScrollableOverflow(cur) && canScrollInDirection(cur, direction)) {
          return cur;
        }
        if (cur.parentElement) {
          cur = cur.parentElement;
        } else {
          const root = cur.getRootNode();
          cur = root instanceof ShadowRoot ? (root.host as HTMLElement) : null;
        }
      }
      return null;
    }

    function describeScrollContainer(el: HTMLElement): string {
      const role = el.getAttribute('role');
      const aria = el.getAttribute('aria-label');
      if (aria) return aria.slice(0, 30);
      if (role) return role;
      if (el.id) return `#${el.id.slice(0, 24)}`;
      return el.tagName.toLowerCase();
    }

    function getElementCenterPoint(el: HTMLElement): { x: number; y: number } {
      const r = el.getBoundingClientRect();
      const x = Math.max(
        20,
        Math.min(window.innerWidth - 20, Math.round(r.left + r.width / 2))
      );
      const y = Math.max(
        40,
        Math.min(window.innerHeight - 20, Math.round(r.top + r.height / 2))
      );
      return { x, y };
    }

    function findBestScrollTarget(
      direction: 'up' | 'down' | 'top' | 'bottom',
      elementId?: number
    ): {
      kind: 'window' | 'element';
      el?: HTMLElement;
      point: { x: number; y: number };
      label: string;
    } {
      const defaultPoint = {
        x: Math.round(window.innerWidth * 0.5),
        y: Math.round(window.innerHeight * 0.52),
      };

      // 1. Explicit element_id: find nearest scrollable container around that element
      if (elementId !== undefined) {
        const entry = elementMap.get(elementId);
        if (entry?.el && entry.el.isConnected) {
          const ancestor = findScrollableAncestor(entry.el, direction);
          if (ancestor) {
            return {
              kind: 'element',
              el: ancestor,
              point: getElementCenterPoint(ancestor),
              label: describeScrollContainer(ancestor),
            };
          }
        }
      }

      // 2. Active modal dialog with scrollable body takes priority
      const dialogs = Array.from(
        document.querySelectorAll<HTMLElement>('[role="dialog"], [aria-modal="true"], dialog[open]')
      ).filter((d) => isElementVisible(d));
      for (const dialog of dialogs.reverse()) {
        if (isScrollableOverflow(dialog) && canScrollInDirection(dialog, direction)) {
          return {
            kind: 'element',
            el: dialog,
            point: getElementCenterPoint(dialog),
            label: describeScrollContainer(dialog),
          };
        }
        const inner = Array.from(dialog.querySelectorAll<HTMLElement>('*')).find(
          (node) => isElementVisible(node) && isScrollableOverflow(node) && canScrollInDirection(node, direction)
        );
        if (inner) {
          return {
            kind: 'element',
            el: inner,
            point: getElementCenterPoint(inner),
            label: describeScrollContainer(inner),
          };
        }
      }

      // 3. Check if root document itself can scroll
      const rootScroller = document.scrollingElement ?? document.documentElement;
      const rootCanScroll = canScrollInDirection(rootScroller, direction);
      const htmlStyle = window.getComputedStyle(document.documentElement);
      const bodyStyle = document.body ? window.getComputedStyle(document.body) : null;
      const rootOverflowLocked =
        htmlStyle.overflowY === 'hidden' || bodyStyle?.overflowY === 'hidden';

      if (rootCanScroll && !rootOverflowLocked) {
        return { kind: 'window', point: defaultPoint, label: '页面' };
      }

      // 4. SPA / local container layout: pick the largest visible scrollable container
      const candidates = new Set<HTMLElement>();
      const samplePoints: Array<[number, number]> = [
        [window.innerWidth * 0.5, window.innerHeight * 0.5],
        [window.innerWidth * 0.5, window.innerHeight * 0.35],
        [window.innerWidth * 0.65, window.innerHeight * 0.5],
        [window.innerWidth * 0.35, window.innerHeight * 0.5],
      ];
      for (const [sx, sy] of samplePoints) {
        for (const node of document.elementsFromPoint(sx, sy)) {
          if (node instanceof HTMLElement) {
            const anc = findScrollableAncestor(node, direction);
            if (anc) candidates.add(anc);
          }
        }
      }
      if (candidates.size === 0) {
        for (const node of Array.from(
          document.querySelectorAll<HTMLElement>('main, section, article, div, ul')
        ).slice(0, 260)) {
          if (
            node.id === OVERLAY_ROOT_ID ||
            node.id === SOM_ROOT_ID ||
            node.id === CURSOR_ROOT_ID
          ) {
            continue;
          }
          if (
            isElementVisible(node) &&
            isScrollableOverflow(node) &&
            canScrollInDirection(node, direction)
          ) {
            candidates.add(node);
          }
        }
      }

      let bestEl: HTMLElement | null = null;
      let bestArea = 0;
      for (const cand of candidates) {
        const r = cand.getBoundingClientRect();
        const area = r.width * r.height;
        if (area > bestArea) {
          bestArea = area;
          bestEl = cand;
        }
      }

      if (bestEl) {
        return {
          kind: 'element',
          el: bestEl,
          point: getElementCenterPoint(bestEl),
          label: describeScrollContainer(bestEl),
        };
      }

      return { kind: 'window', point: defaultPoint, label: '页面' };
    }

    function executePrepareScroll(
      direction: 'up' | 'down' | 'top' | 'bottom',
      elementId?: number
    ): ContentScriptResponse {
      const target = findBestScrollTarget(direction, elementId);
      return {
        ok: true,
        point: target.point,
        targetLabel: target.label,
      };
    }

    async function executeScroll(
      direction: 'up' | 'down' | 'top' | 'bottom',
      amount?: number,
      elementId?: number
    ): Promise<ContentScriptResponse> {
      const target = findBestScrollTarget(direction, elementId);
      const effect: VirtualCursorEffect =
        direction === 'up' || direction === 'top' ? 'scroll_up' : 'scroll_down';
      const glideMs = moveVirtualCursor(
        target.point.x,
        target.point.y,
        effect,
        effect === 'scroll_up' ? '↑ 向上滚动' : '↓ 向下滚动'
      );
      await sleep(Math.min(130, glideMs));

      if (target.kind === 'element' && target.el) {
        const container = target.el;
        const step = amount ?? Math.round(container.clientHeight * 0.8);
        if (direction === 'top') {
          container.scrollTo({ top: 0, behavior: 'smooth' });
        } else if (direction === 'bottom') {
          container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
        } else if (direction === 'up') {
          container.scrollBy({ top: -step, behavior: 'smooth' });
        } else {
          container.scrollBy({ top: step, behavior: 'smooth' });
        }
        await sleep(180);
        return {
          ok: true,
          point: target.point,
          targetLabel: target.label,
          message: `已滚动局部区域「${target.label}」（scrollTop=${Math.round(container.scrollTop)}/${Math.round(container.scrollHeight)}）`,
        };
      }

      const step = amount ?? Math.round(window.innerHeight * 0.8);
      if (direction === 'top') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (direction === 'bottom') {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
      } else if (direction === 'up') {
        window.scrollBy({ top: -step, behavior: 'smooth' });
      } else {
        window.scrollBy({ top: step, behavior: 'smooth' });
      }
      await sleep(180);
      return {
        ok: true,
        point: target.point,
        targetLabel: target.label,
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

    // --- Action Recorder (Record User Interactions -> Deterministic Batch JSON) ---
    let recorderActive = false;
    let recorderPickMode = false;
    let recorderHoverBox: HTMLDivElement | null = null;
    let recorderLastScrollY = window.scrollY;
    let recorderScrollTimer: ReturnType<typeof setTimeout> | null = null;

    function buildElementSelector(el: HTMLElement): string {
      const parent = el.parentElement;
      let nth = 1;
      if (parent) {
        const siblings = Array.from(parent.children).filter(
          (c) => c.tagName === el.tagName
        );
        nth = siblings.indexOf(el) + 1;
      }
      return buildStableSelectorFromMeta({
        tag: el.tagName.toLowerCase(),
        id: el.id || undefined,
        dataTestId: el.getAttribute('data-testid') || el.getAttribute('data-test') || undefined,
        name: el.getAttribute('name') || undefined,
        placeholder: el.getAttribute('placeholder') || undefined,
        ariaLabel: el.getAttribute('aria-label') || undefined,
        classes: Array.from(el.classList),
        nthOfType: nth,
      });
    }

    function sendRecordedEvent(event: RecordedEvent) {
      const msg: ContentToBackgroundMessage = {
        type: 'CS_RECORDER_EVENT',
        event,
      };
      chrome.runtime.sendMessage(msg).catch(() => {});
    }

    function inferExtractSchemaFromCard(el: HTMLElement) {
      // Walk up a couple levels to locate a repeating list card if user clicked inside one
      let card: HTMLElement = el;
      let cur: HTMLElement | null = el;
      for (let i = 0; i < 4 && cur && cur !== document.body; i++) {
        const parent = cur.parentElement;
        if (parent && parent !== document.body) {
          const sel = buildElementSelector(cur);
          try {
            const matches = document.querySelectorAll(sel);
            if (matches.length >= 2 && matches.length <= 120) {
              card = cur;
              break;
            }
          } catch {
            // ignore
          }
        }
        cur = cur.parentElement;
      }

      const rootSel = buildElementSelector(card);
      const fields: Record<
        string,
        string | { selector?: string; attr?: string; number?: boolean }
      > = {};

      const link = card.matches('a') ? card : card.querySelector<HTMLAnchorElement>('a[href]');
      if (link) {
        const linkSel = link === card ? undefined : buildElementSelector(link);
        fields.href = { ...(linkSel ? { selector: linkSel } : {}), attr: 'href' };
      }

      const priceNode = Array.from(card.querySelectorAll<HTMLElement>('*')).find((n) => {
        const t = (n.innerText || n.textContent || '').trim();
        return n.childElementCount === 0 && /[¥￥$]\s*\d/.test(t) && t.length <= 24;
      });
      if (priceNode) {
        fields.price = { selector: buildElementSelector(priceNode), number: true };
      }

      const titleNode = Array.from(
        card.querySelectorAll<HTMLElement>('h1, h2, h3, h4, a, [class*="title"], [class*="name"], p, span')
      ).find((n) => {
        const t = (n.innerText || n.textContent || '').trim();
        return t.length >= 4 && t.length <= 120 && n !== priceNode;
      });
      if (titleNode) {
        fields.title = buildElementSelector(titleNode);
      }

      if (Object.keys(fields).length === 0) {
        fields.text = '';
      }

      return { root: rootSel, limit: 20, fields };
    }

    function updateRecorderPickOverlay(target: HTMLElement | null) {
      if (!recorderPickMode || !target || target.closest(`#${RECORDER_ROOT_ID}`)) {
        if (recorderHoverBox) recorderHoverBox.style.display = 'none';
        return;
      }
      if (!recorderHoverBox) {
        recorderHoverBox = document.createElement('div');
        recorderHoverBox.style.cssText =
          'position:fixed;pointer-events:none;z-index:2147483645;border:2px solid #30d158;background:rgba(48,209,88,0.12);border-radius:8px;transition:all 80ms ease;';
        document.documentElement.appendChild(recorderHoverBox);
      }
      const r = target.getBoundingClientRect();
      recorderHoverBox.style.display = 'block';
      recorderHoverBox.style.left = `${Math.round(r.left)}px`;
      recorderHoverBox.style.top = `${Math.round(r.top)}px`;
      recorderHoverBox.style.width = `${Math.round(r.width)}px`;
      recorderHoverBox.style.height = `${Math.round(r.height)}px`;
    }

    function setRecorderUi(active: boolean) {
      recorderActive = active;
      recorderPickMode = false;
      recorderHoverBox?.remove();
      recorderHoverBox = null;
      const existing = document.getElementById(RECORDER_ROOT_ID);
      if (!active) {
        existing?.remove();
        return;
      }
      recorderLastScrollY = window.scrollY;
      if (existing) return;

      const host = document.createElement('div');
      host.id = RECORDER_ROOT_ID;
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `
        <style>
          .as-rec-dock {
            position: fixed;
            left: 50%;
            bottom: 20px;
            transform: translateX(-50%);
            pointer-events: auto;
            display: inline-flex;
            align-items: center;
            gap: 9px;
            padding: 7px 10px 7px 13px;
            border-radius: 999px;
            background: rgba(18, 20, 26, 0.88);
            backdrop-filter: blur(20px) saturate(180%);
            -webkit-backdrop-filter: blur(20px) saturate(180%);
            border: 1px solid rgba(255, 255, 255, 0.14);
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.34);
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
            color: #ffffff;
            font-size: 12px;
            user-select: none;
          }
          .as-rec-dot {
            width: 8px;
            height: 8px;
            border-radius: 999px;
            background: #ff3b30;
            box-shadow: 0 0 0 4px rgba(255, 59, 48, 0.25);
          }
          .as-rec-btn {
            border: none;
            border-radius: 999px;
            padding: 4.5px 11px;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            background: rgba(255, 255, 255, 0.14);
            color: #ffffff;
          }
          .as-rec-btn.active {
            background: #30d158;
            color: #0b160e;
          }
          .as-rec-stop {
            border: none;
            border-radius: 999px;
            padding: 4.5px 12px;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            background: #ffffff;
            color: #111318;
          }
        </style>
        <div class="as-rec-dock">
          <span class="as-rec-dot"></span>
          <span data-rec-label="true">正在录制批量脚本</span>
          <button type="button" class="as-rec-btn" data-rec-pick="true">框选提取卡片</button>
          <button type="button" class="as-rec-stop" data-rec-stop="true">完成录制</button>
        </div>
      `;

      const labelEl = shadow.querySelector('[data-rec-label]') as HTMLElement;
      const pickBtn = shadow.querySelector('[data-rec-pick]') as HTMLButtonElement;
      const stopBtn = shadow.querySelector('[data-rec-stop]') as HTMLButtonElement;

      pickBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        recorderPickMode = !recorderPickMode;
        pickBtn.classList.toggle('active', recorderPickMode);
        labelEl.textContent = recorderPickMode
          ? '请点击页面上的目标商品卡片'
          : '正在录制批量脚本';
        if (!recorderPickMode && recorderHoverBox) {
          recorderHoverBox.style.display = 'none';
        }
      });

      stopBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setRecorderUi(false);
        chrome.runtime
          .sendMessage({ type: 'CS_RECORDER_STOP_REQUEST' } satisfies ContentToBackgroundMessage)
          .catch(() => {});
      });

      document.documentElement.appendChild(host);
    }

    window.addEventListener(
      'mousemove',
      (e) => {
        if (!recorderActive || !recorderPickMode) return;
        updateRecorderPickOverlay(e.target as HTMLElement | null);
      },
      true
    );

    window.addEventListener(
      'click',
      (e) => {
        if (!recorderActive || !e.isTrusted) return;
        const rawTarget = e.target as HTMLElement | null;
        if (!rawTarget || rawTarget.closest(`#${RECORDER_ROOT_ID}`)) return;

        if (recorderPickMode) {
          e.preventDefault();
          e.stopPropagation();
          const schema = inferExtractSchemaFromCard(rawTarget);
          sendRecordedEvent({
            kind: 'pick_extract',
            schema,
            url: window.location.href,
            timestamp: Date.now(),
          });
          recorderPickMode = false;
          if (recorderHoverBox) recorderHoverBox.style.display = 'none';
          const root = document.getElementById(RECORDER_ROOT_ID)?.shadowRoot;
          root?.querySelector('[data-rec-pick]')?.classList.remove('active');
          const lbl = root?.querySelector('[data-rec-label]');
          if (lbl) lbl.textContent = '已记录提取卡片，可继续录制或完成';
          return;
        }

        const clickable =
          (rawTarget.closest(
            'button, a, [role="button"], [role="tab"], [role="link"], input[type="submit"], input[type="checkbox"], input[type="radio"]'
          ) as HTMLElement | null) ?? rawTarget;
        const tag = clickable.tagName.toLowerCase();
        // Do not record clicks on text inputs (typing listener captures them cleanly)
        if (tag === 'input' || tag === 'textarea') {
          const inpType = (clickable as HTMLInputElement).type;
          if (!['button', 'submit', 'checkbox', 'radio'].includes(inpType)) return;
        }
        const text = (clickable.innerText || clickable.textContent || '')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 40);
        sendRecordedEvent({
          kind: 'click',
          selector: buildElementSelector(clickable),
          text: text || undefined,
          url: window.location.href,
          timestamp: Date.now(),
        });
      },
      true
    );

    window.addEventListener(
      'change',
      (e) => {
        if (!recorderActive || !e.isTrusted) return;
        const el = e.target as HTMLElement | null;
        if (!el || el.closest(`#${RECORDER_ROOT_ID}`)) return;
        const tag = el.tagName.toLowerCase();
        if (tag !== 'input' && tag !== 'textarea') return;
        const inp = el as HTMLInputElement | HTMLTextAreaElement;
        if (
          isSensitiveFieldMeta({
            tag,
            type: tag === 'input' ? (inp as HTMLInputElement).type : undefined,
            autocomplete: inp.getAttribute('autocomplete') ?? undefined,
            name: inp.name,
            id: inp.id,
            ariaLabel: inp.getAttribute('aria-label') ?? undefined,
            placeholder: inp.getAttribute('placeholder') ?? undefined,
          })
        ) {
          return; // Never record password, OTP, or card fields!
        }
        sendRecordedEvent({
          kind: 'type',
          selector: buildElementSelector(el),
          text: redactSensitiveText(inp.value ?? ''),
          url: window.location.href,
          timestamp: Date.now(),
        });
      },
      true
    );

    window.addEventListener(
      'keydown',
      (e) => {
        if (!recorderActive || !e.isTrusted || e.key !== 'Enter') return;
        const el = e.target as HTMLElement | null;
        if (!el || el.closest(`#${RECORDER_ROOT_ID}`)) return;
        const tag = el.tagName.toLowerCase();
        if (tag !== 'input' && tag !== 'textarea') return;
        const inp = el as HTMLInputElement | HTMLTextAreaElement;
        if (
          isSensitiveFieldMeta({
            tag,
            type: tag === 'input' ? (inp as HTMLInputElement).type : undefined,
            name: inp.name,
            id: inp.id,
            placeholder: inp.getAttribute('placeholder') ?? undefined,
          })
        ) {
          return;
        }
        sendRecordedEvent({
          kind: 'type',
          selector: buildElementSelector(el),
          text: redactSensitiveText(inp.value ?? ''),
          pressEnter: true,
          url: window.location.href,
          timestamp: Date.now(),
        });
      },
      true
    );

    window.addEventListener(
      'scroll',
      () => {
        if (!recorderActive) return;
        if (recorderScrollTimer) clearTimeout(recorderScrollTimer);
        recorderScrollTimer = setTimeout(() => {
          const delta = Math.round(window.scrollY - recorderLastScrollY);
          recorderLastScrollY = window.scrollY;
          if (Math.abs(delta) < 120) return;
          sendRecordedEvent({
            kind: 'scroll',
            direction: delta > 0 ? 'down' : 'up',
            amount: Math.abs(delta),
            url: window.location.href,
            timestamp: Date.now(),
          });
        }, 420);
      },
      { passive: true }
    );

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
            case 'CS_SET_RECORDER':
              setRecorderUi(message.active);
              sendResponse({ ok: true } satisfies ContentScriptResponse);
              return;
            case 'CS_CLEAR_HIGHLIGHTS':
              clearHighlights();
              sendResponse({ ok: true } satisfies ContentScriptResponse);
              return;
            case 'CS_CURSOR_MOVE':
              moveVirtualCursor(
                message.x,
                message.y,
                message.effect ?? 'move',
                message.label,
                message.suppressInterruptMs
              );
              sendResponse({
                ok: true,
                point: { x: Math.round(message.x), y: Math.round(message.y) },
              } satisfies ContentScriptResponse);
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
            case 'CS_PREPARE_SCROLL':
              sendResponse(executePrepareScroll(message.direction, message.elementId));
              return;
            case 'CS_CLICK':
              void executeClick(message.elementId)
                .then((res) => sendResponse(res))
                .catch((err) =>
                  sendResponse({
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                  } satisfies ContentScriptResponse)
                );
              return true;
            case 'CS_TYPE':
              void executeType(
                message.elementId,
                message.text,
                message.clearFirst ?? true,
                message.pressEnter ?? false
              )
                .then((res) => sendResponse(res))
                .catch((err) =>
                  sendResponse({
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                  } satisfies ContentScriptResponse)
                );
              return true;
            case 'CS_SELECT':
              sendResponse(executeSelect(message.elementId, message.value));
              return;
            case 'CS_SCROLL':
              void executeScroll(message.direction, message.amount, message.elementId)
                .then((res) => sendResponse(res))
                .catch((err) =>
                  sendResponse({
                    ok: false,
                    error: err instanceof Error ? err.message : String(err),
                  } satisfies ContentScriptResponse)
                );
              return true;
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
