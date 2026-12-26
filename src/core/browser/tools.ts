import type { PageSnapshot, ToolDefinition } from '@/shared/types';

export const BROWSER_TOOLS: ToolDefinition[] = [
  {
    name: 'get_page_state',
    description:
      'Inspect the active browser tab (including open Shadow DOM and cross-origin iframes such as login/payment popups). By default returns a compact token-saving snapshot (viewport interactive elements, folded repetitive navigation links, concise viewport text). Pass `full: true` only when you need offscreen elements, expanded navigation lists, or longer page text.',
    parameters: {
      type: 'object',
      properties: {
        full: {
          type: 'boolean',
          description:
            'Set true to include offscreen elements, unfold navigation links, and return extended page text (default false).',
        },
      },
      required: [],
    },
  },
  {
    name: 'click_element',
    description: 'Click an interactive element on the active page by its numeric element_id from the latest page snapshot.',
    parameters: {
      type: 'object',
      properties: {
        element_id: {
          type: 'integer',
          description: 'Numeric ID of the element to click (e.g. 12).',
        },
      },
      required: ['element_id'],
    },
  },
  {
    name: 'click_at',
    description:
      'Click at specific viewport (x, y) pixel coordinates using native browser input (CDP mode). Useful for canvas, charts, or widgets without standard DOM IDs.',
    parameters: {
      type: 'object',
      properties: {
        x: { type: 'integer', description: 'Viewport X coordinate in CSS pixels.' },
        y: { type: 'integer', description: 'Viewport Y coordinate in CSS pixels.' },
        reason: {
          type: 'string',
          description: 'Short description of what is located at (x, y).',
        },
      },
      required: ['x', 'y'],
    },
  },
  {
    name: 'type_text',
    description: 'Type text into an input, textarea, or editable field identified by element_id.',
    parameters: {
      type: 'object',
      properties: {
        element_id: {
          type: 'integer',
          description: 'Numeric ID of the input element.',
        },
        text: {
          type: 'string',
          description: 'Text content to enter.',
        },
        clear_first: {
          type: 'boolean',
          description: 'Whether to clear existing value before typing (default true).',
        },
        press_enter: {
          type: 'boolean',
          description: 'Whether to press Enter after typing (useful for search boxes).',
        },
      },
      required: ['element_id', 'text'],
    },
  },
  {
    name: 'select_option',
    description: 'Select an option in a <select> dropdown element by option text or value.',
    parameters: {
      type: 'object',
      properties: {
        element_id: {
          type: 'integer',
          description: 'Numeric ID of the <select> element.',
        },
        value: {
          type: 'string',
          description: 'Option label or value to select.',
        },
      },
      required: ['element_id', 'value'],
    },
  },
  {
    name: 'scroll_page',
    description:
      'Scroll the active page (or an inner scrollable container/modal automatically) up, down, to top, or to bottom to reveal more content.',
    parameters: {
      type: 'object',
      properties: {
        direction: {
          type: 'string',
          enum: ['down', 'up', 'top', 'bottom'],
          description: 'Scroll direction.',
        },
        amount: {
          type: 'integer',
          description: 'Optional pixel distance for up/down scroll.',
        },
        element_id: {
          type: 'integer',
          description:
            'Optional element_id inside a specific scrollable panel or list to scroll that container directly.',
        },
      },
      required: ['direction'],
    },
  },
  {
    name: 'press_key',
    description: 'Send a keyboard key event to the active element (e.g. Enter, Tab, ArrowDown, Escape).',
    parameters: {
      type: 'object',
      properties: {
        key: {
          type: 'string',
          description: 'KeyboardEvent.key name.',
        },
      },
      required: ['key'],
    },
  },
  {
    name: 'navigate',
    description: 'Navigate the active tab to a full http(s) URL.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Target URL starting with https:// or http://.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'go_back',
    description: 'Navigate the active tab back one page in history.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'open_tab',
    description: 'Open a single new browser tab (automatically added to the AnySail tab group) and switch to it. When opening 2 or more URLs, prefer `open_tabs` for parallel speed.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Full http(s) URL to open in the new tab.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'open_tabs',
    description:
      'Open multiple URLs in parallel (up to 6 at once, with automatic per-domain micro-stagger), group them into the AnySail tab group in one step, wait for all of them concurrently, and return every tab_id plus its page snapshot. Use this whenever you need to inspect or compare 2+ URLs.',
    parameters: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of full http(s) URLs to open and read simultaneously.',
        },
        read_all: {
          type: 'boolean',
          description: 'Whether to extract page snapshots from all opened tabs in parallel (default true).',
        },
      },
      required: ['urls'],
    },
  },
  {
    name: 'read_tabs',
    description:
      'Read page snapshots from multiple already-open tabs in parallel by their tab_ids without switching tabs one by one.',
    parameters: {
      type: 'object',
      properties: {
        tab_ids: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Array of numeric tab_ids from list_tabs or open_tabs.',
        },
      },
      required: ['tab_ids'],
    },
  },
  {
    name: 'list_tabs',
    description: 'List open tabs in the current browser window with their tab_id, title, and URL.',
    parameters: {
      type: 'object',
      properties: {},
      required: [],
    },
  },
  {
    name: 'switch_tab',
    description: 'Switch the active controlled tab to another open tab by tab_id.',
    parameters: {
      type: 'object',
      properties: {
        tab_id: {
          type: 'integer',
          description: 'Numeric tab_id returned by list_tabs.',
        },
      },
      required: ['tab_id'],
    },
  },
  {
    name: 'close_tab',
    description: 'Close a single browser tab by tab_id (defaults to the current active tab if omitted) and switch control to another remaining tab.',
    parameters: {
      type: 'object',
      properties: {
        tab_id: {
          type: 'integer',
          description: 'Optional numeric tab_id to close; omits to close the active tab.',
        },
      },
      required: [],
    },
  },
  {
    name: 'close_tabs',
    description: 'Close multiple browser tabs at once in a single instant call by their tab_ids.',
    parameters: {
      type: 'object',
      properties: {
        tab_ids: {
          type: 'array',
          items: { type: 'integer' },
          description: 'Array of numeric tab_ids to close simultaneously.',
        },
      },
      required: ['tab_ids'],
    },
  },
  {
    name: 'wait',
    description: 'Wait briefly for dynamic page content or network requests to finish loading (max 5000ms).',
    parameters: {
      type: 'object',
      properties: {
        ms: {
          type: 'integer',
          description: 'Milliseconds to wait (500 - 5000).',
        },
      },
      required: ['ms'],
    },
  },
  {
    name: 'ask_user',
    description:
      'Pause and ask the user for missing preferences, choices, or credentials you do not have. Never guess passwords or private details.',
    parameters: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'Clear, concise question for the user.',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'finish_task',
    description: 'Call this once the user task is complete or you have gathered the requested answer.',
    parameters: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Clear final answer or summary of actions taken.',
        },
      },
      required: ['summary'],
    },
  },
];

