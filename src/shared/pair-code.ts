export interface BridgePairPayload {
  baseUrl: string;
  token: string;
}

export const DEFAULT_BRIDGE_BASE_URL = 'http://127.0.0.1:4319/v1';
const PAIR_PREFIX = 'anysail-pair://v1/';

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(encoded: string): string {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function normalizeBridgeUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_BRIDGE_BASE_URL;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Bridge 地址必须是 http:// 或 https://');
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
}

/**
 * Encodes `{ baseUrl, token }` into a compact single-line pairing string
 * safe for copy-paste across terminals, chats, and local AI outputs.
 */
export function encodeBridgePairCode(payload: BridgePairPayload): string {
  const baseUrl = normalizeBridgeUrl(payload.baseUrl);
  const token = payload.token.trim();
  if (!token) {
    throw new Error('生成配对码需要非空 Token');
  }
  const json = JSON.stringify({ u: baseUrl, t: token });
  return `${PAIR_PREFIX}${toBase64Url(json)}`;
}

/**
 * Parses a pairing input from any of three convenient formats:
 * 1. Canonical single-line pair code (`anysail-pair://v1/<base64url>`)
 * 2. JSON object (e.g. `~/.anysail/bridge.json` with `{ token, baseUrl? }` or `{ pairCode }`)
 * 3. Plain Token string (e.g. `anysail-local-...`, using default `http://127.0.0.1:4319/v1`)
 */
export function decodeBridgePairCode(rawInput: string): BridgePairPayload {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('请先粘贴配对码或 Token');
  }

  // Extract pair code even if user accidentally copied surrounding text or backticks
  const inlinePairMatch = trimmed.match(/anysail-pair:\/\/v1\/[A-Za-z0-9_-]+/);
  if (inlinePairMatch) {
    const body = inlinePairMatch[0].slice(PAIR_PREFIX.length);
    let parsed: { u?: unknown; t?: unknown; baseUrl?: unknown; token?: unknown };
    try {
      parsed = JSON.parse(fromBase64Url(body)) as typeof parsed;
    } catch {
      throw new Error('配对码格式损坏，请重新复制完整的 anysail-pair://v1/... 字符串');
    }
    const token = String(parsed.t ?? parsed.token ?? '').trim();
    if (!token) {
      throw new Error('配对码中缺少 Token');
    }
    const baseUrl = normalizeBridgeUrl(
      typeof parsed.u === 'string'
        ? parsed.u
        : typeof parsed.baseUrl === 'string'
          ? parsed.baseUrl
          : DEFAULT_BRIDGE_BASE_URL
    );
    return { baseUrl, token };
  }

  // Format 2: JSON from ~/.anysail/bridge.json
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    let parsed: {
      pairCode?: unknown;
      token?: unknown;
      apiKey?: unknown;
      baseUrl?: unknown;
    };
    try {
      parsed = JSON.parse(trimmed) as typeof parsed;
    } catch {
      throw new Error('JSON 格式不正确，请检查粘贴内容');
    }
    if (typeof parsed.pairCode === 'string' && parsed.pairCode.trim()) {
      return decodeBridgePairCode(parsed.pairCode);
    }
    const token = String(parsed.token ?? parsed.apiKey ?? '').trim();
    if (!token) {
      throw new Error('JSON 中未找到 token 字段');
    }
    const baseUrl = normalizeBridgeUrl(
      typeof parsed.baseUrl === 'string' ? parsed.baseUrl : DEFAULT_BRIDGE_BASE_URL
    );
    return { baseUrl, token };
  }

  // Format 3: Plain token string (single line, no whitespace)
  if (!/\s/.test(trimmed) && trimmed.length >= 12) {
    return {
      baseUrl: DEFAULT_BRIDGE_BASE_URL,
      token: trimmed,
    };
  }

  throw new Error(
    '无法识别该配对内容，请粘贴 anysail-pair://v1/... 配对码、bridge.json 内容或本机 Token'
  );
}
