import type { PageSnapshot, ToolDefinition } from '@/shared/types';

export const BROWSER_TOOLS: ToolDefinition[] = [
  {
    name: 'get_page_state',
    description:
      'Inspect the active browser tab: returns URL, title, scroll position, numbered interactive elements ([1], [2], ...), and visible page text. Always call this after navigation or when element IDs may have changed.',
    parameters: {
      type: 'object',
      properties: {},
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
    description: 'Scroll the active page up, down, to top, or to bottom to reveal more content.',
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

export function formatSnapshotForLLM(
  snapshot: PageSnapshot,
  options?: { maxElements?: number; maxTextChars?: number }
): string {
  const maxElements = options?.maxElements ?? 80;
  const maxTextChars = options?.maxTextChars ?? 9000;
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

  lines.push('', 'Interactive Elements:');
  const shownElements = snapshot.elements.slice(0, maxElements);
  if (shownElements.length === 0) {
    lines.push('(No interactive elements detected)');
  } else {
    for (const el of shownElements) {
      const attrs: string[] = [];
      if (el.role) attrs.push(`role=${el.role}`);
      if (el.type) attrs.push(`type=${el.type}`);
      if (el.ariaLabel) attrs.push(`aria="${el.ariaLabel}"`);
      if (el.placeholder) attrs.push(`placeholder="${el.placeholder}"`);
      if (el.value !== undefined && el.value !== '') attrs.push(`value="${el.value}"`);
      if (el.checked !== undefined) attrs.push(`checked=${el.checked}`);
      if (el.disabled) attrs.push('disabled');
      if (el.redacted) attrs.push('SENSITIVE_REDACTED');
      if (el.href) attrs.push(`href="${el.href}"`);
      if (!el.inViewport) attrs.push('offscreen');

      const textPart = el.text ? ` "${el.text}"` : '';
      const attrPart = attrs.length > 0 ? ` (${attrs.join(', ')})` : '';
      lines.push(`[${el.id}] <${el.tag}>${textPart}${attrPart}`);
    }
  }

  const excerpt = snapshot.textExcerpt
    ? snapshot.textExcerpt.slice(0, maxTextChars)
    : '(empty)';
  lines.push('', 'Visible Page Text Excerpt:', excerpt);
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
