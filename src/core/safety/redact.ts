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

export function redactSensitiveText(input: string): string {
  if (!input) return input;
  return input
    // OpenAI / Anthropic / common API keys
    .replace(/\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_API_KEY]')
    // Google API keys
    .replace(/\bAIza[0-9A-Za-z_-]{25,}\b/g, '[REDACTED_API_KEY]')
    // Credit-card-like 13-19 digit sequences separated by optional spaces/hyphens
    .replace(/\b(?:\d[ -]?){13,19}\b/g, (match) => {
      const digits = match.replace(/\D/g, '');
      if (digits.length >= 13 && digits.length <= 19) {
        return '[REDACTED_CARD]';
      }
      return match;
    });
}
