# Privacy Policy / 隐私政策

**Effective Date:** December 25, 2026  
**Project:** AnySail (Chrome / Chromium Browser Extension)  
**Repository:** https://github.com/bunajianke/any-sail

---

## English

### 1. Local-First, Zero-Telemetry Architecture
AnySail is an open-source, bring-your-own-key (BYOK) AI browser assistant. The developer **does not operate any backend server, relay proxy, analytics service, or telemetry endpoint**. AnySail never collects, stores, sells, or transmits your personal data, browsing history, or API credentials to the developer or any third party other than the AI provider you explicitly configure.

### 2. Data Stored Locally on Your Device
All extension data is stored strictly inside your browser's local storage (`chrome.storage.local`) and never synced to external servers by AnySail:
- AI provider profiles (Base URL, Model ID, API key or local bridge token)
- Chat sessions and activity audit logs (capped at recent local records; clearable or exportable at any time)
- Custom Quick Skills, scheduled monitor definitions, theme preference, and language packs
- Safety policies and blocked domain lists

### 3. Data Sent to Your Chosen AI Provider
When you actively start a task or enable a scheduled monitor, AnySail extracts visible page text, interactive element metadata (and optional viewport screenshots if enabled) from the active tab(s) and sends them **directly** from your browser to the AI endpoint you configured (for example OpenAI, Anthropic, Google Gemini, Ollama, or your own localhost CLI bridge).

Before any page content leaves your browser, AnySail automatically runs a local redaction filter to strip:
- Password fields (`type="password"`, password autocomplete hints)
- Credit card / CVV / OTP verification fields
- Common API keys and token strings

### 4. Permissions Usage
- `sidePanel`: Renders the AnySail assistant interface in Chrome's Side Panel.
- `tabs`, `tabGroups`, `activeTab`, `scripting`, `<all_urls>`: Reads page state and performs user-requested clicks, typing, scrolling, and multi-tab management inside an isolated blue `AnySail` tab group.
- `storage`: Persists your local configuration, sessions, skills, and audit logs.
- `alarms`, `notifications`: Executes user-created scheduled monitors and shows completion alerts.
- `debugger` (optional, requested only on demand): Enables native Chrome DevTools Protocol mouse/keyboard input for complex web apps and detaches automatically when a task ends.

### 5. User Control and Deletion
You can stop any running automation instantly by pressing `Esc`, clicking the page, or dragging a tab out of the `AnySail` group. You can clear chat history, delete activity logs, remove API keys, or uninstall the extension at any time to erase all local data permanently.

### 6. Contact
For privacy questions or security reports, please open an issue at https://github.com/bunajianke/any-sail/issues.

---

## 简体中文

### 1. 本地优先，零遥测架构
AnySail 是一款开源的自带密钥（BYOK）AI 浏览器助手。开发者**不架设任何后台服务器、中转代理、埋点统计或遥测服务**。除你亲自配置的目标 AI 接口外，AnySail 绝不会收集、上传、出售或向开发者及任何第三方传输你的个人数据、浏览历史或 API 密钥。

### 2. 仅存本机的数据
所有配置与记录均仅保存在你本地浏览器的 `chrome.storage.local` 中：
- AI 模型配置（Base URL、Model ID、API Key 或本机桥接 Token）
- 本地历史会话与操作审计日志（可随时一键导出或清空）
- 自定义快捷指令、定时巡检配置、外观主题与语言包
- 安全审批策略与域名黑名单

### 3. 发往你所选 AI 接口的数据
仅在你主动下达指令或开启定时巡检任务时，AnySail 会读取相关标签页的可见正文与可交互元素摘要（及按需开启的视口截图），并从浏览器**直连**发送至你自行配置的 AI 服务商（如 OpenAI、Anthropic、Google Gemini、本地 Ollama 或本机 `127.0.0.1` 桥接服务）。

在任何网页数据离开浏览器之前，AnySail 会先在本地执行强脱敏过滤，自动屏蔽密码框、银行卡号、短信验证码与常见 API Key。

### 4. 数据控制与清除
任务执行期间你可随时按 `Esc`、点击页面或将标签页拖出 `AnySail` 分组立即接管；也可随时在设置页清空记录、删除密钥或卸载扩展，彻底清除本机保存的全部数据。