const KEY_NAV_LABEL_RE =
  /(登录|注册|搜索|发布|购物车|消息|我的|排序|筛选|价格|确认|提交|快速进入|login|sign\s*in|search|cart|sort|filter|price|submit)/i;

function compactHref(rawHref: string, full: boolean): string | undefined {
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed === '#' || trimmed.startsWith('javascript:')) return undefined;
  if (full) return trimmed.slice(0, 180);
  try {
    const u = new URL(trimmed);
    const noisy = [
      'spm',
      'scm',
      'pvid',
      'bxsign',
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_term',
      'utm_content',
      'from',
      'tracelog',
    ];
    for (const k of noisy) u.searchParams.delete(k);
    const cleaned = `${u.origin}${u.pathname}${u.search}`;
    return cleaned.length > 60 ? `${cleaned.slice(0, 57)}...` : cleaned;
  } catch {
    return trimmed.length > 60 ? `${trimmed.slice(0, 57)}...` : trimmed;
  }
}

function formatSingleElementLine(
  el: PageSnapshot['elements'][number],
  full: boolean
): string {
  const attrs: string[] = [];
  if (el.role) attrs.push(`role=${el.role}`);
  if (el.type) attrs.push(`type=${el.type}`);
  if (el.ariaLabel && el.ariaLabel !== el.text) attrs.push(`aria="${el.ariaLabel}"`);
  if (el.placeholder) attrs.push(`placeholder="${el.placeholder}"`);
  if (el.value !== undefined && el.value !== '') attrs.push(`value="${el.value}"`);
  if (el.checked !== undefined) attrs.push(`checked=${el.checked}`);
  if (el.disabled) attrs.push('disabled');
  if (el.redacted) attrs.push('SENSITIVE_REDACTED');
  if (el.href) {
    const h = compactHref(el.href, full);
    if (h) attrs.push(`href="${h}"`);
  }
  if (el.frameOrigin) attrs.push(`iframe=${el.frameOrigin}`);
  if (!el.inViewport) attrs.push('offscreen');

  const textPart = el.text ? ` "${el.text}"` : '';
  const attrPart = attrs.length > 0 ? ` (${attrs.join(', ')})` : '';
  return `[${el.id}] <${el.tag}>${textPart}${attrPart}`;
}

