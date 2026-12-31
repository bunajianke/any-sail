import { EventEmitter } from 'node:events';
import type http from 'node:http';
import { describe, expect, it } from 'vitest';
import { ANYSAIL_MCP_TOOLS } from '../bridge/mcp-server';
import { ExtensionRemoteHub } from '../bridge/remote-hub';
import { computeBatchJitterMs } from '@/core/browser/batch';
import {
  buildStableSelectorFromMeta,
  compileRecordedEventsToBatch,
} from '@/core/recorder/generator';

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

describe('Multi-Chrome profile routing in ExtensionRemoteHub', () => {
  it('maintains simultaneous daily and work Chrome connections and routes commands by profile', async () => {
    const hub = new ExtensionRemoteHub();
    const daily = createFakeSseResponse();
    const work = createFakeSseResponse();

    hub.attachExtensionStream(daily.res, { extensionId: 'ext_1', version: '0.5.0', profile: 'daily' });
    hub.attachExtensionStream(work.res, { extensionId: 'ext_2', version: '0.5.0', profile: 'work' });

    const status = hub.getStatus();
    expect(status.connected).toBe(true);
    expect(status.profiles.map((p) => p.profile).sort()).toEqual(['daily', 'work']);

    // Send command explicitly to "work"
    const workPromise = hub.sendCommand(
      { kind: 'tool', toolName: 'list_tabs', args: {} },
      3000,
      undefined,
      'work'
    );
    const workFrame = work.chunks.find((c) => c.includes('event: command'));
    expect(workFrame).toBeTruthy();
    expect(daily.chunks.some((c) => c.includes('event: command'))).toBe(false);

    const payload = JSON.parse(
      workFrame!
        .split('\n')
        .find((l) => l.startsWith('data: '))!
        .slice(6)
    ) as { id: string };
    hub.resolveResult({ id: payload.id, ok: true, result: { from: 'work' } });
    const resolved = await workPromise;
    expect(resolved.result).toEqual({ from: 'work' });

    // Unknown profile returns helpful error listing connected profiles
    await expect(
      hub.sendCommand({ kind: 'tool', toolName: 'list_tabs', args: {} }, 2000, undefined, 'missing')
    ).rejects.toThrow(/daily/);

    // Disconnecting "work" keeps "daily" connected
    work.res.end();
    expect(hub.isConnected('work')).toBe(false);
    expect(hub.isConnected('daily')).toBe(true);
    hub.shutdown();
  });
});

describe('Batch jitter, MCP tool catalog, and Action Recorder compiler', () => {
  it('computes bounded randomized jitter delays', () => {
    expect(computeBatchJitterMs(undefined)).toBe(0);
    expect(computeBatchJitterMs([200, 600], () => 0)).toBe(200);
    expect(computeBatchJitterMs([200, 600], () => 0.5)).toBe(400);
    expect(computeBatchJitterMs([200, 600], () => 1)).toBe(600);
    expect(computeBatchJitterMs(99999, () => 1)).toBe(3000);
  });

  it('exposes all 20 MCP tools including screenshot and capture_network', () => {
    const names = ANYSAIL_MCP_TOOLS.map((t) => t.name);
    expect(names.length).toBe(20);
    expect(names).toContain('browser_screenshot');
    expect(names).toContain('browser_capture_network');
    expect(names).toContain('browser_run_batch');
    expect(names).toContain('browser_eval_extract');
  });

  it('builds durable CSS selectors avoiding CSS-in-JS hashes and random IDs', () => {
    expect(buildStableSelectorFromMeta({ tag: 'button', id: 'sort-price' })).toBe('#sort-price');
    expect(
      buildStableSelectorFromMeta({
        tag: 'button',
        id: 'rc-tabs-1-tab-2',
        dataTestId: 'price-sort-btn',
      })
    ).toBe('[data-testid="price-sort-btn"]');
    expect(
      buildStableSelectorFromMeta({
        tag: 'input',
        classes: ['css-1a2b3c4d', 'search-input'],
        placeholder: '搜索宝贝',
      })
    ).toBe('input[placeholder="搜索宝贝"]');
    expect(
      buildStableSelectorFromMeta({
        tag: 'div',
        classes: ['css-9f8e7d6c', 'item-card'],
      })
    ).toBe('div.item-card');
  });

  it('compiles recorded clicks, merged typing, compressed scrolls, and picked extract card into a batch payload', () => {
    const batch = compileRecordedEventsToBatch([
      { kind: 'navigate', url: 'https://www.goofish.com/', timestamp: 1 },
      { kind: 'type', selector: 'input[placeholder="搜索"]', text: 'DDR', url: 'https://www.goofish.com/', timestamp: 2 },
      { kind: 'type', selector: 'input[placeholder="搜索"]', text: 'DDR5 32G', pressEnter: true, url: 'https://www.goofish.com/', timestamp: 3 },
      { kind: 'click', selector: '#sort-price', text: '价格', url: 'https://www.goofish.com/search?q=DDR5', timestamp: 4 },
      { kind: 'scroll', direction: 'down', amount: 300, url: 'https://www.goofish.com/search?q=DDR5', timestamp: 5 },
      { kind: 'scroll', direction: 'down', amount: 350, url: 'https://www.goofish.com/search?q=DDR5', timestamp: 6 },
      {
        kind: 'pick_extract',
        url: 'https://www.goofish.com/search?q=DDR5',
        timestamp: 7,
        schema: { root: 'div.item-card', limit: 20, fields: { title: 'a.title', price: { selector: 'span.price', number: true } } },
      },
    ]);

    expect(batch.stop_on_error).toBe(true);
    expect(batch.jitter_ms).toEqual([200, 500]);
    expect(batch.steps.map((s) => s.action)).toEqual([
      'open_tab',
      'type',
      'click',
      'scroll',
      'extract',
    ]);
    expect(batch.steps[1].text).toBe('DDR5 32G');
    expect(batch.steps[1].press_enter).toBe(true);
    expect(batch.steps[3].amount).toBe(650);
  });
});
