<div align="center">

# AnySail

**Open-Source, Bring-Your-Own-AI Chrome Side Panel Browser Agent**

Connect any AI model via API Key, Ollama, or local CLI login — run fast, private, user-supervised web automation directly inside your real Chrome session.

[English](./README.md) | [简体中文](./README.zh-CN.md) | [Privacy Policy](./PRIVACY.md) | [Benchmark](./docs/BENCHMARK.md) | [Roadmap](./docs/PLAN.md)

</div>

---

## Highlights

### 1. Any AI Model (BYOK, Local CLI, or Offline)
- **Three native protocols with SSE streaming**: OpenAI-compatible, Anthropic Messages (`/v1/messages`), and Google Gemini (`:streamGenerateContent`), with Tool Calling, live typewriter streaming, and Vision support.
- **14 global presets**: OpenAI, Anthropic Claude, Google Gemini, xAI Grok, DeepSeek, Qwen, Kimi, Zhipu GLM, OpenRouter, SiliconFlow, Ollama, Codex CLI (local), Gemini CLI (local), and custom OpenAI-compatible gateways.
- **Warm Local CLI Bridge (`bridge/`)**: Runs strictly on `127.0.0.1:4319` with `chrome-extension://` Origin checks, persistent owner-only Bearer Token (`~/.anysail/bridge.json`), and a persistent warm `codex app-server` daemon (4x–5x faster per turn) with automatic `codex exec` fallback.
- **Side Panel Quick Model & Reasoning Switcher**: Switch providers, live `/v1/models` entries, custom model IDs, and reasoning effort (`Low`, `Medium`, `High`) without leaving the Side Panel.
- **8-Language Self-Service Setup Prompts**: Built-in prompts you can paste into any local coding AI to scaffold and verify a custom local connection automatically.

### 2. High-Speed Browser Automation Engine
- **Parallel Multi-Tab Tools (`open_tabs`, `read_tabs`, `close_tabs`)**: Opens up to 6 tabs concurrently with automatic per-hostname micro-stagger (260–440ms on repeated domains to avoid WAF/429 rate limits), reads snapshots in parallel (~11ms across 5 tabs), and closes tabs in one call.
- **Shadow DOM & Same-Origin `iframe` Penetration**: Recursively discovers and operates inputs/buttons inside open Shadow DOM trees and same-origin iframes with accurate top-viewport coordinate projection.
- **Adaptive On-Demand Vision**: Runs pure DOM by default for maximum speed, and automatically captures a Set-of-Mark viewport screenshot for Vision models when an action fails or a page has sparse DOM (e.g. Canvas apps).
- **Optional Native CDP Engine**: On-demand `chrome.debugger` permission for trusted mouse/keyboard/IME events and coordinate clicks (`click_at`), auto-detached when finished.
- **Single Blue `AnySail` Tab Group & Lossless Compactor**: Keeps automated tabs unified in one tab group per window and retains the original user goal across long multi-step runs.

### 3. Workflows, Skills, and Local MCP Ecosystem
- **Parameterized Skills & Sharing Bundles**: Write reusable templates with `{{variable}}` or `{{variable=default}}` slots, trigger a liquid-glass parameter modal in the Side Panel, distill completed runs into parameterized skills with AI, and import/export `.json` skill bundles.
- **Local MCP Bridge (Model Context Protocol)**: Load any standard stdio MCP servers from `~/.anysail/mcp.json` (Obsidian, local filesystem, SQLite, Git, etc.) with hot reload (`POST /v1/mcp/reload`) and automatic read/write risk classification (all mutating MCP tools require human approval).
- **Scheduled Monitors (`chrome.alarms`)**: Schedule any Skill or custom prompt on recurring intervals (15m to 24h) with Chrome desktop notifications and run history.

### 4. Safety Guardrails & Apple Liquid Glass UI
- **Local Hard Redaction**: Strips passwords, credit cards, OTP codes, and common API keys before data leaves the browser.
- **Tiered Human-in-the-Loop Approvals**: Pauses before payments, orders, deletions, form submissions, or mutating MCP calls; supports domain blocklists and local JSON audit logs.
- **Instant Takeover**: Press `Esc`, click the page, or drag a tab out of the `AnySail` group to halt automation immediately.
- **macOS Liquid Glass Light & Dark Mode**: Automatic system appearance sync, custom portaled `GlassSelect`, GFM Markdown tables, browser-native link navigation, icon-only copy/retry/export-Markdown actions, 8 built-in locales, and AI on-demand translation pack generation.

---

## Verified End-to-End Benchmark Results

Tested end-to-end in isolated Chromium against live GitHub, WXT Docs, and httpbin forms (see [docs/BENCHMARK.md](./docs/BENCHMARK.md)):

| Suite | Result | Measured Performance |
| --- | :---: | --- |
| **Benchmark A** (3-repo comparison + docs extraction + cleanup + follow-up) | **Pass (Full Score)** | Turn 1: **61.2s** (5 LLM turns, 7 tool calls); Turn 2: **33.2s** |
| **Benchmark B** (form clarification + 6-field DOM fill + submit rejection) | **Pass (Full Score)** | **31.0s** (4 LLM turns), 6/6 DOM fields verified, zero premature submit |
| **Benchmark C** (`Esc` stop, click takeover, ungroup release, `1password.com` blocklist) | **4/4 Pass** | Instant stop and `outcome="blocked"` audit log verified |
| **Shadow DOM & Same-Origin `iframe` Regression** | **Pass** | Open Shadow DOM & same-origin iframe typing, clicking, and text extraction |

---

## Quick Start

```bash
pnpm install
pnpm build       # Build Chrome MV3 bundle to .output/chrome-mv3
pnpm zip         # Package Chrome Web Store / Edge Add-ons zip
pnpm dev         # Development watch mode
pnpm bridge      # Optional: start local CLI + MCP bridge on 127.0.0.1:4319
pnpm typecheck   # TypeScript typecheck
pnpm test        # Run all 39 unit & stdio MCP integration tests
```

### Load in Chrome / Edge
1. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select `.output/chrome-mv3` (or download a pre-built release zip from [GitHub Releases](https://github.com/bunajianke/any-sail/releases)).
3. Click the **AnySail** toolbar icon (or press `Alt + Shift + S`), open Settings, and add any AI provider.

---

## Project Structure

```text
any-sail/
├── bridge/                  # Optional localhost CLI (warm codex app-server) & MCP bridge
├── src/
│   ├── entrypoints/         # background.ts, content.ts, sidepanel/, options/
│   ├── core/                # agent/, browser/, llm/, mcp/, safety/, skills/, workflows/
│   ├── shared/              # types, storage, presets, theme, 8-locale i18n, setup prompts
│   ├── ui/                  # Apple Liquid Glass CSS, ProviderModelPicker, GlassSelect, RichMessage
│   └── public/              # Extension icons and Chrome _locales
├── scripts/                 # Icon generator & Playwright E2E benchmark runner
├── tests/                   # 9 Vitest suites (39 passing tests)
└── docs/                    # PLAN.md, BENCHMARK.md, STORE_SUBMISSION.md
```

---

## License

Released under the [MIT License](./LICENSE). Privacy commitment detailed in [PRIVACY.md](./PRIVACY.md).
