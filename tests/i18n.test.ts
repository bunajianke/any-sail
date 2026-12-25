import { describe, expect, it } from 'vitest';
import { sanitizeGeneratedLanguagePack } from '@/core/agent/i18n-generator';
import {
  createTranslator,
  matchBuiltinLocale,
  resolveLocaleDictionary,
} from '@/shared/i18n';

describe('i18n locale detection and translation', () => {
  it('maps browser language tags accurately to built-in locales', () => {
    expect(matchBuiltinLocale('zh-CN')).toBe('zh-CN');
    expect(matchBuiltinLocale('zh_Hans_CN')).toBe('zh-CN');
    expect(matchBuiltinLocale('zh-TW')).toBe('zh-TW');
    expect(matchBuiltinLocale('zh-HK')).toBe('zh-TW');
    expect(matchBuiltinLocale('ja-JP')).toBe('ja');
    expect(matchBuiltinLocale('ko')).toBe('ko');
    expect(matchBuiltinLocale('es-MX')).toBe('es');
    expect(matchBuiltinLocale('fr-CA')).toBe('fr');
    expect(matchBuiltinLocale('de-AT')).toBe('de');
    expect(matchBuiltinLocale('en-US')).toBe('en');
    expect(matchBuiltinLocale('pt-BR')).toBeNull();
  });

  it('auto-detects browser language and falls back to English for unknown locales', () => {
    const ja = resolveLocaleDictionary('auto', [], 'ja-JP');
    expect(ja.resolvedCode).toBe('ja');
    const tJa = createTranslator(ja.dict);
    expect(tJa('completedSteps', { count: 4 })).toBe('4 件の操作を完了');

    const fallbackEn = resolveLocaleDictionary('auto', [], 'sv-SE');
    expect(fallbackEn.resolvedCode).toBe('en');
    expect(createTranslator(fallbackEn.dict)('save')).toBe('Save');
  });

  it('sanitizes AI-generated language packs, preserves placeholders, and activates them', () => {
    const pack = sanitizeGeneratedLanguagePack(
      JSON.stringify({
        code: 'pt-BR',
        name: 'Português (Brasil)',
        messages: {
          save: 'Salvar',
          completedSteps: '{count} ações concluídas',
          // Intentionally missing placeholder to test safety fallback
          testSuccess: 'Conectado sem tempo',
        },
      }),
      'Português',
      'OpenAI (gpt-4.1-mini)'
    );

    expect(pack.code).toBe('pt-BR');
    expect(pack.name).toBe('Português (Brasil)');
    expect(pack.messages.save).toBe('Salvar');
    expect(pack.messages.completedSteps).toBe('{count} ações concluídas');
    // Missing {ms} placeholder safely falls back to English source string
    expect(pack.messages.testSuccess).toBe('Connected ({ms} ms)');

    // Auto mode picks matching custom pack when browser matches pt-BR!
    const autoMatched = resolveLocaleDictionary('auto', [pack], 'pt-BR');
    expect(autoMatched.resolvedCode).toBe('pt-BR');
    expect(createTranslator(autoMatched.dict)('save')).toBe('Salvar');
  });
});
