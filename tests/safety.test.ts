import { describe, expect, it } from 'vitest';
import { computeSameDomainStaggerDelays } from '@/core/browser/controller';
import { shouldAutoCaptureVision } from '@/core/browser/tools';
import {
  assessToolRisk,
  isBlockedDomain,
  requiresApproval,
} from '@/core/safety/classifier';
import { isSensitiveFieldMeta, isValidLuhn, redactSensitiveText } from '@/core/safety/redact';
import { MAX_STEPS_DEFAULT, normalizeMaxSteps } from '@/shared/presets';

describe('Safety redaction', () => {
  it('detects password, OTP, and credit card inputs', () => {
    expect(isSensitiveFieldMeta({ type: 'password' })).toBe(true);
    expect(isSensitiveFieldMeta({ autocomplete: 'cc-number' })).toBe(true);
    expect(isSensitiveFieldMeta({ placeholder: '请输入短信验证码' })).toBe(true);
    expect(isSensitiveFieldMeta({ name: 'api_key' })).toBe(true);
    expect(isSensitiveFieldMeta({ type: 'text', placeholder: '搜索商品' })).toBe(false);
  });

  it('validates Luhn checksums accurately', () => {
    expect(isValidLuhn('4111111111111111')).toBe(true); // Visa test card
    expect(isValidLuhn('378282246310005')).toBe(true); // Amex 15-digit
    expect(isValidLuhn('5500000000000004')).toBe(true); // Mastercard 16-digit
    expect(isValidLuhn('1000000000009')).toBe(true); // 13-digit Luhn-valid number
    expect(isValidLuhn('1023456789012')).toBe(false); // 13-digit non-Luhn item ID
    expect(isValidLuhn('0000000000000')).toBe(false); // All zeros rejected
    expect(isValidLuhn('123456789012')).toBe(false); // Too short (12 digits)
  });

  it('redacts API keys and valid credit card numbers from page text', () => {
    const raw =
      'Key sk-proj-abcdefghijklmnop123456, Visa 4111-1111-1111-1111, Amex 3782 822463 10005, raw 5500000000000004';
    const cleaned = redactSensitiveText(raw);
    expect(cleaned).not.toContain('sk-proj-');
    expect(cleaned).not.toContain('4111-1111');
    expect(cleaned).not.toContain('3782 822463');
    expect(cleaned).not.toContain('5500000000000004');
    expect(cleaned).toContain('[REDACTED_API_KEY]');
    expect(cleaned.match(/\[REDACTED_CARD\]/g)).toHaveLength(3);
  });

  it('does not redact non-Luhn numeric IDs, timestamps, or URL item IDs (even Luhn-valid ones)', () => {
    const nonLuhnItemUrl = 'https://www.goofish.com/item?id=1023456789012';
    const luhnCollidingItemUrl = 'https://www.goofish.com/item?id=1000000000009';
    const luhnCollidingLongUrl = `https://www.goofish.com/item?spm=${'a'.repeat(320)}&id=1000000000009`;
    const luhnCollidingRelativeUrl = '/item?id=1000000000009';
    const luhnCollidingPathUrl = 'https://shop.example.com/item/1000000000009.html';
    const nonLuhnOrder = '订单号 202612301443480001 时间戳 1735540000000';

    expect(redactSensitiveText(nonLuhnItemUrl)).toBe(nonLuhnItemUrl);
    expect(redactSensitiveText(luhnCollidingItemUrl)).toBe(luhnCollidingItemUrl);
    expect(redactSensitiveText(luhnCollidingLongUrl)).toBe(luhnCollidingLongUrl);
    expect(redactSensitiveText(luhnCollidingRelativeUrl)).toBe(luhnCollidingRelativeUrl);
    expect(redactSensitiveText(luhnCollidingPathUrl)).toBe(luhnCollidingPathUrl);
    expect(redactSensitiveText(nonLuhnOrder)).toBe(nonLuhnOrder);
    expect(redactSensitiveText('0000000000000')).toBe('0000000000000');

    // Still redact valid cards in non-ID URL query parameters
    const sensitiveUrl = 'https://pay.example.com/submit?card=4111111111111111';
    expect(redactSensitiveText(sensitiveUrl)).toBe(
      'https://pay.example.com/submit?card=[REDACTED_CARD]'
    );
  });
});

