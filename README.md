<div align="center">

# AnySail

**Open-Source, Bring-Your-Own-AI Chrome Side Panel Agent & Real-Browser MCP Server**

Connect any AI model via API Key, Ollama, or local CLI login — or expose your real logged-in Chrome browser as a standard **MCP Server** (20 tools, multi-profile routing, deterministic batch scripts, and safe structured extraction) for Codex, Claude Code, Cursor, Antigravity, or custom agents.

[English](./README.md) | [简体中文](./README.zh-CN.md) | [Privacy Policy](./PRIVACY.md) | [Benchmark](./docs/BENCHMARK.md) | [Roadmap](./docs/PLAN.md)

</div>

---

## Highlights

### 1. External AI Takeover (AnySail as a Real-Browser MCP Server)
- **20 Standard stdio MCP Tools (`anysail-bridge mcp` / `pnpm mcp`)**: Drive your real, logged-in Chrome session from Codex, Claude Code, Cursor, Antigravity, or any MCP client while keeping all AnySail safety guardrails intact.
- **Deterministic Batch Scripts (`browser_run_batch`)**: Run up to 30 steps locally inside Chrome in a single round-trip (`open_tab`, `navigate`, `switch_tab`, `close_tab`, `click`, `type`, `scroll`, `wait`, `get_state`, `extract`), with conditional guards (`if_selector_exists`, `if_text_contains`, `if_text_not_contains`, `optional`), cross-origin `iframe` clicks (`in_iframes: true`), human-like inter-step jitter (`jitter_ms`), and immediate stop-on-error reporting.
- **Safe Structured Page Extraction (`browser_eval_extract`)**: Extract clean JSON via CSP-immune declarative CSS `schema` (in `ISOLATED` world) or custom JS `script` (in `MAIN` world), guarded by an opt-in toggle, mandatory domain allowlist, blocklist precedence, result byte cap (4–256 KB), and recursive sensitive-field redaction.
- **Visual & Network Inspection (`browser_screenshot`, `browser_capture_network`)**: On-demand viewport JPEG screenshots returned as native MCP image blocks, plus transient on-demand CDP Network response capture (auto-detaches immediately after capturing one matching API response).
- **Multi-Chrome Profile Routing**: Name each Chrome instance (e.g. `daily`, `work`) in **Settings -> Workflows**, connect multiple profiles simultaneously to one local bridge, and target any instance via the optional `profile` argument on every MCP tool.
- **Action Recorder -> Batch JSON**: Click **Start Recording** in Settings -> Workflows, demonstrate your workflow naturally (including picking a product card to infer an extraction `schema`), and copy ready-to-run `browser_run_batch` JSON without hand-writing selectors.
- **Zero-Friction Pairing**: Single-line `anysail-pair://v1/...` pairing codes printed by `anysail-bridge` and written to `~/.anysail/bridge.json`, one-click paste-to-pair in Settings, and built-in multilingual prompts you can paste to your local AI to auto-install and pair the bridge.

### 2. High-Speed Browser Engine & Cross-Origin `iframe` Control
- **Cross-Origin `iframe` Reading & Direct Control**: Automatically discovers text and interactive controls inside cross-origin login, QR-code, and payment iframes (including non-semantic clickable `div`/`span` buttons) with in-frame secret redaction, and clicks/types/selects directly inside them.
- **Compact Viewport-First Page State**: `get_page_state` / `browser_get_page_state` defaults to token-saving compact mode (~70%+ smaller): surfaces cross-origin modals first, folds repetitive navigation/category link bars while preserving key controls, strips tracking query params, omits offscreen items, and expands on demand with `full: true`.
- **Virtual Cursor, Native CDP Wheel & Muse-Style Control Dock**: Shadow DOM isolated virtual cursor with smooth glide and click ripple, full `PointerEvent` + `MouseEvent` dispatch, eased CDP mouse paths + native `mouseWheel` scrolling, smart modal/SPA local scroll container detection, and a bottom-center dark frosted glass floating dock with top/bottom flip and instant takeover.
- **Parallel Multi-Tab Engine (`open_tabs`, `read_tabs`, `close_tabs`)**: Opens up to 6 tabs concurrently with per-hostname micro-stagger (260–440ms), reads snapshots in parallel, and lazily groups only task-owned tabs into a single blue `AnySail` Tab Group.
- **Autonomous Convergence & Seamless Resume**: Stops automatically after 2 consecutive failures of the same action, detects no-op click loops, caps new tabs per run, supports 5–500 or Unlimited (`0`) step limits, and provides true in-place `Resume` without dropping prior conversation history or the original goal.

### 3. Any AI Model (BYOK, Local CLI, or Offline)
- **Three native protocols with SSE streaming**: OpenAI-compatible, Anthropic Messages (`/v1/messages`), and Google Gemini (`:streamGenerateContent`), with Tool Calling, live typewriter streaming, and Vision support.
- **14 global presets**: OpenAI, Anthropic Claude, Google Gemini, xAI Grok, DeepSeek, Qwen, Kimi, Zhipu GLM, OpenRouter, SiliconFlow, Ollama, Codex CLI (local), Gemini CLI (local), and custom OpenAI-compatible / relay gateways.
- **Warm Local CLI Bridge & Standalone CLI (`anysail-bridge`)**: Runs strictly on `127.0.0.1:4319` with `chrome-extension://` Origin checks, persistent owner-only Bearer Token (`~/.anysail/bridge.json`), persistent warm `codex app-server` daemon, and standalone zero-dependency Node 18+ bundles via `pnpm build:bridge`.

### 4. Workflows, Safety Guardrails & Apple Liquid Glass UI
- **Parameterized `{{variable}}` Skills, Local MCP Client (`~/.anysail/mcp.json`), and `chrome.alarms` Scheduled Monitors**.
- **Local Hard Redaction, Tiered Human Approvals, Domain Blocklist, Instant `Esc`/Click/Ungroup Takeover, and Local Audit Logs**.
- **macOS Liquid Glass Light & Dark Mode**: System theme sync, GFM tables, browser-native link navigation, 8 built-in locales, and AI on-demand translation pack generation.

---

## Quick Start

```bash
pnpm install
pnpm build         # Build Chrome MV3 extension to .output/chrome-mv3
pnpm build:bridge  # Build standalone zero-TS-runtime CLI bundles in .output/bridge
pnpm zip           # Package Chrome / Edge extension zip
pnpm bridge        # Start local bridge on 127.0.0.1:4319 (prints single-line Pair Code)
pnpm mcp           # Start stdio MCP Server (or use `anysail-bridge mcp`)
pnpm typecheck     # TypeScript check
pnpm test          # Run all Vitest unit & integration suites
```

### Load in Chrome / Edge
1. Open `chrome://extensions` (or `edge://extensions`) and enable **Developer mode**.
2. Click **Load unpacked** and select `.output/chrome-mv3` (or download a pre-built release zip from [GitHub Releases](https://github.com/bunajianke/any-sail/releases)).
3. Click the **AnySail** toolbar icon (or press `Alt + Shift + S`), open Settings, and add any AI provider or pair an external MCP client in **Workflows**.

### Connect External AI via MCP
```json
{
  "mcpServers": {
    "anysail-browser": {
      "command": "node",
      "args": ["/path/to/any-sail/bin/anysail-bridge.mjs", "mcp"]
    }
  }
}
```

---

## License

Released under the [MIT License](./LICENSE). Privacy commitment detailed in [PRIVACY.md](./PRIVACY.md).
