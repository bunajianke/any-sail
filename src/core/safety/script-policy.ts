import { isBlockedDomain } from './classifier';
import { redactSensitiveText } from './redact';

export const SCRIPT_RESULT_MIN_BYTES = 4096;
export const SCRIPT_RESULT_DEFAULT_BYTES = 65536;
export const SCRIPT_RESULT_MAX_BYTES = 262144;

const SENSITIVE_OBJECT_KEY_RE =
  /(password|passwd|pwd|passcode|cookie|authorization|access.?token|refresh.?token|auth.?token|id.?token|session.?id|secret|api.?key|private.?key|cvv|cvc|card.?num|credit.?card|otp|sms.?code|verify.?code|密码|验证码|银行卡|安全码|支付密码)/i;

const JWT_OR_BEARER_RE =
  /\b(?:Bearer\s+[A-Za-z0-9._~+/=-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/g;

export function normalizeScriptMaxBytes(
  raw: number | string | undefined,
  fallback = SCRIPT_RESULT_DEFAULT_BYTES
): number {
  const num =
    typeof raw === 'number'
      ? Math.round(raw)
      : typeof raw === 'string'
        ? Number.parseInt(raw.trim(), 10)
        : Number.NaN;
  if (!Number.isFinite(num)) return fallback;
  return Math.min(SCRIPT_RESULT_MAX_BYTES, Math.max(SCRIPT_RESULT_MIN_BYTES, num));
}

export function normalizeAllowedDomainEntry(raw: string): string | null {
  let clean = raw.trim().toLowerCase();
  if (!clean || clean === '*' || clean === '*.*') return null;
  if (/^https?:\/\//.test(clean)) {
    try {
      clean = new URL(clean).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  clean = clean.replace(/^\*\./, '').replace(/\/.*$/, '').replace(/:\d+$/, '').trim();
  if (!clean || clean.includes('*') || !/^[a-z0-9.-]+$/.test(clean)) {
    return null;
  }
  return clean;
}

/**
 * Checks whether a target URL is permitted for `eval_extract`:
 * 1. Must be http(s) and NOT in `blockedDomains` (blocklist always overrides allowlist).
 * 2. Hostname must match an explicit entry in `allowedDomains` (exact or subdomain).
 */
export function isDomainAllowedForScript(
  url: string,
  allowedDomains: string[],
  blockedDomains: string[]
): { allowed: true; matchedDomain: string } | { allowed: false; reason: string } {
  if (!url || !/^https?:\/\//i.test(url)) {
    return { allowed: false, reason: `脚本提取仅允许在普通 http(s) 网页执行，当前地址：${url || 'unknown'}` };
  }
  if (isBlockedDomain(url, blockedDomains)) {
    return { allowed: false, reason: `安全黑名单已阻止在该页面执行脚本提取：${url}` };
  }

  let hostname: string;
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    return { allowed: false, reason: `无法解析页面域名：${url}` };
  }

  const normalizedAllow = allowedDomains
    .map(normalizeAllowedDomainEntry)
    .filter((d): d is string => Boolean(d));

  if (normalizedAllow.length === 0) {
    return {
      allowed: false,
      reason:
        '脚本提取域名白名单为空，请先在设置页「工作流与自动化 -> 页面脚本提取」中添加允许的域名（如 goofish.com）。',
    };
  }

  for (const domain of normalizedAllow) {
    if (hostname === domain || hostname.endsWith(`.${domain}`)) {
      return { allowed: true, matchedDomain: domain };
    }
  }

  return {
    allowed: false,
    reason: `当前域名「${hostname}」不在脚本提取白名单中（已允许：${normalizedAllow.join(', ')}）。`,
  };
}

function redactStringValue(input: string): string {
  return redactSensitiveText(input).replace(JWT_OR_BEARER_RE, '[REDACTED_TOKEN]');
}

function sanitizeNode(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
  stats: { redactedCount: number }
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    const cleaned = redactStringValue(value);
    if (cleaned !== value) stats.redactedCount += 1;
    return cleaned;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return String(value);

  if (depth >= 12) return '[MAX_DEPTH_TRUNCATED]';
  if (seen.has(value)) return '[CIRCULAR]';
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNode(item, depth + 1, seen, stats));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_OBJECT_KEY_RE.test(k)) {
      out[k] = '[REDACTED_SENSITIVE_FIELD]';
      stats.redactedCount += 1;
    } else {
      out[k] = sanitizeNode(v, depth + 1, seen, stats);
    }
  }
  return out;
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).length;
}

export interface SanitizedExtractionResult {
  data: unknown;
  truncated: boolean;
  bytes: number;
  maxBytes: number;
  redactedCount: number;
}

/**
 * Recursively redacts sensitive keys/values from extracted JSON and enforces
 * a strict UTF-8 byte ceiling so oversized extractions never flood context.
 */
export function sanitizeExtractedResult(
  raw: unknown,
  maxBytes = SCRIPT_RESULT_DEFAULT_BYTES
): SanitizedExtractionResult {
  const limit = normalizeScriptMaxBytes(maxBytes);
  const stats = { redactedCount: 0 };
  const cleaned = sanitizeNode(raw, 0, new WeakSet(), stats);
  const serialized = JSON.stringify(cleaned ?? null);
  const bytes = utf8ByteLength(serialized);

  if (bytes <= limit) {
    return {
      data: cleaned ?? null,
      truncated: false,
      bytes,
      maxBytes: limit,
      redactedCount: stats.redactedCount,
    };
  }

  // If top-level value is an array, keep as many items as fit inside the byte cap
  if (Array.isArray(cleaned)) {
    const kept: unknown[] = [];
    let currentBytes = 96; // Reserve overhead for wrapper metadata
    for (const item of cleaned) {
      const itemBytes = utf8ByteLength(JSON.stringify(item)) + 2;
      if (currentBytes + itemBytes > limit && kept.length > 0) break;
      kept.push(item);
      currentBytes += itemBytes;
    }
    const wrapped = {
      items: kept,
      truncated: true,
      returnedCount: kept.length,
      totalCount: cleaned.length,
      omittedCount: cleaned.length - kept.length,
    };
    return {
      data: wrapped,
      truncated: true,
      bytes: utf8ByteLength(JSON.stringify(wrapped)),
      maxBytes: limit,
      redactedCount: stats.redactedCount,
    };
  }

  // Fallback for huge object or string: return safe preview snippet within limit
  const previewBudget = Math.max(512, Math.floor(limit * 0.7));
  const preview = serialized.slice(0, previewBudget);
  const wrapped = {
    truncated: true,
    actualBytes: bytes,
    maxBytes: limit,
    preview,
  };
  return {
    data: wrapped,
    truncated: true,
    bytes: utf8ByteLength(JSON.stringify(wrapped)),
    maxBytes: limit,
    redactedCount: stats.redactedCount,
  };
}