describe('Risk classification and domain blocking', () => {
  it('blocks internal browser URLs and configured domains including subdomains', () => {
    expect(isBlockedDomain('chrome://settings', [])).toBe(true);
    expect(isBlockedDomain('https://vault.1password.com/login', ['1password.com'])).toBe(true);
    expect(isBlockedDomain('https://example.com', ['1password.com'])).toBe(false);
  });

  it('flags payment and deletion clicks as high risk', () => {
    const res1 = assessToolRisk('click_element', { element_id: 5 }, {
      id: 5,
      tag: 'button',
      text: '确认支付 ¥299',
      inViewport: true,
      rect: { x: 0, y: 0, width: 100, height: 40 },
    });
    expect(res1.level).toBe('high');

    const res2 = assessToolRisk('click_element', { element_id: 8 }, {
      id: 8,
      tag: 'button',
      text: 'Delete Account Permanently',
      inViewport: true,
      rect: { x: 0, y: 0, width: 100, height: 40 },
    });
    expect(res2.level).toBe('high');

    const res3 = assessToolRisk('scroll_page', { direction: 'down' });
    expect(res3.level).toBe('low');

    const res4 = assessToolRisk(
      'click_at',
      { x: 200, y: 300, reason: '立即支付按钮' },
      undefined,
      'https://shop.example.com/checkout'
    );
    expect(res4.level).toBe('high');
  });

  it('respects approval mode settings', () => {
    expect(requiresApproval('high', 'high-only')).toBe(true);
    expect(requiresApproval('medium', 'high-only')).toBe(false);
    expect(requiresApproval('medium', 'medium-and-high')).toBe(true);
    expect(requiresApproval('low', 'always-ask')).toBe(false);
  });

  it('assesses batch tab tools safely and flags checkout URLs inside open_tabs', () => {
    expect(
      assessToolRisk('open_tabs', {
        urls: ['https://github.com/wxt-dev/wxt', 'https://github.com/PlasmoHQ/plasmo'],
      }).level
    ).toBe('low');

    expect(
      assessToolRisk('open_tabs', {
        urls: ['https://example.com', 'https://shop.example.com/checkout'],
      }).level
    ).toBe('high');

    expect(assessToolRisk('read_tabs', { tab_ids: [1, 2] }).level).toBe('low');
    expect(assessToolRisk('close_tabs', { tab_ids: [1, 2] }).level).toBe('low');
  });

  it('staggers repeated hostnames while keeping distinct domains at 0ms', () => {
    const delays = computeSameDomainStaggerDelays(
      [
        'https://github.com/wxt-dev/wxt',
        'https://wxt.dev/guide',
        'https://github.com/PlasmoHQ/plasmo',
        'https://github.com/crxjs/chrome-extension-tools',
      ],
      260,
      440,
      () => 0.5
    );
    expect(delays).toEqual([0, 0, 350, 700]);
  });

  it('triggers adaptive on-demand vision only on tool errors or sparse DOM pages', () => {
    const richSnap = {
      url: 'https://github.com/wxt-dev/wxt',
      title: 'WXT',
      scrollY: 0,
      scrollHeight: 2000,
      viewportHeight: 900,
      viewportWidth: 1280,
      textExcerpt: 'A'.repeat(400),
      elements: [1, 2, 3, 4, 5].map((id) => ({
        id,
        tag: 'a',
        text: `Link ${id}`,
        inViewport: true,
        rect: { x: 0, y: 0, width: 50, height: 20 },
      })),
      redactedCount: 0,
      capturedAt: Date.now(),
    };
    const sparseCanvasSnap = {
      ...richSnap,
      textExcerpt: 'Canvas App',
      elements: [],
    };

    expect(shouldAutoCaptureVision(richSnap, 0)).toBe(false);
    expect(shouldAutoCaptureVision(richSnap, 1)).toBe(true);
    expect(shouldAutoCaptureVision(sparseCanvasSnap, 0)).toBe(true);
  });

  it('normalizes maxSteps with 0 as unlimited and finite range 5-500', () => {
    expect(MAX_STEPS_DEFAULT).toBe(50);
    expect(normalizeMaxSteps(0)).toBe(0);
    expect(normalizeMaxSteps('0')).toBe(0);
    expect(normalizeMaxSteps(-3)).toBe(0);
    expect(normalizeMaxSteps(2)).toBe(5);
    expect(normalizeMaxSteps(120)).toBe(120);
    expect(normalizeMaxSteps(999)).toBe(500);
    expect(normalizeMaxSteps('abc', 80)).toBe(80);
  });
});
