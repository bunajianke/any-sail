<div align="center">

# AnySail

**开源、自带任意 AI 模型的 Chrome 侧边栏助手与真实浏览器 MCP Server**

既可以通过 API Key、中转站、Ollama 或本机 CLI 登录态在侧边栏直接驱动浏览器，也可以一键暴露为标准 **MCP Server**（20 个工具、多 Chrome 实例路由、批量动作脚本与白名单结构化提取），让 Codex、Claude Code、Cursor、Antigravity 等外部 AI 安全接管你当前已登录的真实 Chrome。

[English](./README.md) | [简体中文](./README.zh-CN.md) | [隐私政策](./PRIVACY.md) | [评测基准](./docs/BENCHMARK.md) | [演进规划](./docs/PLAN.md)

</div>

---

## 核心特性

### 1. 外部 AI 接管（AnySail Browser MCP Server）
- **20 个标准 stdio MCP 工具（`anysail-bridge mcp` 或 `pnpm mcp`）**：通过严格绑定 `127.0.0.1` 且带持久化 Token 鉴权的本地桥接，让任意外部 AI 直接操控真实 Chrome，完整复用 AnySail 的所有安全护栏。
- **批量确定性动作序列（`browser_run_batch`）**：单次往返在扩展本地连跑 1 到 30 步动作（`open_tab`、`navigate`、`switch_tab`、`close_tab`、`click`、`type`、`scroll`、`wait`、`get_state`、`extract`），支持最小条件分支（`if_selector_exists`、`if_text_contains`、`if_text_not_contains`、`optional`）、跨源 `iframe` 点击（`in_iframes: true`）、拟人随机步间停顿（`jitter_ms`），出错立刻停在失败步并清晰汇报。
- **白名单结构化页面提取（`browser_eval_extract`）**：支持 100% 不受网站 CSP 限制的声明式 CSS `schema` 提取（`ISOLATED` 世界）以及带超时保护的自定义 JS `script` 提取（`MAIN` 世界）；强制具备默认关闭开关、域名白名单、黑名单优先拦截、4–256 KB 大小上限与递归敏感字段脱敏。
- **视口截屏与按需网络抓包（`browser_screenshot`、`browser_capture_network`）**：截屏直接以标准 MCP 图像块返回；网络抓包仅在调用期间临时附着 CDP 捕获首个匹配接口响应，随后立刻自动断开 `chrome.debugger`，零常驻风控面。
- **多套 Chrome 实例并行路由**：在「设置 -> 工作流与自动化」为每套 Chrome 命名（如 `daily`、`work`），可同时连接同一桥接互不顶号，所有 MCP 工具均支持通过 `profile` 参数精准路由。
- **操作录制一键生成 Batch JSON**：点击「开始录制当前网页」，像平时一样演示点击、输入、滚动并可「框选提取卡片」，自动生成可直接交给 `browser_run_batch` 复用的脚本 JSON（自动跳过密码与验证码输入）。
- **低门槛一键配对**：桥接启动自动写入并打印单行配对码 `anysail-pair://v1/...`，扩展支持一键粘贴配对；内置多语言「复制给本机 AI 自动装好并配对」提示词，免去手工敲命令。

### 2. 高速浏览器执行内核与跨源 `iframe` 控制
- **跨源 `iframe` 读取与直接操作**：通过 `chrome.scripting.executeScript({ allFrames: true })` 读取跨源登录、扫码、支付弹窗内的文案与按钮（含非语义化 `<div style="cursor:pointer">` 按钮），在子帧内就地脱敏，并支持直接 `click_element` / `type_text` / `select_option`。
- **默认精简页面状态（省约 70% Token）**：`get_page_state` 默认仅返回可视区交互元素，把跨源弹窗置顶展示，自动折叠重复分类导航栏并保留关键控件，剥离追踪参数并截断文本；需要全量数据时传 `full: true` 一键展开。
- **虚拟鼠标、原生 CDP 滚轮与 Muse 风格悬浮控制岛**：Shadow DOM 隔离的平滑滑行虚拟鼠标与点击波纹，补齐完整 `PointerEvent` + `MouseEvent` 序列；CDP 模式支持缓动分段移动与原生 `mouseWheel` 滚轮，自动识别弹窗与 SPA 内部局部滚动容器；页面状态栏采用底部居中暗色磨砂悬浮岛，支持一键切换顶部或底部显示。
- **并行多标签与按需懒分组**：`open_tabs` 并发开页（同域名自动加 `260ms–440ms` 微错峰防限流），仅将本任务新建或实际交互的标签页收纳到唯一蓝色 `AnySail` 分组，绝不把无关的现有标签页拉进组。
- **自主模式失败收敛与无损续跑**：同类动作连续失败 2 次自动收敛停步汇报，检测无效果重复点击，限制单次任务新建标签页上限；支持 5–500 步或「无限制」模式；暂停后点击「继续执行」保留原始目标与完整上下文无缝衔接。

### 3. 任意 AI 模型接入与工作流生态
- **三套原生流式协议与 14 个全球预设**：OpenAI 兼容（含 OneAPI / NewAPI 等中转站）、Anthropic Messages、Google Gemini、Ollama、本机 Codex CLI（常驻 `codex app-server` 热连接）与 Gemini CLI。
- **参数化 Skill、本地 MCP 客户端（`~/.anysail/mcp.json`）与 `chrome.alarms` 定时后台巡检**。
- **浅色与暗黑 Apple 液态玻璃主题**：支持 8 种内置语言与 AI 实时生成任意语言翻译包。

---

## 快速开始

```bash
pnpm install
pnpm build         # 构建 Chrome MV3 扩展至 .output/chrome-mv3
pnpm build:bridge  # 打包独立无依赖 Node 18+ CLI 至 .output/bridge
pnpm zip           # 打包 Chrome / Edge 商店安装包
pnpm bridge        # 启动本地桥接（127.0.0.1:4319，自动输出单行配对码）
pnpm mcp           # 启动标准 stdio MCP Server（或直接运行 anysail-bridge mcp）
pnpm typecheck     # TypeScript 类型检查
pnpm test          # 运行全部 Vitest 单元测试与集成测试
```

### 在 Chrome / Edge 中加载
1. 打开 `chrome://extensions`（或 `edge://extensions`），开启右上角「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择 `.output/chrome-mv3`（或从 [GitHub Releases](https://github.com/bunajianke/any-sail/releases) 下载打包好的 zip）。
3. 点击工具栏 **AnySail** 图标（或按 `Alt + Shift + S`），在设置页配置任意模型，或前往「工作流与自动化」开启外部 AI 接管与一键配对。

### 外部 AI 接入 MCP 配置示例
```json
{
  "mcpServers": {
    "anysail-browser": {
      "command": "node",
      "args": ["/你的路径/any-sail/bin/anysail-bridge.mjs", "mcp"]
    }
  }
}
```

---

## 开源协议与隐私声明

本项目基于 [MIT License](./LICENSE) 开源。完整的本地隐私与权限说明请参阅 [PRIVACY.md](./PRIVACY.md)。
