import { PROVIDER_PRESETS } from '@/shared/presets';
import type { LLMResponse, ProviderProfile } from '@/shared/types';
import { anthropicAdapter } from './anthropic';
import { geminiAdapter } from './gemini';
import { openaiCompatibleAdapter } from './openai';
import { stripTrailingSlash, type LLMCallOptions, type LLMProviderAdapter } from './types';

export function getProviderAdapter(protocol: ProviderProfile['protocol']): LLMProviderAdapter {
  switch (protocol) {
    case 'anthropic':
      return anthropicAdapter;
    case 'gemini':
      return geminiAdapter;
    case 'openai-compatible':
    default:
      return openaiCompatibleAdapter;
  }
}

export async function callLLM(
  provider: ProviderProfile,
  options: LLMCallOptions
): Promise<LLMResponse> {
  const adapter = getProviderAdapter(provider.protocol);
  return adapter.call(provider, options);
}

export async function testProviderConnection(
  provider: ProviderProfile
): Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }> {
  const start = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await callLLM(provider, {
        messages: [
          {
            role: 'user',
            content: 'Reply with exactly: OK',
          },
        ],
        maxTokens: 32,
        temperature: 0,
        signal: controller.signal,
      });
      return {
        ok: true,
        latencyMs: Date.now() - start,
        reply: response.content || 'OK',
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function listProviderModels(
  provider: ProviderProfile
): Promise<{ ok: boolean; models: string[]; source: 'live' | 'preset' }> {
  const matchedPreset = PROVIDER_PRESETS.find((p) => {
    if (p.baseUrl !== provider.baseUrl) return false;
    if (provider.model.startsWith('codex/')) return p.key === 'local-codex-cli';
    if (provider.model.startsWith('gemini/')) return p.key === 'local-gemini-cli';
    return true;
  });

  const fallbackList = Array.from(
    new Set([provider.model, ...(matchedPreset?.suggestedModels ?? [])].filter(Boolean))
  );

  if (provider.protocol !== 'openai-compatible') {
    return { ok: true, models: fallbackList, source: 'preset' };
  }

  const cleanBase = stripTrailingSlash(provider.baseUrl).replace(/\/chat\/completions$/, '');
  const endpoint = `${cleanBase}/models`;
  const headers: Record<string, string> = {
    ...(provider.customHeaders ?? {}),
  };
  if (provider.apiKey.trim()) {
    headers.Authorization = `Bearer ${provider.apiKey.trim()}`;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const res = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, models: fallbackList, source: 'preset' };
      }
      const data = (await res.json()) as {
        data?: Array<{ id?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };

      let rawIds: string[] = [];
      if (Array.isArray(data.data)) {
        rawIds = data.data
          .map((item) => item?.id?.trim() ?? '')
          .filter(Boolean);
      } else if (Array.isArray(data.models)) {
        rawIds = data.models
          .map((item) => (item?.id ?? item?.name ?? '').trim())
          .filter(Boolean);
      }

      if (rawIds.length === 0) {
        return { ok: true, models: fallbackList, source: 'preset' };
      }

      // Scope local CLI bridge models to the active CLI backend if applicable
      const lowerName = provider.name.toLowerCase();
      if (provider.model.startsWith('codex/') || lowerName.includes('codex')) {
        const codexOnly = rawIds.filter((id) => id.startsWith('codex/'));
        if (codexOnly.length > 0) rawIds = codexOnly;
      } else if (provider.model.startsWith('gemini/') || lowerName.includes('gemini cli')) {
        const geminiOnly = rawIds.filter((id) => id.startsWith('gemini/'));
        if (geminiOnly.length > 0) rawIds = geminiOnly;
      }

      const merged = Array.from(new Set([provider.model, ...rawIds].filter(Boolean))).slice(
        0,
        40
      );
      return { ok: true, models: merged, source: 'live' };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { ok: false, models: fallbackList, source: 'preset' };
  }
}