export function formatSnapshotForLLM(
  snapshot: PageSnapshot,
  options?: { full?: boolean; maxElements?: number; maxTextChars?: number }
): string {
  const full = Boolean(options?.full);
  const maxElements = options?.maxElements ?? (full ? 100 : 35);
  const maxTextChars = options?.maxTextChars ?? (full ? 8000 : 1800);

  const lines: string[] = [
    `URL: ${snapshot.url}`,
    `Title: ${snapshot.title}`,
    `Scroll: ${snapshot.scrollY}px / ${snapshot.scrollHeight}px (viewport ${snapshot.viewportWidth}x${snapshot.viewportHeight})`,
  ];

  if (snapshot.redactedCount > 0) {
    lines.push(
      `Privacy Guard: ${snapshot.redactedCount} sensitive field(s) (passwords/cards/codes) were automatically redacted.`
    );
  }

  const topElements = snapshot.elements.filter((el) => !el.frameId);
  const iframeElements = snapshot.elements.filter((el) => Boolean(el.frameId));

  // Cross-origin iframes (login / payment / verification modals) are always surfaced first
  // so heavy homepage navigation never pushes modal buttons out of the token budget.
  if (snapshot.iframes && snapshot.iframes.length > 0) {
    lines.push('', 'Cross-Origin Iframes (Modals / Embedded Views):');
    for (const frame of snapshot.iframes) {
      lines.push(
        `- [iframe: ${frame.origin}]${frame.title ? ` "${frame.title}"` : ''} (${frame.url.slice(0, 90)})`
      );
      if (frame.textExcerpt) {
        lines.push(`  Text: ${frame.textExcerpt.slice(0, full ? 900 : 360)}`);
      }
      const frameEls = iframeElements.filter((el) => el.frameId === frame.frameId);
      if (frameEls.length > 0) {
        for (const el of frameEls.slice(0, full ? 35 : 20)) {
          lines.push(`  ${formatSingleElementLine(el, full)}`);
        }
      }
    }
  }

  lines.push('', full ? 'Interactive Elements (Full):' : 'Interactive Elements (Viewport Compact):');

  const viewportTop = full ? topElements : topElements.filter((el) => el.inViewport);
  const omittedOffscreen = full ? 0 : topElements.length - viewportTop.length;

  let foldedNavLabels: string[] = [];
  let candidateElements = viewportTop;

  if (!full) {
    const foldableNav = viewportTop.filter(
      (el) => el.inNav && !KEY_NAV_LABEL_RE.test(`${el.text} ${el.ariaLabel ?? ''}`)
    );
    if (foldableNav.length > 4) {
      const keepIds = new Set(foldableNav.slice(0, 3).map((el) => el.id));
      const foldIds = new Set(foldableNav.slice(3).map((el) => el.id));
      foldedNavLabels = foldableNav
        .slice(3)
        .map((el) => el.text || el.ariaLabel || el.tag)
        .filter(Boolean);
      candidateElements = viewportTop.filter((el) => !foldIds.has(el.id) || keepIds.has(el.id));
    }
  }

  const shownElements = candidateElements.slice(0, maxElements);
  const truncatedExtra = Math.max(0, candidateElements.length - shownElements.length);

  if (shownElements.length === 0 && iframeElements.length === 0) {
    lines.push('(No interactive elements detected)');
  } else {
    for (const el of shownElements) {
      lines.push(formatSingleElementLine(el, full));
    }
  }

  if (foldedNavLabels.length > 0) {
    const sample = foldedNavLabels
      .slice(0, 6)
      .map((l) => `"${l.slice(0, 16)}"`)
      .join(', ');
    lines.push(
      `... (+${foldedNavLabels.length} repetitive nav/category links folded: ${sample}${
        foldedNavLabels.length > 6 ? ', ...' : ''
      }; pass full=true to expand)`
    );
  }
  if (truncatedExtra > 0 || omittedOffscreen > 0) {
    const notes: string[] = [];
    if (truncatedExtra > 0) notes.push(`${truncatedExtra} more viewport elements`);
    if (omittedOffscreen > 0) notes.push(`${omittedOffscreen} offscreen elements`);
    lines.push(
      `... (omitted ${notes.join(' and ')}; scroll_page or call get_page_state with full=true to inspect)`
    );
  }

  const baseText = full
    ? snapshot.textExcerpt
    : snapshot.viewportTextExcerpt || snapshot.textExcerpt;
  const normalizedText = (baseText ?? '').replace(/\s+/g, ' ').trim();
  const excerpt =
    normalizedText.length > maxTextChars
      ? `${normalizedText.slice(0, maxTextChars)}... (truncated, total ${normalizedText.length} chars; pass full=true for full text)`
      : normalizedText || '(empty)';

  lines.push('', full ? 'Page Text Excerpt (Full):' : 'Visible Viewport Text:', excerpt);
  return lines.join('\n');
}

/**
 * Decides whether to automatically attach a one-off viewport screenshot for a
 * Vision-capable model when always-on screenshots are disabled:
 * - Triggered if the previous interactive action failed (e.g. click/type error)
 * - Or if the page DOM is unusually sparse (Canvas/chart/icon-only/PDF viewer).
 */
export function shouldAutoCaptureVision(
  snapshot: PageSnapshot | null,
  consecutiveErrors: number
): boolean {
  if (consecutiveErrors >= 1) return true;
  if (!snapshot) return false;
  const visibleElements = snapshot.elements.filter((el) => el.inViewport).length;
  const textLen = snapshot.textExcerpt.trim().length;
  return visibleElements <= 3 && textLen < 180;
}
