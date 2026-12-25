import React from 'react';
import { ExternalLink } from 'lucide-react';
import { ensureTabInAgentGroup } from '@/core/browser/controller';
import { isRestrictedBrowserUrl } from '@/core/safety/classifier';

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'link'; label: string; url: string; bold?: boolean }
  | { type: 'bold'; text: string }
  | { type: 'code'; text: string };

export interface ParsedTable {
  headers: string[];
  alignments: Array<'left' | 'center' | 'right'>;
  rows: string[][];
}

const SAFE_URL_RE = /^https?:\/\//i;

export function isSafeHttpUrl(url: string): boolean {
  return SAFE_URL_RE.test(url.trim());
}

function trimTrailingUrlPunctuation(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = '';
  const trailingPunct = /[.,;:!?。，；：！？、》」』】）]+$/;
  const match = trailingPunct.exec(url);
  if (match) {
    trailing = match[0];
    url = url.slice(0, -trailing.length);
  }
  while (url.endsWith(')')) {
    const opens = (url.match(/\(/g) ?? []).length;
    const closes = (url.match(/\)/g) ?? []).length;
    if (closes > opens) {
      url = url.slice(0, -1);
      trailing = `)${trailing}`;
    } else {
      break;
    }
  }
  return { url, trailing };
}

/**
 * Parse a single line of text into safe inline tokens:
 * - Bold markdown links: **[label](https://...)**
 * - Markdown links: [label](https://...) (including [**label**](https://...))
 * - Bare URLs: https://...
 * - Inline code: `code`
 * - Bold text: **text**
 */
export function parseInlineTokens(line: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern =
    /\*\*\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)\*\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>()（）「」『』【】《》，。！？；：、\u4e00-\u9fff]+(?:\([^\s<>()（）]*\)[^\s<>()（）「」『』【】《》，。！？；：、\u4e00-\u9fff]*)*)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', text: line.slice(lastIndex, match.index) });
    }

    if (match[1] !== undefined && match[2] !== undefined) {
      // **[label](url)**
      tokens.push({ type: 'link', label: match[1], url: match[2], bold: true });
    } else if (match[3] !== undefined && match[4] !== undefined) {
      // [label](url) or [**label**](url)
      const rawLabel = match[3];
      const boldInner = /^\*\*(.+)\*\*$/.exec(rawLabel);
      tokens.push({
        type: 'link',
        label: boldInner ? boldInner[1] : rawLabel,
        url: match[4],
        ...(boldInner ? { bold: true } : {}),
      });
    } else if (match[5] !== undefined) {
      tokens.push({ type: 'code', text: match[5] });
    } else if (match[6] !== undefined) {
      tokens.push({ type: 'bold', text: match[6] });
    } else if (match[7] !== undefined) {
      const { url, trailing } = trimTrailingUrlPunctuation(match[7]);
      if (isSafeHttpUrl(url)) {
        tokens.push({ type: 'link', label: url, url });
        if (trailing) {
          tokens.push({ type: 'text', text: trailing });
        }
      } else {
        tokens.push({ type: 'text', text: match[7] });
      }
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < line.length) {
    tokens.push({ type: 'text', text: line.slice(lastIndex) });
  }

  return tokens;
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

const TABLE_SEP_CELL_RE = /^:?-{2,}:?$/;

export function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => TABLE_SEP_CELL_RE.test(c));
}

export function parseTableAt(
  lines: string[],
  startIndex: number
): { table: ParsedTable; nextIndex: number } | null {
  if (startIndex + 1 >= lines.length) return null;
  const headerLine = lines[startIndex].trim();
  const sepLine = lines[startIndex + 1].trim();

  if (!headerLine.includes('|') || !isTableSeparatorLine(sepLine)) {
    return null;
  }

  const headers = splitTableRow(headerLine);
  const sepCells = splitTableRow(sepLine);
  if (headers.length < 2 || sepCells.length < 2) return null;

  const colCount = headers.length;
  const alignments: Array<'left' | 'center' | 'right'> = Array.from(
    { length: colCount },
    (_, i) => {
      const cell = sepCells[i] ?? '---';
      const left = cell.startsWith(':');
      const right = cell.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      return 'left';
    }
  );

  const rows: string[][] = [];
  let i = startIndex + 2;
  while (i < lines.length) {
    const rowLine = lines[i].trim();
    if (!rowLine || !rowLine.includes('|') || rowLine.startsWith('```')) break;
    const rawCells = splitTableRow(rowLine);
    const normalized = Array.from({ length: colCount }, (_, c) => rawCells[c] ?? '');
    rows.push(normalized);
    i += 1;
  }

  return {
    table: { headers, alignments, rows },
    nextIndex: i,
  };
}

