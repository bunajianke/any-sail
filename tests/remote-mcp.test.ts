import { EventEmitter } from 'node:events';
import type http from 'node:http';
import { describe, expect, it } from 'vitest';
import { ANYSAIL_MCP_TOOLS } from '../bridge/mcp-server';
import { ExtensionRemoteHub } from '../bridge/remote-hub';

function createFakeSseResponse() {
  const emitter = new EventEmitter();
  const chunks: string[] = [];
  const fake = Object.assign(emitter, {
    writableEnded: false,
    destroyed: false,
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    end() {
      this.writableEnded = true;
      emitter.emit('close');
    },
  });
  return { res: fake as unknown as http.ServerResponse, chunks };
}

describe('External AI Remote Hub & AnySail MCP Server', () => {
  it('exposes complete atomic browser tools and high-level browser_run_task in MCP catalog', () => {
    const names = ANYSAIL_MCP_TOOLS.map((t) => t.name);
    expect(names).toContain('browser_status');
    expect(names).toContain('browser_open_tabs');
    expect(names).toContain('browser_read_tabs');
    expect(names).toContain('browser_close_tabs');
    expect(names).toContain('browser_get_page_state');
    expect(names).toContain('browser_click_element');
    expect(names).toContain('browser_type_text');
    expect(names).toContain('browser_run_task');
  });

  it('dispatches commands over SSE to connected extension and resolves results cleanly', async () => {
    const hub = new ExtensionRemoteHub();
    expect(hub.isConnected()).toBe(false);

    await expect(
      hub.sendCommand({ kind: 'tool', toolName: 'list_tabs', args: {} }, 2000)
    ).rejects.toThrow(/未连接/);

    const { res, chunks } = createFakeSseResponse();
    hub.attachExtensionStream(res, { extensionId: 'ext_test', version: '0.1.0' });
    expect(hub.isConnected()).toBe(true);
    expect(hub.getStatus().extensionId).toBe('ext_test');
    expect(chunks[0]).toContain('event: ready');

    const cmdPromise = hub.sendCommand(
      { kind: 'tool', toolName: 'open_tabs', args: { urls: ['https://example.com'] } },
      5000
    );

    const cmdFrame = chunks.find((c) => c.includes('event: command'));
    expect(cmdFrame).toBeTruthy();
    const dataLine = cmdFrame!
      .split('\n')
      .find((line) => line.startsWith('data: '))!
      .slice('data: '.length);
    const envelope = JSON.parse(dataLine) as { id: string; toolName: string };
    expect(envelope.toolName).toBe('open_tabs');

    const matched = hub.resolveResult({
      id: envelope.id,
      ok: true,
      result: { summary: 'opened 1 tab', payload: 'URL: https://example.com' },
    });
    expect(matched).toBe(true);

    const finalRes = await cmdPromise;
    expect(finalRes.ok).toBe(true);
    expect((finalRes.result as { summary: string }).summary).toBe('opened 1 tab');

    hub.shutdown();
    expect(hub.isConnected()).toBe(false);
  });
});
