import {
  isDomainAllowedForScript,
  normalizeScriptMaxBytes,
  sanitizeExtractedResult,
} from '@/core/safety/script-policy';
import type { ExtensionSettings } from '@/shared/types';

export type ExtractFieldSpec =
  | string
  | {
      selector?: string;
      attr?: string;
      exists?: boolean;
      all?: boolean;
      regex?: string;
      number?: boolean;
    };

export interface ExtractSchema {
  root?: string;
  limit?: number;
  fields: Record<string, ExtractFieldSpec>;
}

export interface EvalExtractRequest {
  script?: string;
  schema?: ExtractSchema;
  tabId: number;
  maxBytes?: number;
  timeoutMs?: number;
}

export interface EvalExtractResponse {
  ok: true;
  mode: 'schema' | 'script';
  url: string;
  matchedDomain: string;
  data: unknown;
  truncated: boolean;
  bytes: number;
  maxBytes: number;
  redactedCount: number;
  durationMs: number;
}

/**
 * Self-contained CSP-immune declarative DOM extractor executed in ISOLATED world.
 */
function extractBySchemaInPage(
  schema: ExtractSchema
): { ok: true; data: unknown } | { ok: false; error: string } {
  try {
    const sensitiveMetaRe =
      /(password|passwd|pwd|cvv|cvc|cc-number|card.?num|otp|sms.?code|verify.?code|secret|token|密码|验证码|银行卡|安全码|支付密码)/i;

    const isSensitiveInput = (el: Element): boolean => {
      const tag = el.tagName.toLowerCase();
      if (tag !== 'input' && tag !== 'textarea') return false;
      const inp = el as HTMLInputElement;
      if (tag === 'input' && inp.type === 'password') return true;
      const meta = [
        inp.autocomplete,
        inp.name,
        inp.id,
        inp.getAttribute('aria-label'),
        inp.getAttribute('placeholder'),
      ]
        .filter(Boolean)
        .join(' ');
      return sensitiveMetaRe.test(meta);
    };

    const readNodeValue = (
      node: Element | null,
      specObj: Exclude<ExtractFieldSpec, string>
    ): unknown => {
      if (specObj.exists) {
        if (!node) return false;
        const st = window.getComputedStyle(node);
        const r = node.getBoundingClientRect();
        return (
          st.display !== 'none' &&
          st.visibility !== 'hidden' &&
          parseFloat(st.opacity) !== 0 &&
          r.width > 0 &&
          r.height > 0
        );
      }
      if (!node) return null;
      if (isSensitiveInput(node)) return '[REDACTED_SENSITIVE_FIELD]';

      let raw: string;
      if (specObj.attr) {
        if (specObj.attr === 'value' && 'value' in node) {
          raw = String((node as HTMLInputElement).value ?? '');
        } else if (specObj.attr === 'href' && node instanceof HTMLAnchorElement) {
          raw = node.href;
        } else if (specObj.attr === 'src' && 'src' in node) {
          raw = String((node as HTMLImageElement).src ?? '');
        } else {
          raw = node.getAttribute(specObj.attr) ?? '';
        }
      } else {
        raw = ((node as HTMLElement).innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
      }

      if (specObj.regex) {
        try {
          const re = new RegExp(specObj.regex);
          const m = raw.match(re);
          raw = m ? (m[1] ?? m[0]) : '';
        } catch {
          // Ignore malformed regex
        }
      }

      if (specObj.number) {
        const numMatch = raw.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
        return numMatch ? Number(numMatch[0]) : null;
      }

      return raw;
    };

    const extractFieldsFromScope = (scope: ParentNode): Record<string, unknown> => {
      const record: Record<string, unknown> = {};
      for (const [key, rawSpec] of Object.entries(schema.fields ?? {})) {
        const specObj: Exclude<ExtractFieldSpec, string> =
          typeof rawSpec === 'string' ? { selector: rawSpec } : rawSpec;
        const sel = specObj.selector?.trim();

        if (specObj.all) {
          const nodes = sel ? Array.from(scope.querySelectorAll(sel)) : [];
          record[key] = nodes.map((n) =>
            readNodeValue(n, { ...specObj, all: false })
          );
          continue;
        }

        const target: Element | null = sel
          ? scope.querySelector(sel)
          : scope instanceof Element
            ? scope
            : document.body;
        record[key] = readNodeValue(target, specObj);
      }
      return record;
    };

    if (schema.root && schema.root.trim()) {
      const limit = Math.min(200, Math.max(1, Math.round(schema.limit ?? 30)));
      const roots = Array.from(document.querySelectorAll(schema.root.trim())).slice(0, limit);
      return {
        ok: true,
        data: roots.map((el) => extractFieldsFromScope(el)),
      };
    }

    return {
      ok: true,
      data: extractFieldsFromScope(document),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Self-contained custom JS extractor executed in page MAIN world with timeout protection.
 */
async function extractByScriptInPage(
  source: string,
  timeoutMs: number
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  try {
    const trimmed = source.trim();
    if (!trimmed) {
      return { ok: false, error: 'script 不能为空' };
    }

    // Support both expression functions (`() => ...`, `async () => ...`, `function(){...}`)
    // and direct function bodies (`const items = ...; return items;`).
    let runner: (() => unknown) | null = null;
    try {
      const maybeFn = new Function(`"use strict"; return (${trimmed});`)();
      if (typeof maybeFn === 'function') {
        runner = maybeFn as () => unknown;
      }
    } catch {
      // Fallback: treat input as function body
    }

    if (!runner) {
      const bodyFn = new Function(`"use strict"; return (async () => {\n${trimmed}\n})();`);
      runner = () => bodyFn();
    }

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`页面提取脚本执行超时（>${timeoutMs}ms）`)), timeoutMs);
    });

    const rawResult = await Promise.race([Promise.resolve().then(() => runner!()), timeoutPromise]);
    // Ensure structured-cloneable JSON output inside page context
    const safeJson = rawResult === undefined ? null : JSON.parse(JSON.stringify(rawResult));
    return { ok: true, data: safeJson };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/unsafe-eval|Content Security Policy/i.test(msg)) {
      return {
        ok: false,
        error: `目标站点 CSP 策略禁止动态 eval 执行自定义 JS（${msg}）。请改用 schema 声明式 CSS 结构化提取（100% 不受 CSP 限制）。`,
      };
    }
    return { ok: false, error: msg };
  }
}

