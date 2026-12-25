import { BUILTIN_DICTIONARIES, BUILTIN_LOCALE_OPTIONS } from './locales/more';
import type {
  BuiltinLocale,
  CustomLanguagePack,
  LocalePreference,
  MessageKey,
  TranslationDictionary,
} from './types';

export * from './types';
export { BUILTIN_DICTIONARIES, BUILTIN_LOCALE_OPTIONS };

export function detectBrowserLanguageTag(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.i18n?.getUILanguage) {
      return chrome.i18n.getUILanguage();
    }
  } catch {
    // ignore in Node / test environment
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language;
  }
  return 'en';
}

export function matchBuiltinLocale(rawTag: string): BuiltinLocale | null {
  const norm = rawTag.trim().toLowerCase().replace(/_/g, '-');
  if (!norm) return null;

  if (
    norm === 'zh-tw' ||
    norm === 'zh-hk' ||
    norm === 'zh-mo' ||
    norm.startsWith('zh-hant')
  ) {
    return 'zh-TW';
  }
  if (norm === 'zh' || norm.startsWith('zh-')) return 'zh-CN';
  if (norm === 'ja' || norm.startsWith('ja-')) return 'ja';
  if (norm === 'ko' || norm.startsWith('ko-')) return 'ko';
  if (norm === 'es' || norm.startsWith('es-')) return 'es';
  if (norm === 'fr' || norm.startsWith('fr-')) return 'fr';
  if (norm === 'de' || norm.startsWith('de-')) return 'de';
  if (norm === 'en' || norm.startsWith('en-')) return 'en';
  return null;
}

export function getBuiltinLocaleLabel(code: BuiltinLocale): string {
  return BUILTIN_LOCALE_OPTIONS.find((item) => item.code === code)?.nativeName ?? code;
}

export function resolveLocaleDictionary(
  preference: LocalePreference,
  customPacks: CustomLanguagePack[],
  browserTag = detectBrowserLanguageTag()
): {
  resolvedCode: string;
  resolvedLabel: string;
  dict: TranslationDictionary;
} {
  // 1. Explicit custom AI language pack
  if (preference.startsWith('custom:')) {
    const id = preference.slice('custom:'.length);
    const pack = customPacks.find((p) => p.id === id);
    if (pack) {
      return {
        resolvedCode: pack.code,
        resolvedLabel: pack.name,
        dict: { ...BUILTIN_DICTIONARIES.en, ...pack.messages },
      };
    }
  }

  // 2. Explicit built-in locale
  if (preference !== 'auto' && !preference.startsWith('custom:')) {
    const builtin = preference as BuiltinLocale;
    if (BUILTIN_DICTIONARIES[builtin]) {
      return {
        resolvedCode: builtin,
        resolvedLabel: getBuiltinLocaleLabel(builtin),
        dict: BUILTIN_DICTIONARIES[builtin],
      };
    }
  }

  // 3. Auto-detect from browser language
  const normBrowser = browserTag.trim().toLowerCase().replace(/_/g, '-');
  const matchingCustom = customPacks.find(
    (p) =>
      p.code.toLowerCase() === normBrowser ||
      normBrowser.startsWith(`${p.code.toLowerCase()}-`)
  );
  if (matchingCustom) {
    return {
      resolvedCode: matchingCustom.code,
      resolvedLabel: matchingCustom.name,
      dict: { ...BUILTIN_DICTIONARIES.en, ...matchingCustom.messages },
    };
  }

  const matchedBuiltin = matchBuiltinLocale(browserTag) ?? 'en';
  return {
    resolvedCode: matchedBuiltin,
    resolvedLabel: getBuiltinLocaleLabel(matchedBuiltin),
    dict: BUILTIN_DICTIONARIES[matchedBuiltin],
  };
}

export function createTranslator(dict: TranslationDictionary) {
  return function t(
    key: MessageKey,
    params?: Record<string, string | number>
  ): string {
    let text = dict[key] ?? BUILTIN_DICTIONARIES.en[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
      }
    }
    return text;
  };
}
