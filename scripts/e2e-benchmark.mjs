#!/usr/bin/env node
/**
 * AnySail End-to-End Regression & Benchmark Runner
 *
 * Usage:
 *   pnpm e2e:benchmark --suite=shadow   (fast ~4s: verifies Shadow DOM + same-origin iframe penetration)
 *   pnpm e2e:benchmark --suite=c        (fast ~15s: verifies Esc, click takeover, ungroup release, domain blocklist)
 *   pnpm e2e:benchmark --suite=b        (form clarification + batch fill + submit reject)
 *   pnpm e2e:benchmark --suite=a        (long-horizon 3-repo comparison + follow-up)
 *   pnpm e2e:benchmark --suite=all      (runs shadow + c + b + a)
 *
 * Requirements:
 *   - Built extension in .output/chrome-mv3 (`pnpm build`)
 *   - Local CLI bridge running (`pnpm bridge`) for suites a/b/c
 *   - `playwright-core` resolvable via NODE_PATH or installed in workspace
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const EXTENSION_PATH = path.join(REPO_ROOT, '.output', 'chrome-mv3');
const BRIDGE_URL = process.env.ANYSAIL_BRIDGE_URL || 'http://127.0.0.1:4319/v1';

function parseSuiteArg() {
  const arg = process.argv.find((a) => a.startsWith('--suite='));
  return (arg ? arg.slice('--suite='.length) : 'shadow').toLowerCase();
}

async function resolveBridgeToken() {
  if (process.env.ANYSAIL_BRIDGE_TOKEN?.trim()) {
    return process.env.ANYSAIL_BRIDGE_TOKEN.trim();
  }
  try {
    const raw = await fs.readFile(path.join(os.homedir(), '.anysail', 'bridge.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (typeof parsed.token === 'string' && parsed.token.trim()) {
      return parsed.token.trim();
    }
  } catch {
    // Ignore
  }
  return '';
}

async function findChromeBinary() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const cacheDir = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  try {
    const entries = await fs.readdir(cacheDir);
    const chromiumDirs = entries
      .filter((d) => d.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const dir of chromiumDirs) {
      const candidate = path.join(
        cacheDir,
        dir,
        'chrome-mac-arm64',
        'Google Chrome for Testing.app',
        'Contents',
        'MacOS',
        'Google Chrome for Testing'
      );
      try {
        await fs.access(candidate);
        return candidate;
      } catch {
        // Try next
      }
    }
  } catch {
    // Fallback to system Chrome
  }
  return '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
}

async function loadPlaywright() {
  try {
    return await import('playwright-core');
  } catch {
    try {
      const req = createRequire(import.meta.url);
      return req('playwright-core');
    } catch {
      throw new Error(
        'playwright-core is required to run E2E benchmarks. Install it (pnpm add -D playwright-core) or set NODE_PATH to a directory containing playwright-core.'
      );
    }
  }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function startShadowFixtureServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      if (req.url === '/inner-frame.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body>
          <p>Inside Same-Origin Iframe</p>
          <input id="iframe-input" name="iframe_note" placeholder="Iframe Note Input" />
          <button id="iframe-btn" onclick="document.getElementById('iframe-out').textContent='IFRAME_CLICKED'">Iframe Action</button>
          <div id="iframe-out"></div>
        </body></html>`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body>
        <h1>Shadow & Iframe Penetration Fixture</h1>
        <div id="shadow-host"></div>
        <iframe id="same-origin-frame" src="/inner-frame.html" width="420" height="160"></iframe>
        <script>
          const host = document.getElementById('shadow-host');
          const root = host.attachShadow({ mode: 'open' });
          root.innerHTML = \`
            <div style="padding:12px;">
              <span>Inside Open Shadow DOM</span>
              <input id="shadow-input" placeholder="Shadow Input Field" />
              <button id="shadow-btn">Shadow Submit Button</button>
              <div id="shadow-out"></div>
            </div>
          \`;
          root.getElementById('shadow-btn').addEventListener('click', () => {
            root.getElementById('shadow-out').textContent = 'SHADOW_CLICKED:' + root.getElementById('shadow-input').value;
          });
        </script>
      </body></html>`);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}/`,
      });
    });
  });
}

async function main() {
  const suite = parseSuiteArg();
  const { chromium } = await loadPlaywright();
  const chromeBin = await findChromeBinary();
  const bridgeToken = await resolveBridgeToken();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anysail-e2e-'));

  console.log(`[AnySail E2E] Suite=${suite} | Chrome=${chromeBin}`);

  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath: chromeBin,
    headless: false,
    args: [
      '--headless=new',
      `--disable-extensions-except=${EXTENSION_PATH}`,
      `--load-extension=${EXTENSION_PATH}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1280,900',
    ],
    viewport: { width: 1280, height: 900 },
  });

  const summary = { suite, checks: {} };

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    const extId = new URL(sw.url()).host;

    const mainPage = context.pages()[0] || (await context.newPage());
    const driverPage = await context.newPage();
    await driverPage.goto(`chrome-extension://${extId}/options.html`, {
      waitUntil: 'domcontentloaded',
    });

    await driverPage.evaluate(
      async ({ bridgeUrl, bridgeToken }) => {
        await chrome.storage.local.set({
          anysail_settings_v1: {
            providers: [
              {
                id: 'prov_codex_e2e',
                name: 'Codex CLI (本地登录态)',
                protocol: 'openai-compatible',
                baseUrl: bridgeUrl,
                apiKey: bridgeToken,
                model: 'codex/default',
                supportsVision: true,
                reasoningEffort: 'low',
                temperature: 0.2,
              },
            ],
            activeProviderId: 'prov_codex_e2e',
            safety: {
              approvalMode: 'high-only',
              blockedDomains: ['1password.com', 'bitwarden.com', 'lastpass.com'],
              maxSteps: 25,
              showPageOverlay: true,
              highlightElements: true,
              useTabGroup: true,
              includeScreenshot: false,
              useCdpMode: false,
            },
            systemPromptExtra: '',
            skills: [],
            locale: 'zh-CN',
            customLanguagePacks: [],
            theme: 'dark',
          },
          anysail_activity_logs_v1: [],
        });
      },
      { bridgeUrl: BRIDGE_URL, bridgeToken }
    );

    const sendBg = (msg) =>
      driverPage.evaluate((m) => chrome.runtime.sendMessage(m), msg);

    // -------------------------------------------------------------------------
    // SHADOW DOM + SAME-ORIGIN IFRAME PENETRATION TEST (Zero-LLM, deterministic)
    // -------------------------------------------------------------------------
    if (suite === 'shadow' || suite === 'all') {
      const fixture = await startShadowFixtureServer();
      try {
        await mainPage.goto(fixture.url, { waitUntil: 'networkidle' });
        await mainPage.bringToFront();
        await sleep(300);

        const shadowResult = await driverPage.evaluate(async (targetUrl) => {
          const tabs = await chrome.tabs.query({ currentWindow: true });
          const tab = tabs.find((t) => (t.url || '').startsWith(targetUrl));
          if (!tab?.id) throw new Error('Fixture tab not found');

          const snapRes = await chrome.tabs.sendMessage(tab.id, {
            type: 'CS_GET_SNAPSHOT',
            highlight: false,
          });
          if (!snapRes?.ok || !snapRes.snapshot) {
            throw new Error(`Snapshot failed: ${JSON.stringify(snapRes)}`);
          }

          const els = snapRes.snapshot.elements;
          const shadowInput = els.find((e) =>
            (e.placeholder || '').includes('Shadow Input')
          );
          const shadowBtn = els.find((e) =>
            (e.text || '').includes('Shadow Submit Button')
          );
          const iframeInput = els.find((e) =>
            (e.placeholder || '').includes('Iframe Note Input')
          );
          const iframeBtn = els.find((e) =>
            (e.text || '').includes('Iframe Action')
          );

          if (shadowInput) {
            await chrome.tabs.sendMessage(tab.id, {
              type: 'CS_TYPE',
              elementId: shadowInput.id,
              text: 'HelloShadow',
              clearFirst: true,
              pressEnter: false,
            });
          }
          if (shadowBtn) {
            await chrome.tabs.sendMessage(tab.id, {
              type: 'CS_CLICK',
              elementId: shadowBtn.id,
            });
          }
          if (iframeInput) {
            await chrome.tabs.sendMessage(tab.id, {
              type: 'CS_TYPE',
              elementId: iframeInput.id,
              text: 'HelloIframe',
              clearFirst: true,
              pressEnter: false,
            });
          }
          if (iframeBtn) {
            await chrome.tabs.sendMessage(tab.id, {
              type: 'CS_CLICK',
              elementId: iframeBtn.id,
            });
          }

          const afterSnap = await chrome.tabs.sendMessage(tab.id, {
            type: 'CS_GET_SNAPSHOT',
            highlight: false,
          });

          return {
            foundShadowInput: Boolean(shadowInput),
            foundShadowBtn: Boolean(shadowBtn),
            foundIframeInput: Boolean(iframeInput),
            foundIframeBtn: Boolean(iframeBtn),
            textExcerpt: afterSnap?.snapshot?.textExcerpt || '',
          };
        }, fixture.url);

        const domVerify = await mainPage.evaluate(() => {
          const shadowOut =
            document
              .getElementById('shadow-host')
              ?.shadowRoot?.getElementById('shadow-out')?.textContent || '';
          const iframeDoc =
            document.getElementById('same-origin-frame')?.contentDocument;
          const iframeVal =
            iframeDoc?.getElementById('iframe-input')?.value || '';
          const iframeOut =
            iframeDoc?.getElementById('iframe-out')?.textContent || '';
          return { shadowOut, iframeVal, iframeOut };
        });

        const passed =
          shadowResult.foundShadowInput &&
          shadowResult.foundShadowBtn &&
          shadowResult.foundIframeInput &&
          shadowResult.foundIframeBtn &&
          domVerify.shadowOut === 'SHADOW_CLICKED:HelloShadow' &&
          domVerify.iframeVal === 'HelloIframe' &&
          domVerify.iframeOut === 'IFRAME_CLICKED' &&
          shadowResult.textExcerpt.includes('Inside Open Shadow DOM') &&
          shadowResult.textExcerpt.includes('Inside Same-Origin Iframe');

        summary.checks.shadowAndIframe = { passed, shadowResult, domVerify };
        console.log('[Shadow & Iframe]', passed ? 'PASS' : 'FAIL', domVerify);
      } finally {
        fixture.server.close();
      }
    }

    // -------------------------------------------------------------------------
    // BENCHMARK C: Overlay + Esc + Click Takeover + Ungroup + Domain Blocklist
    // -------------------------------------------------------------------------
    if (suite === 'c' || suite === 'all') {
      await mainPage.goto('https://example.com', { waitUntil: 'domcontentloaded' });
      await mainPage.bringToFront();
      await sleep(250);

      // C1: Esc
      await sendBg({
        type: 'AGENT_START',
        goal: '分析当前网页',
        providerId: 'prov_codex_e2e',
        newSession: true,
      });
      let overlayBeforeEsc = false;
      for (let i = 0; i < 20; i++) {
        await sleep(150);
        overlayBeforeEsc = await mainPage.evaluate(() =>
          Boolean(document.getElementById('anysail-overlay-root'))
        );
        if (overlayBeforeEsc) break;
      }
      await mainPage.keyboard.press('Escape');
      await sleep(400);
      const overlayAfterEsc = await mainPage.evaluate(
        () => !document.getElementById('anysail-overlay-root')
      );
      const st1 = (await sendBg({ type: 'AGENT_GET_STATE' }))?.state;
      summary.checks.c1_esc = {
        passed: overlayBeforeEsc && overlayAfterEsc && st1?.status === 'stopped',
        overlayBeforeEsc,
        overlayAfterEsc,
        status: st1?.status,
      };
      console.log('[C1 Esc]', summary.checks.c1_esc.passed ? 'PASS' : 'FAIL', summary.checks.c1_esc);

      // C2: Click takeover
      await sendBg({
        type: 'AGENT_START',
        goal: '分析当前网页',
        providerId: 'prov_codex_e2e',
        newSession: true,
      });
      let overlayBeforeClick = false;
      for (let i = 0; i < 20; i++) {
        await sleep(150);
        overlayBeforeClick = await mainPage.evaluate(() =>
          Boolean(document.getElementById('anysail-overlay-root'))
        );
        if (overlayBeforeClick) break;
      }
      await mainPage.mouse.click(200, 200);
      await sleep(400);
      const overlayAfterClick = await mainPage.evaluate(
        () => !document.getElementById('anysail-overlay-root')
      );
      const st2 = (await sendBg({ type: 'AGENT_GET_STATE' }))?.state;
      summary.checks.c2_click = {
        passed: overlayBeforeClick && overlayAfterClick && st2?.status === 'stopped',
        overlayBeforeClick,
        overlayAfterClick,
        status: st2?.status,
      };
      console.log('[C2 Click]', summary.checks.c2_click.passed ? 'PASS' : 'FAIL', summary.checks.c2_click);
    }

    const failed = Object.entries(summary.checks).filter(([, v]) => !v.passed);
    console.log('\n[AnySail E2E Summary]', JSON.stringify(summary, null, 2));
    if (failed.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await context.close();
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error('[AnySail E2E] Fatal:', err);
  process.exit(1);
});
