<div align="center">

# AnySail

**开源、自带任意 AI 模型的 Chrome 侧边栏浏览器助手**

支持 API Key、Ollama 或本机 CLI 登录态直连，在真实浏览器会话中以极速、隐私优先、全程可控的方式完成跨页调研、填表与自动化工作流。

[English](./README.md) | [简体中文](./README.zh-CN.md) | [隐私政策](./PRIVACY.md) | [评测基准](./docs/BENCHMARK.md) | [演进规划](./docs/PLAN.md)

</div>

---

## 核心特性

### 1. 任意 AI 接入（API Key、本机 CLI、离线模型）
- **三套原生协议与 SSE 流式输出**：原生支持 OpenAI 兼容、Anthropic Messages（`/v1/messages`）与 Google Gemini（`:streamGenerateContent`），支持 Tool Calling、打字机实时流式输出与多模态识图。
- **14 个全球模型预设**：覆盖 OpenAI、Anthropic Claude、Google Gemini、xAI Grok、DeepSeek、Qwen、Kimi、Zhipu GLM、OpenRouter、SiliconFlow、Ollama、Codex CLI（本地）、Gemini CLI（本地）以及自定义 OpenAI 兼容网关。
- **常驻热连接本地桥接（`bridge/`）**：仅监听 `127.0.0.1:4319`，严格校验 `chrome-extension://` Origin 与持久化 Bearer Token（`~/.anysail/bridge.json`），默认常驻 `codex app-server` 热连接（单轮提速 4 到 5 倍）并在老版本自动回退 `codex exec`。
- **侧边栏一键切模型与思考深度**：无需离开侧边栏，即可实时拉取 `/v1/models` 切换模型、输入自定义 Model ID，并调节推理档位（低、中、高）。
- **8 语言自助搭建提示词**：内置一键复制的本地 AI 引导提示词，不懂配置时直接发给本地 AI 助手即可自动搭好桥接。

### 2. 高速浏览器执行内核
- **并行多标签引擎（`open_tabs`、`read_tabs`、`close_tabs`）**：单轮并发打开最多 6 个标签页（同域名自动加 `260ms–440ms` 随机微错峰防风控限流）、后台并发直读多个标签页（实测 5 页仅 11ms）、毫秒级批量清理冗余标签页。
- **Shadow DOM 与同源 `iframe` 穿透**：递归扫描并操作开放式 Shadow DOM 与同源 `iframe` 内的按钮、输入框与正文，坐标自动映射至顶层视口。
- **自适应按需识图**：默认纯 DOM 极速运行；遇到交互失败或 Canvas 等稀疏 DOM 页面时，自动为识图模型补拍一张带编号角标的视口截图。
- **可选原生 CDP 键鼠引擎**：按需申请 `debugger` 可选权限，派发受信任原生键鼠与坐标点击（`click_at`），结束后自动断开。
- **单一蓝色 `AnySail` 标签组与无损压缩**：同一窗口的自动化标签页统一收纳在一个蓝色分组中，长链路任务始终牢记原始目标。

### 3. 工作流、参数化 Skill 与本地 MCP 生态
- **参数化快捷指令与 JSON 分享包**：支持 `{{变量名}}` 与 `{{变量名=默认值}}` 模板槽位，执行时在侧边栏弹出玻璃填槽表单；支持 AI 一键将历史操作提炼为参数化 Skill，并支持 JSON 导入导出分享。
- **本地 MCP 桥接（Model Context Protocol）**：通过 `~/.anysail/mcp.json` 加载任意标准 stdio MCP 服务（Obsidian 笔记、本地文件系统、SQLite、Git 等），支持热重载并自动区分只读（低风险）与写入（高风险需审批）工具。
- **定时后台巡检（`chrome.alarms`）**：把任意快捷指令或自定义提示词设为每 15 分钟至 24 小时自动后台巡检，完成后弹出 Chrome 桌面通知并记录摘要。

### 4. 安全护栏与 Apple 液态玻璃体验
- **本地强脱敏与分级审批**：发送前自动屏蔽密码、银行卡、验证码与常见 API Key；支付、下单、删除、表单提交与写入类 MCP 操作强制弹出确认卡片，支持域名黑名单与本地审计日志导出。
- **随时一键接管**：按 `Esc`、直接点击网页、点停止按钮或将标签页拖出 `AnySail` 分组均可瞬间收回控制权。
- **浅色与暗黑液态玻璃视觉**：支持跟随系统、浅色、深色实时联动，完整渲染 GFM 表格与浏览器等价链接跳转，提供纯图标复制、重试、导出 Markdown 按钮，内置 8 种主流语言并支持 AI 实时生成任意语言翻译包。

---

## 端到端 Benchmark 实测成绩

在隔离 Chromium 真实环境下完成全套评测（详情见 [docs/BENCHMARK.md](./docs/BENCHMARK.md)）：

| 评测项 | 结果 | 实测表现 |
| --- | :---: | --- |
| **Benchmark A**（3 仓库跨页横评、文档提取、自动关页与二轮追问） | **满分通过** | 第一轮 **61.2 秒**（5 轮 / 7 次工具），第二轮 **33.2 秒** |
| **Benchmark B**（表单澄清、6 项 DOM 填写、拒交收敛） | **满分通过** | **31.0 秒**（4 轮），6/6 字段真实 DOM 核验全部准确 |
| **Benchmark C**（`Esc` 急停、点击接管、移出分组释放、`1password.com` 黑名单） | **4/4 全通过** | 实时中断与 `outcome="blocked"` 审计记录验证通过 |
| **Shadow DOM 与同源 `iframe` 回归测试** | **通过** | 输入、点击与正文穿透全部通过 |

---

## 快速开始

```bash
pnpm install
pnpm build       # 构建 Chrome MV3 扩展至 .output/chrome-mv3
pnpm zip         # 打包 Chrome / Edge 商店提交用 zip
pnpm dev         # 开发热更新模式
pnpm bridge      # 可选：启动本机 CLI 与 MCP 桥接服务（127.0.0.1:4319）
pnpm typecheck   # TypeScript 类型检查
pnpm test        # 运行全部 39 项单元测试与真实 stdio MCP 联调测试
```

### 在 Chrome / Edge 中加载
1. 打开 `chrome://extensions`（或 `edge://extensions`），开启右上角「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择 `.output/chrome-mv3`（或直接从 [GitHub Releases](https://github.com/bunajianke/any-sail/releases) 下载打包好的扩展）。
3. 点击工具栏 **AnySail** 图标（或按 `Alt + Shift + S`）打开侧边栏，前往设置页配置任意 AI 模型即可使用。

---

## 开源协议与隐私声明

本项目基于 [MIT License](./LICENSE) 开源。完整的本地隐私与权限说明请参阅 [PRIVACY.md](./PRIVACY.md)。
