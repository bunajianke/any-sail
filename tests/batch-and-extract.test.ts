import { describe, expect, it } from 'vitest';
import { ANYSAIL_MCP_TOOLS } from '../bridge/mcp-server';
import { assessToolRisk } from '@/core/safety/classifier';
import {
  isDomainAllowedForScript,
  normalizeAllowedDomainEntry,
  normalizeScriptMaxBytes,
  sanitizeExtractedResult,
} from '@/core/safety/script-policy';

describe('Script extraction security policy (allowlist, redaction, byte cap)', () => {
  it('enforces explicit domain allowlist, subdomain matching, and blocklist precedence', () => {
    expect(
      isDomainAllowedForScript('https://www.goofish.com/search?q=ddr5', ['goofish.com'], ['1password.com'])
    ).toEqual({ allowed: true, matchedDomain: 'goofish.com' });

    // Suffix spoofing must fail
    expect(
      isDomainAllowedForScript('https://evilgoofish.com/search', ['goofish.com'], []).allowed
    ).toBe(false);

    // Blocklist always overrides allowlist
    expect(
      isDomainAllowedForScript('https://vault.1password.com/', ['1password.com'], ['1password.com']).allowed
    ).toBe(false);

    // Empty allowlist or wildcards are rejected
    expect(normalizeAllowedDomainEntry('*')).toBeNull();
    expect(normalizeAllowedDomainEntry('https://www.goofish.com/foo')).toBe('www.goofish.com');
    expect(isDomainAllowedForScript('https://www.goofish.com/', [], []).allowed).toBe(false);
  });

  it('redacts sensitive object keys, Bearer/JWT tokens, and credit cards recursively', () => {
    const res = sanitizeExtractedResult(
      {
        items: [
          { title: '金士顿 DDR5 32G', price: 580, city: '杭州' },
        ],
        password: 'my-secret-password',
        cookie: 'session=xyz123',
        note: 'token Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456 and card 4111-1111-1111-1111',
      },
      65536
    );
    expect(res.truncated).toBe(false);
    expect(res.redactedCount).toBeGreaterThanOrEqual(3);
    const data = res.data as Record<string, unknown>;
    expect(data.password).toBe('[REDACTED_SENSITIVE_FIELD]');
    expect(data.cookie).toBe('[REDACTED_SENSITIVE_FIELD]');
    expect(String(data.note)).not.toContain('eyJhbGci');
    expect(String(data.note)).not.toContain('4111-1111');
  });

  it('preserves 13-digit Xianyu item URLs (both non-Luhn and Luhn-colliding) during extraction', () => {
    const res = sanitizeExtractedResult(
      {
        items: [
          {
            title: 'DDR5 32G 内存条 A',
            price: 520,
            href: 'https://www.goofish.com/item?id=1023456789012',
          },
          {
            title: 'DDR5 32G 内存条 B',
            price: 510,
            href: 'https://www.goofish.com/item?id=1000000000009',
          },
        ],
      },
      65536
    );
    expect(res.redactedCount).toBe(0);
    const data = res.data as { items: Array<{ href: string }> };
    expect(data.items[0].href).toBe('https://www.goofish.com/item?id=1023456789012');
    expect(data.items[1].href).toBe('https://www.goofish.com/item?id=1000000000009');
  });

  it('truncates oversized array results cleanly within maxBytes', () => {
    const bigList = Array.from({ length: 120 }, (_, i) => ({
      id: i,
      title: `DDR5 32G 内存条商品描述测试条目 #${i} `.repeat(4),
      price: 500 + i,
    }));
    const res = sanitizeExtractedResult(bigList, 4096);
    expect(res.truncated).toBe(true);
    expect(res.bytes).toBeLessThanOrEqual(4096);
    const wrapped = res.data as { items: unknown[]; truncated: boolean; omittedCount: number };
    expect(wrapped.truncated).toBe(true);
    expect(wrapped.items.length).toBeGreaterThan(0);
    expect(wrapped.omittedCount).toBeGreaterThan(0);
  });

  it('clamps maxResultBytes safely between 4KB and 256KB', () => {
    expect(normalizeScriptMaxBytes(100)).toBe(4096);
    expect(normalizeScriptMaxBytes(9999999)).toBe(262144);
    expect(normalizeScriptMaxBytes(undefined)).toBe(65536);
  });
});

describe('MCP catalog & risk assessment for browser_run_batch and browser_eval_extract', () => {
  it('exposes browser_run_batch and browser_eval_extract in MCP tool catalog', () => {
    const names = ANYSAIL_MCP_TOOLS.map((t) => t.name);
    expect(names).toContain('browser_run_batch');
    expect(names).toContain('browser_eval_extract');
  });

  it('flags checkout URLs inside run_batch as high risk while keeping read-only batches low risk', () => {
    expect(
      assessToolRisk('run_batch', {
        steps: [
          { action: 'open_tab', url: 'https://www.goofish.com/search?q=ddr5' },
          { action: 'extract', schema: { root: '.card', fields: { price: '.price' } } },
        ],
      }).level
    ).toBe('low');

    expect(
      assessToolRisk('run_batch', {
        steps: [{ action: 'navigate', url: 'https://shop.example.com/checkout' }],
      }).level
    ).toBe('high');
  });
});
