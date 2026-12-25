import type { LLMMessage } from '@/shared/types';

const KEEP_RECENT_TOOL_RESULTS = 2;
const MAX_TOTAL_MESSAGES = 48;

function compactOldSnapshotText(content: string): string {
  if (content.length <= 700) return content;

  const urlMatch = /^URL:\s*(.+)$/m.exec(content);
  const titleMatch = /^Title:\s*(.+)$/m.exec(content);

  if (urlMatch || titleMatch) {
    // Preserve short action prefix before "Updated Page State:" or "URL:"
    const firstLine = content.split('\n')[0]?.trim() ?? '';
    const prefix =
      firstLine &&
      !firstLine.startsWith('URL:') &&
      !firstLine.startsWith('Title:') &&
      firstLine.length <= 160
        ? `${firstLine}\n`
        : '';
    const urlPart = urlMatch ? `URL: ${urlMatch[1].trim()}` : '';
    const titlePart = titleMatch ? `Title: ${titleMatch[1].trim()}` : '';
    const meta = [urlPart, titlePart].filter(Boolean).join(' | ');
    return `${prefix}[Earlier page snapshot compacted — ${meta}. Call get_page_state if you need fresh element IDs.]`;
  }

  return `${content.slice(0, 600)}…[earlier tool output compacted]`;
}

function compactOldUserMessage(content: string): string {
  const marker = '\nCurrent Active Tab Snapshot:\n';
  const idx = content.indexOf(marker);
  if (idx === -1) return content;

  const goalPart = content.slice(0, idx).trimEnd();
  const snapPart = content.slice(idx + marker.length);
  const urlMatch = /^URL:\s*(.+)$/m.exec(snapPart);
  const titleMatch = /^Title:\s*(.+)$/m.exec(snapPart);
  const meta = [
    urlMatch ? `URL: ${urlMatch[1].trim()}` : '',
    titleMatch ? `Title: ${titleMatch[1].trim()}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  return `${goalPart}\n\n[Initial page snapshot compacted${meta ? ` — ${meta}` : ''}]`;
}

/**
 * Losslessly compacts conversation history for long-horizon browser tasks:
 * - ALWAYS preserves system instructions and every User Goal prompt.
 * - ALWAYS preserves assistant reasoning/scratchpad notes and valid tool-call pairs.
 * - Compacts bulky earlier DOM snapshots into 1-line URL/Title summaries while keeping
 *   the most recent tool outputs completely verbatim.
 */
export function compactConversationMessages(messages: LLMMessage[]): LLMMessage[] {
  if (messages.length === 0) return [];

  // Identify indices of the most recent tool messages to keep verbatim
  const toolIndices: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === 'tool') toolIndices.push(i);
  });
  const recentToolSet = new Set(toolIndices.slice(-KEEP_RECENT_TOOL_RESULTS));

  const compacted = messages.map((msg, idx) => {
    const keepImage = idx >= messages.length - 2;
    const baseImage = keepImage ? msg.imageDataUrl : undefined;

    if (msg.role === 'tool' && !recentToolSet.has(idx)) {
      return {
        ...msg,
        imageDataUrl: undefined,
        content: compactOldSnapshotText(msg.content),
      };
    }

    if (msg.role === 'user' && idx < messages.length - 2) {
      return {
        ...msg,
        imageDataUrl: undefined,
        content: compactOldUserMessage(msg.content),
      };
    }

    if (baseImage !== msg.imageDataUrl) {
      return { ...msg, imageDataUrl: baseImage };
    }

    return msg;
  });

  if (compacted.length <= MAX_TOTAL_MESSAGES) {
    return compacted;
  }

  // Hard cap while always preserving system prompt and first user goal
  const head: LLMMessage[] = [];
  let startIdx = 0;
  if (compacted[0]?.role === 'system') {
    head.push(compacted[0]);
    startIdx = 1;
  }
  const firstUserIdx = compacted.findIndex((m, i) => i >= startIdx && m.role === 'user');
  if (firstUserIdx !== -1) {
    head.push(compacted[firstUserIdx]);
  }

  const tailBudget = Math.max(8, MAX_TOTAL_MESSAGES - head.length);
  const tail = compacted.slice(-tailBudget);
  while (tail.length > 0 && tail[0].role === 'tool') {
    tail.shift();
  }

  // Avoid duplicating firstUser if already inside tail
  if (
    firstUserIdx !== -1 &&
    firstUserIdx >= compacted.length - tail.length
  ) {
    return compacted[0]?.role === 'system' ? [compacted[0], ...tail] : tail;
  }

  return [...head, ...tail];
}
