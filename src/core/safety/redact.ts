export interface FieldMeta {
  tag?: string;
  type?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
}

const SENSITIVE_AUTOCOMPLETE = new Set([
  'current-password',
  'new-password',
  'one-time-code',
  'cc-number',
  'cc-csc',
  'cc-exp',
  'cc-exp-month',
  'cc-exp-year',
  'cc-name',
]);

const SENSITIVE_KEYWORD_RE =
  /(pass(word|code|phrase)?|pwd|cvv|cvc|card[\s_-]?num|credit[\s_-]?card|bank[\s_-]?account|ssn|social[\s_-]?security|otp|verification[\s_-]?code|2fa|totp|secret|api[\s_-]?key|access[\s_-]?token|密码|口令|验证码|动态码|安全码|银行卡|信用卡|身份证)/i;

export function isSensitiveFieldMeta(meta: FieldMeta): boolean {
  const type = (meta.type ?? '').toLowerCase();
  if (type === 'password') return true;

  const ac = (meta.autocomplete ?? '').toLowerCase().trim();
  if (ac && (SENSITIVE_AUTOCOMPLETE.has(ac) || ac.startsWith('cc-'))) {
    return true;
  }

  const combined = [meta.name, meta.id, meta.ariaLabel, meta.placeholder]
    .filter(Boolean)
    .join(' ');

  if (combined && SENSITIVE_KEYWORD_RE.test(combined)) {
    return true;
  }

  return false;
}

const CARD_CANDIDATE_RE = /\b\d(?:[ -]?\d){12,18}\b/g;

// Explicit non-sensitive identifier contexts inside URLs (query params or path segments)
// where a 13-19 digit numeric ID (e.g. Xianyu/Taobao 13-digit item IDs, timestamps, order IDs)
// could otherwise collide with Luhn checksums ~10% of the time.
const URL_PREFIX_RE = /^(?:https?:\/\/|\/\/|\/)/i;
const URL_ID_QUERY_SUFFIX_RE =
  /[?&](?:(?:(?:item|goods|product|sku|spu|offer|order|trade|shop|store|seller|user|post|article|video|comment|msg|message|room|live|feed|note|thread|topic|detail|deal|listing|auction|track|trace|req|request|log|event|page)_?)?id|tid|pid|gid|sid|uid|mid|cid|vid|bid|fid|nid|oid|sku|spu|timestamp|ts|t|v|version|seed|nonce|cursor|offset)=$/i;
const URL_ID_PATH_SUFFIX_RE =
  /\/(?:items?|products?|goods|details?|offers?|orders?|p|dp|gp\/product|status(?:es)?|posts?|articles?|videos?|notes?|listings?|deals?|threads?|topics?|users?|u|shop|store|sku|spu)\/$/i;

/**
 * Validates a numeric string with the ISO/IEC 7812 Luhn checksum algorithm.
 * Rejects non-digit input, lengths outside 13-19, and all-zero sequences.
 */
export function isValidLuhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits) || /^0+$/.test(digits)) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function extractPrecedingUrlToken(fullText: string, offset: number): string {
  const minStart = Math.max(0, offset - 2048);
  let start = offset;
  while (start > minStart) {
    const ch = fullText[start - 1];
    if (/[\s"'<>`()[\]{}]/.test(ch)) break;
    start -= 1;
  }
  return fullText.slice(start, offset);
}

function isNonSensitiveUrlIdentifier(fullText: string, offset: number, match: string): boolean {
  if (!/^\d{13,19}$/.test(match)) return false;
  const tokenBefore = extractPrecedingUrlToken(fullText, offset);
  if (!URL_PREFIX_RE.test(tokenBefore)) return false;
  return URL_ID_QUERY_SUFFIX_RE.test(tokenBefore) || URL_ID_PATH_SUFFIX_RE.test(tokenBefore);
}

export function redactSensitiveText(input: string): string {
  if (!input) return input;
  return input
    // OpenAI / Anthropic / common API keys
    .replace(/\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]')
    // Google API keys
    .replace(/\bAIza[0-9A-Za-z_-]{25,}\b/g, '[REDACTED_API_KEY]')
    // Credit-card-like 13-19 digit sequences separated by optional spaces or hyphens
    .replace(CARD_CANDIDATE_RE, (match, offset: number, fullText: string) => {
      // Reject mixed separators (e.g. "2026-12-30 19-34-02") or decimal fractional numbers
      if (match.includes(' ') && match.includes('-')) return match;
      if (offset > 0 && fullText[offset - 1] === '.') return match;

      const digits = match.replace(/\D/g, '');
      if (!isValidLuhn(digits)) {
        return match;
      }
      if (isNonSensitiveUrlIdentifier(fullText, offset, match)) {
        return match;
      }
      return '[REDACTED_CARD]';
    });
}