export async function openUrlInBrowser(
  url: string,
  mode: 'current' | 'new-tab' | 'new-tab-bg' = 'current'
): Promise<void> {
  if (!isSafeHttpUrl(url)) return;

  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const activeTab = tabs[0];

  if (mode === 'current' && activeTab?.id !== undefined) {
    if (!activeTab.url || !isRestrictedBrowserUrl(activeTab.url)) {
      await chrome.tabs.update(activeTab.id, { url, active: true });
      return;
    }
  }

  const created = await chrome.tabs.create({
    url,
    active: mode !== 'new-tab-bg',
    index: activeTab ? activeTab.index + 1 : undefined,
    windowId: activeTab?.windowId,
  });

  if (
    created.id !== undefined &&
    activeTab?.groupId !== undefined &&
    activeTab.groupId !== -1
  ) {
    await ensureTabInAgentGroup(created.id, activeTab.groupId);
  }
}

function InlineLink({
  label,
  url,
  bold,
}: {
  label: string;
  url: string;
  bold?: boolean;
}) {
  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) {
      void openUrlInBrowser(url, 'new-tab-bg');
    } else if (e.shiftKey) {
      void openUrlInBrowser(url, 'new-tab');
    } else {
      void openUrlInBrowser(url, 'current');
    }
  };

  const handleAuxClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button === 1) {
      e.preventDefault();
      void openUrlInBrowser(url, 'new-tab-bg');
    }
  };

  const handleOpenNewTab = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    void openUrlInBrowser(url, 'new-tab');
  };

  return (
    <span className="inline">
      <a
        href={url}
        title={`点击直接打开（⌘/Ctrl + 点击后台新标签打开）\n${url}`}
        onClick={handleClick}
        onAuxClick={handleAuxClick}
        className={`inline ${
          bold ? 'font-semibold' : 'font-medium'
        } text-[var(--accent-link)] underline decoration-[var(--accent-link)]/35 underline-offset-2 hover:text-[var(--accent-link-hover)] hover:decoration-[var(--accent-link-hover)]/65 break-all cursor-pointer transition-colors`}
      >
        {label}
      </a>
      <button
        type="button"
        onClick={handleOpenNewTab}
        title="在新标签页打开"
        className="inline-flex items-center align-middle text-[var(--text-3)] hover:text-[var(--accent)] ml-1 cursor-pointer transition-colors"
      >
        <ExternalLink className="h-2.5 w-2.5" />
      </button>
    </span>
  );
}

function renderInlineLine(line: string, lineKey: string) {
  const tokens = parseInlineTokens(line);
  return tokens.map((tok, idx) => {
    const key = `${lineKey}_${idx}`;
    switch (tok.type) {
      case 'link':
        return (
          <InlineLink
            key={key}
            label={tok.label}
            url={tok.url}
            bold={tok.bold}
          />
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-[var(--text)]">
            {tok.text}
          </strong>
        );
      case 'code':
        return (
          <code
            key={key}
            className="rounded bg-[var(--code-inline-bg)] px-1 py-0.5 font-mono text-[11px] text-[var(--code-inline-text)] break-all"
          >
            {tok.text}
          </code>
        );
      default:
        return <React.Fragment key={key}>{tok.text}</React.Fragment>;
    }
  });
}

function alignClass(align: 'left' | 'center' | 'right'): string {
  if (align === 'center') return 'text-center';
  if (align === 'right') return 'text-right';
  return 'text-left';
}

