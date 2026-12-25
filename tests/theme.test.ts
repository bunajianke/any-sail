import { describe, expect, it } from 'vitest';
import {
  nextThemePreference,
  normalizeThemePreference,
  resolveTheme,
} from '../src/shared/theme';

describe('theme preference helpers', () => {
  it('normalizes invalid values to system', () => {
    expect(normalizeThemePreference(undefined)).toBe('system');
    expect(normalizeThemePreference('sepia')).toBe('system');
    expect(normalizeThemePreference('dark')).toBe('dark');
    expect(normalizeThemePreference('light')).toBe('light');
  });

  it('resolves system theme from OS preference and respects explicit overrides', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('light', true)).toBe('light');
  });

  it('cycles cleanly system -> dark -> light -> system', () => {
    expect(nextThemePreference('system')).toBe('dark');
    expect(nextThemePreference('dark')).toBe('light');
    expect(nextThemePreference('light')).toBe('system');
  });
});
