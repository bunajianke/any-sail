import type { ThemePreference } from './types';

export type ResolvedTheme = 'light' | 'dark';

const THEME_CACHE_KEY = 'anysail_theme_pref_v1';

export function normalizeThemePreference(raw: unknown): ThemePreference {
  if (raw === 'light' || raw === 'dark' || raw === 'system') {
    return raw;
  }
  return 'system';
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark = getSystemPrefersDark()
): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function nextThemePreference(current: ThemePreference): ThemePreference {
  if (current === 'system') return 'dark';
  if (current === 'dark') return 'light';
  return 'system';
}

function writeDomTheme(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

export function cacheThemePreference(preference: ThemePreference): void {
  try {
    localStorage.setItem(THEME_CACHE_KEY, preference);
  } catch {
    // Ignore storage quota / private mode issues
  }
}

/**
 * Synchronously applies the cached theme before React mounts so dark-mode
 * users never see a bright white flash while chrome.storage.local resolves.
 */
export function applyCachedThemeSync(): ResolvedTheme {
  let cached: ThemePreference = 'system';
  try {
    cached = normalizeThemePreference(localStorage.getItem(THEME_CACHE_KEY));
  } catch {
    cached = 'system';
  }
  const resolved = resolveTheme(cached);
  writeDomTheme(resolved);
  return resolved;
}

/**
 * Applies the selected theme preference and subscribes to OS dark-mode changes
 * while preference === 'system'. Returns a cleanup function.
 */
export function subscribeTheme(preference: ThemePreference): () => void {
  cacheThemePreference(preference);
  writeDomTheme(resolveTheme(preference));

  if (
    preference !== 'system' ||
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function'
  ) {
    return () => {};
  }

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const onChange = (e: MediaQueryListEvent) => {
    writeDomTheme(e.matches ? 'dark' : 'light');
  };
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
