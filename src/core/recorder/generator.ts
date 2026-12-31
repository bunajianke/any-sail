import type { BatchStep } from '@/core/browser/batch';
import type { ExtractSchema } from '@/core/browser/extractor';

export type RecordedEvent =
  | { kind: 'navigate'; url: string; timestamp: number }
  | { kind: 'click'; selector: string; text?: string; url: string; timestamp: number }
  | {
      kind: 'type';
      selector: string;
      text: string;
      pressEnter?: boolean;
      url: string;
      timestamp: number;
    }
  | {
      kind: 'scroll';
      direction: 'up' | 'down';
      amount: number;
      url: string;
      timestamp: number;
    }
  | {
      kind: 'pick_extract';
      schema: ExtractSchema;
      url: string;
      timestamp: number;
    };

export interface RecorderStateSnapshot {
  active: boolean;
  tabId: number | null;
  events: RecordedEvent[];
  batchPayload: {
    stop_on_error: true;
    jitter_ms: [number, number];
    steps: BatchStep[];
  };
}

export interface SelectorMeta {
  tag: string;
  id?: string;
  dataTestId?: string;
  name?: string;
  placeholder?: string;
  ariaLabel?: string;
  classes?: string[];
  nthOfType?: number;
}

const UNSTABLE_ID_RE = /(^rc[-_]|^:r[0-9a-z]+:$|[0-9a-f]{8,}|^\d+$|__|\s)/i;
const UNSTABLE_CLASS_RE = /(^css-|^sc-|^jsx-|^svelte-|^_[a-z0-9]{5,}$|[0-9a-f]{6,}|[:/[\]])/i;

function escapeAttrValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Builds a clean, durable CSS selector from captured DOM element metadata,
 * avoiding ephemeral CSS-in-JS hashes and unstable auto-generated IDs.
 */
export function buildStableSelectorFromMeta(meta: SelectorMeta): string {
  const tag = (meta.tag || 'div').toLowerCase();

  if (meta.id && !UNSTABLE_ID_RE.test(meta.id.trim())) {
    return `#${meta.id.trim()}`;
  }
  if (meta.dataTestId && meta.dataTestId.trim()) {
    return `[data-testid="${escapeAttrValue(meta.dataTestId.trim())}"]`;
  }
  if (meta.name && meta.name.trim() && ['input', 'textarea', 'select', 'button'].includes(tag)) {
    return `${tag}[name="${escapeAttrValue(meta.name.trim())}"]`;
  }
  if (meta.placeholder && meta.placeholder.trim() && ['input', 'textarea'].includes(tag)) {
    return `${tag}[placeholder="${escapeAttrValue(meta.placeholder.trim().slice(0, 40))}"]`;
  }
  if (meta.ariaLabel && meta.ariaLabel.trim()) {
    return `${tag}[aria-label="${escapeAttrValue(meta.ariaLabel.trim().slice(0, 40))}"]`;
  }

  const stableClasses = (meta.classes ?? [])
    .map((c) => c.trim())
    .filter((c) => c.length >= 2 && c.length <= 36 && !UNSTABLE_CLASS_RE.test(c))
    .slice(0, 2);

  if (stableClasses.length > 0) {
    return `${tag}.${stableClasses.join('.')}`;
  }

  if (meta.nthOfType && meta.nthOfType > 1) {
    return `${tag}:nth-of-type(${meta.nthOfType})`;
  }
  return tag;
}

/**
 * Compiles raw recorded browser interactions into a clean, compact, deterministic
 * `browser_run_batch` payload (merging consecutive typing into the same input and
 * collapsing repeated micro-scrolls).
 */
export function compileRecordedEventsToBatch(events: RecordedEvent[]): {
  stop_on_error: true;
  jitter_ms: [number, number];
  steps: BatchStep[];
} {
  const steps: BatchStep[] = [];

  for (const ev of events) {
    const prev = steps[steps.length - 1];

    if (ev.kind === 'navigate') {
      if (prev && (prev.action === 'open_tab' || prev.action === 'navigate') && prev.url === ev.url) {
        continue;
      }
      steps.push(
        steps.length === 0
          ? { action: 'open_tab', label: '打开目标页面', url: ev.url }
          : { action: 'navigate', label: '跳转页面', url: ev.url }
      );
      continue;
    }

    if (ev.kind === 'type') {
      if (prev && prev.action === 'type' && prev.selector === ev.selector) {
        prev.text = ev.text;
        if (ev.pressEnter) prev.press_enter = true;
        continue;
      }
      steps.push({
        action: 'type',
        label: `输入文本`,
        selector: ev.selector,
        text: ev.text,
        clear_first: true,
        ...(ev.pressEnter ? { press_enter: true } : {}),
      });
      continue;
    }

    if (ev.kind === 'click') {
      // Skip duplicate click right before typing into the same input
      steps.push({
        action: 'click',
        label: ev.text ? `点击「${ev.text.slice(0, 18)}」` : '点击元素',
        selector: ev.selector,
        ...(ev.text && ev.text.length <= 24 ? { text: ev.text } : {}),
      });
      continue;
    }

    if (ev.kind === 'scroll') {
      if (prev && prev.action === 'scroll' && prev.direction === ev.direction) {
        prev.amount = Math.min(2400, (prev.amount ?? 400) + ev.amount);
        continue;
      }
      steps.push({
        action: 'scroll',
        label: ev.direction === 'down' ? '向下滚动' : '向上滚动',
        direction: ev.direction,
        amount: Math.max(120, Math.min(1800, Math.round(ev.amount))),
      });
      continue;
    }

    if (ev.kind === 'pick_extract') {
      steps.push({
        action: 'extract',
        label: '提取结构化数据',
        schema: ev.schema,
      });
    }
  }

  return {
    stop_on_error: true,
    jitter_ms: [200, 500],
    steps,
  };
}