export async function executePageExtraction(
  req: EvalExtractRequest,
  settings: ExtensionSettings
): Promise<EvalExtractResponse> {
  const startMs = Date.now();
  if (!settings.scriptExecution.enabled) {
    throw new Error(
      '页面脚本提取功能未开启。请先在 AnySail 设置页「工作流与自动化 -> 页面脚本提取」中开启并配置域名白名单。'
    );
  }

  const tab = await chrome.tabs.get(req.tabId).catch(() => null);
  if (!tab?.url) {
    throw new Error('找不到目标标签页或无法读取页面地址');
  }

  const domainCheck = isDomainAllowedForScript(
    tab.url,
    settings.scriptExecution.allowedDomains,
    settings.safety.blockedDomains
  );
  if (!domainCheck.allowed) {
    throw new Error(domainCheck.reason);
  }

  const hasSchema = Boolean(req.schema && req.schema.fields && Object.keys(req.schema.fields).length > 0);
  const hasScript = Boolean(req.script && req.script.trim().length > 0);
  if (!hasSchema && !hasScript) {
    throw new Error('eval_extract 需要提供 schema（推荐，不受 CSP 限制）或 script（自定义 JS 提取函数）');
  }

  const effectiveMaxBytes = normalizeScriptMaxBytes(
    req.maxBytes !== undefined
      ? Math.min(req.maxBytes, settings.scriptExecution.maxResultBytes)
      : settings.scriptExecution.maxResultBytes,
    settings.scriptExecution.maxResultBytes
  );
  const timeoutMs = Math.min(15_000, Math.max(500, Math.round(req.timeoutMs ?? 5000)));

  let rawResult: { ok: boolean; data?: unknown; error?: string } | undefined;
  let mode: 'schema' | 'script' = 'schema';

  if (hasSchema && req.schema) {
    mode = 'schema';
    const injected = await chrome.scripting.executeScript({
      target: { tabId: req.tabId },
      world: 'ISOLATED',
      func: extractBySchemaInPage,
      args: [req.schema],
    });
    rawResult = injected[0]?.result as typeof rawResult;
  } else if (hasScript && req.script) {
    mode = 'script';
    const injected = await chrome.scripting.executeScript({
      target: { tabId: req.tabId },
      world: 'MAIN',
      func: extractByScriptInPage,
      args: [req.script, timeoutMs],
    });
    rawResult = injected[0]?.result as typeof rawResult;
  }

  if (!rawResult || !rawResult.ok) {
    throw new Error(rawResult?.error ?? '页面脚本提取失败，未返回结果');
  }

  const sanitized = sanitizeExtractedResult(rawResult.data, effectiveMaxBytes);
  return {
    ok: true,
    mode,
    url: tab.url,
    matchedDomain: domainCheck.matchedDomain,
    data: sanitized.data,
    truncated: sanitized.truncated,
    bytes: sanitized.bytes,
    maxBytes: sanitized.maxBytes,
    redactedCount: sanitized.redactedCount,
    durationMs: Date.now() - startMs,
  };
}