function MarkdownTable({
  table,
  keyPrefix,
}: {
  table: ParsedTable;
  keyPrefix: string;
}) {
  return (
    <div className="my-2.5 max-w-full overflow-x-auto rounded-2xl bg-[var(--table-bg)] border border-[var(--hairline)]">
      <table className="w-full border-collapse text-[11px] tabular-nums">
        <thead className="bg-[var(--fill-subtle)]">
          <tr>
            {table.headers.map((header, cIdx) => (
              <th
                key={`${keyPrefix}_h_${cIdx}`}
                className={`px-2.5 py-2 font-semibold text-[var(--text)] whitespace-nowrap ${alignClass(
                  table.alignments[cIdx] ?? 'left'
                )}`}
              >
                {renderInlineLine(header, `${keyPrefix}_h_${cIdx}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--hairline)]">
          {table.rows.map((row, rIdx) => (
            <tr key={`${keyPrefix}_r_${rIdx}`} className="hover:bg-[var(--surface-hover)] transition-colors">
              {row.map((cell, cIdx) => (
                <td
                  key={`${keyPrefix}_r_${rIdx}_c_${cIdx}`}
                  className={`px-2.5 py-1.5 text-[var(--text-body)] align-top whitespace-nowrap ${alignClass(
                    table.alignments[cIdx] ?? 'left'
                  )}`}
                >
                  {renderInlineLine(cell, `${keyPrefix}_r_${rIdx}_c_${cIdx}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RichMessage({ content }: { content: string }) {
  const lines = content.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      const startIdx = i;
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      blocks.push(
        <pre
          key={`code_${startIdx}`}
          className="my-1.5 max-w-full overflow-x-auto rounded-xl bg-[var(--code-block-bg)] px-2.5 py-2 font-mono text-[11px] text-[var(--code-block-text)] border border-white/[0.06]"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // GFM Markdown Table
    const parsedTable = parseTableAt(lines, i);
    if (parsedTable) {
      blocks.push(
        <MarkdownTable
          key={`tbl_${i}`}
          table={parsedTable.table}
          keyPrefix={`tbl_${i}`}
        />
      );
      i = parsedTable.nextIndex;
      continue;
    }

    // Blank spacer
    if (trimmed === '') {
      blocks.push(<div key={`sp_${i}`} className="h-1.5" />);
      i += 1;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`hr_${i}`} className="my-2 border-[var(--hairline)]" />);
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push(
        <div
          key={`h_${i}`}
          className="mt-2 mb-0.5 font-semibold text-[var(--text)] break-words [overflow-wrap:anywhere]"
        >
          {renderInlineLine(headingMatch[2], `h_${i}`)}
        </div>
      );
      i += 1;
      continue;
    }

    // Blockquote
    const quoteMatch = /^>\s?(.*)$/.exec(trimmed);
    if (quoteMatch) {
      blocks.push(
        <div
          key={`q_${i}`}
          className="my-1 border-l-2 border-[var(--accent)]/50 bg-[var(--blockquote-bg)] pl-2.5 py-0.5 text-[var(--text-2)] break-words [overflow-wrap:anywhere]"
        >
          {renderInlineLine(quoteMatch[1], `q_${i}`)}
        </div>
      );
      i += 1;
      continue;
    }

    // Unordered list item
    const ulMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      blocks.push(
        <div
          key={`ul_${i}`}
          className="flex items-start gap-1.5 pl-1 leading-relaxed break-words [overflow-wrap:anywhere]"
        >
          <span className="mt-1.5 h-1 w-1 rounded-full bg-[var(--text-3)] shrink-0" />
          <span className="min-w-0 flex-1">
            {renderInlineLine(ulMatch[1], `ul_${i}`)}
          </span>
        </div>
      );
      i += 1;
      continue;
    }

    // Ordered list item
    const olMatch = /^(\d+)\.\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      blocks.push(
        <div
          key={`ol_${i}`}
          className="flex items-start gap-1.5 pl-0.5 leading-relaxed break-words [overflow-wrap:anywhere]"
        >
          <span className="text-[11px] font-semibold text-[var(--text-2)] shrink-0">
            {olMatch[1]}.
          </span>
          <span className="min-w-0 flex-1">
            {renderInlineLine(olMatch[2], `ol_${i}`)}
          </span>
        </div>
      );
      i += 1;
      continue;
    }

    // Normal paragraph line
    blocks.push(
      <div
        key={`p_${i}`}
        className="leading-relaxed break-words [overflow-wrap:anywhere]"
      >
        {renderInlineLine(line, `p_${i}`)}
      </div>
    );
    i += 1;
  }

  return <div className="space-y-0.5">{blocks}</div>;
}
