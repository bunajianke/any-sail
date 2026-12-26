import { describe, expect, it } from 'vitest';
import {
  decodeBridgePairCode,
  DEFAULT_BRIDGE_BASE_URL,
  encodeBridgePairCode,
} from '@/shared/pair-code';
import { getRemoteMcpSetupPrompt } from '@/shared/remote-prompt';

describe('Bridge single-line pair code & local AI MCP setup prompt', () => {
  it('round-trips canonical anysail-pair://v1 codes including surrounded chat text', () => {
    const code = encodeBridgePairCode({
      baseUrl: 'http://127.0.0.1:4325/v1/',
      token: 'anysail-local-abcdef1234567890',
    });
    expect(code.startsWith('anysail-pair://v1/')).toBe(true);

    const decoded = decodeBridgePairCode(`配对码：\`${code}\` 请粘贴进扩展`);
    expect(decoded).toEqual({
      baseUrl: 'http://127.0.0.1:4325/v1',
      token: 'anysail-local-abcdef1234567890',
    });
  });

  it('accepts raw bridge.json content and plain token strings seamlessly', () => {
    const fromJson = decodeBridgePairCode(
      JSON.stringify({
        token: 'anysail-local-json998877665544',
        baseUrl: 'http://127.0.0.1:4319/v1',
      })
    );
    expect(fromJson).toEqual({
      baseUrl: 'http://127.0.0.1:4319/v1',
      token: 'anysail-local-json998877665544',
    });

    const fromRawToken = decodeBridgePairCode('anysail-local-rawtoken12345678');
    expect(fromRawToken).toEqual({
      baseUrl: DEFAULT_BRIDGE_BASE_URL,
      token: 'anysail-local-rawtoken12345678',
    });

    expect(() => decodeBridgePairCode('   ')).toThrow();
    expect(() => decodeBridgePairCode('not valid with spaces')).toThrow();
  });

  it('provides localized AI auto-setup prompts for zh-CN, en, ja, ko', () => {
    expect(getRemoteMcpSetupPrompt('zh-CN')).toContain('anysail-pair://v1/');
    expect(getRemoteMcpSetupPrompt('en')).toContain('anysail-browser');
    expect(getRemoteMcpSetupPrompt('ja')).toContain('browser_status');
    expect(getRemoteMcpSetupPrompt('ko')).toContain('~/.anysail/bridge.json');
  });
});
