import { callLLM } from '@/core/llm';
import { EN_MESSAGES } from '@/shared/i18n/locales/en';
import type {
  CustomLanguagePack,
  MessageKey,
  TranslationDictionary,
} from '@/shared/i18n/types';
import type { ProviderProfile } from '@/shared/types';

function extractJsonObject(raw: string): string | null {
  const trimmed = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const text = fence ? fence[1].trim() : trimmed;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  return text.slice(start, end + 1);
}

function preservePlaceholders(source: string, translated: string): string {
  const placeholders = source.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  for (const ph of placeholders) {
    if (!translated.includes(ph)) {
      return source;
    }
  }
  return translated;
}

export function sanitizeGeneratedLanguagePack(
  raw: string,
  targetLanguage: string,
  providerLabel?: string
): CustomLanguagePack {
  const jsonStr = extractJsonObject(raw);
  if (!jsonStr) {
    throw new Error('AI 未返回有效的 JSON 翻译结果，请重试或换一个模型。');
  }

  let parsed: {
    code?: unknown;
    name?: unknown;
    messages?: Record<string, unknown>;
  };

  try {
    parsed = JSON.parse(jsonStr) as {
      code?: unknown;
      name?: unknown;
      messages?: Record<string, unknown>;
    };
  } catch {
    throw new Error('解析 AI 翻译 JSON 失败，请重试。');
  }

  // Support either { code, name, messages: { ... } } or flat { save: "...", ... }
  const rawMessages: Record<string, unknown> =
    parsed.messages && typeof parsed.messages === 'object'
      ? parsed.messages
      : (parsed as Record<string, unknown>);

  const merged: Record<string, string> = {};
  const keys = Object.keys(EN_MESSAGES) as MessageKey[];
  let translatedCount = 0;

  for (const key of keys) {
    const fallbackVal = EN_MESSAGES[key];
    const candidate = rawMessages[key];
    if (typeof candidate === 'string' && candidate.trim()) {
      const cleaned = preservePlaceholders(fallbackVal, candidate.trim());
      merged[key] = cleaned;
      if (cleaned !== fallbackVal) translatedCount += 1;
    } else {
      merged[key] = fallbackVal;
    }
  }

  if (translatedCount === 0) {
    throw new Error('模型返回的翻译内容为空，请重试。');
  }

  const cleanCode =
    typeof parsed.code === 'string' && parsed.code.trim()
      ? parsed.code.trim().slice(0, 16)
      : targetLanguage
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, '')
          .slice(0, 12) || 'custom';

  const cleanName =
    typeof parsed.name === 'string' && parsed.name.trim()
      ? parsed.name.trim().slice(0, 32)
      : targetLanguage.trim().slice(0, 32);

  return {
    id: `lang_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    code: cleanCode,
    name: cleanName,
    createdAt: Date.now(),
    generatedBy: providerLabel,
    messages: merged as unknown as TranslationDictionary,
  };
}

export async function generateLanguagePackWithAI(
  provider: ProviderProfile,
  targetLanguage: string
): Promise<CustomLanguagePack> {
  const target = targetLanguage.trim();
  if (!target) {
    throw new Error('请输入目标语言名称');
  }

  const systemPrompt = `You are a professional UI localization engineer for the AnySail Chrome browser extension.
Translate the provided English UI dictionary into the requested target language with crisp, natural, Apple-style concise copy.

Strict rules:
1. Preserve EVERY exact key name in "messages".
2. Preserve EVERY interpolation placeholder verbatim (such as {count}, {ms}, {name}, {lang}, {error}).
3. Keep labels short and ergonomic for a 360px Chrome Side Panel.
4. Keep brand/technical terms like "AnySail", "API Key", "CDP", "Esc", "JSON", "CLI" natural for the target language.
5. Output ONLY a single valid JSON object (no markdown fences, no commentary) in this exact shape:
{
  "code": "BCP-47 locale tag, e.g. pt-BR, it, ru, vi, ar",
  "name": "Native display name of the target language, e.g. Português (Brasil)",
  "messages": { ...all translated keys... }
}`;

  const userPrompt = `Target language: ${target}

Source English dictionary (JSON):
${JSON.stringify(EN_MESSAGES, null, 2)}

Return ONLY the translated JSON object now.`;

  const res = await callLLM(provider, {
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.15,
    maxTokens: 4096,
  });

  return sanitizeGeneratedLanguagePack(
    res.content,
    target,
    `${provider.name} (${provider.model})`
  );
}
