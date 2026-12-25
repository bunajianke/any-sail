# AnySail 架构规划与演进路线图

> 定位：面向全球用户的开源 Chrome 个人 AI 浏览器代理（Browser Agent），开放接入任意大模型（BYOK、本机 CLI、离线模型），以安全可控的人机协同与 Apple 级桌面质感为产品标准。

---

## 一、已完成里程碑（v0.1.0 现状）

### Phase 1（基础闭环）
- [x] WXT + React 19 + TypeScript + Tailwind v4 Manifest V3 工程骨架
- [x] 多 AI 协议适配（OpenAI 兼容、Anthropic 原生、Google Gemini 原生）与连通性测试
- [x] DOM 精简索引、Set-of-Mark 角标、密码/银行卡/验证码/API Key 硬脱敏
- [x] 分级风险识别、审批确认弹窗、`Esc` / 点击网页 / 悬浮条急停、域名黑名单

### Phase 2（完整代理与桌面级质感）
- [x] 专属蓝色 `AnySail` 标签页组统一复用与拖出即停机制
- [x] 跨标签页完整工具链（`open_tab`、`list_tabs`、`switch_tab`、`close_tab`、`click_at` 等 16 个工具）
- [x] 三大协议全量 SSE 实时流式打字机输出与非流式降级兼容
- [x] 可选 `chrome.debugger`（CDP 原生受信任键鼠模式）与按需权限申请
- [x] 多轮会话历史持久化（本地 30 条会话）与透明活动审计日志导出
- [x] 无损长任务上下文压缩（保留原始任务清单与备忘，折叠早期快照）与侧边栏元数据优先提取
- [x] 本地 CLI 桥接服务（`bridge/`），支持复用本机 Codex CLI 与 Gemini CLI 登录态
- [x] 侧边栏富文本渲染（GFM 表格、加粗链接、代码块）与浏览器等价跳转点击

### Phase 3（生产力与全球化能力）
- [x] Apple Liquid Glass 视觉体系、自研磨砂下拉组件与可折叠限高执行轨迹小窗
- [x] 快捷指令（Skills）库与「总结某次操作一键生成 Skill」闭环
- [x] 8 种主流语言内置本地化、自动跟随浏览器语言、Chrome `_locales` 与 **AI 实时生成任意语言翻译包**
- [x] 本地 AI 自助搭建提示词（8 语言与自定义语言支持）
- [x] 长任务 Benchmark 评测套件（[docs/BENCHMARK.md](./BENCHMARK.md)）与 27 条核心单元测试

---

## 二、未来展望（Next Horizon）

### 1. 更智能的执行架构（v0.2）
- **双模型分层路由（Planner + Fast Executor）**：允许用户分别指定「强推理规划模型」与「高速低价执行模型」，长任务耗时与费用再降 50% 以上。
- **DOM + 视觉自适应切换**：遇到 Canvas、WebGL、复杂 iframe 或无障碍标签缺失页面时自动触发视口截屏与 `click_at` 坐标操作，普通页面保持零图像低成本运行。
- **结构化页面提取增强**：支持 Shadow DOM 深度穿透与同源 iframe 交互，攻克企业后台系统与复杂 SaaS 表单。

### 2. 工作流沉淀与生态扩展（v0.3）
- **参数化 Skill 与定时触发**：让「总结生成的快捷指令」支持显式变量槽位（如 `{{关键词}}`、`{{网址列表}}`）与基于 `chrome.alarms` 的轻量化定时巡检任务（如价格变动提醒、竞品更新日报）。
- **MCP（Model Context Protocol）客户端接入**：通过本地桥接扩展连接本地文件系统、Notion、日历、数据库等 MCP Server，从「浏览器内代理」升级为「浏览器 + 本地工具跨界个人助理」。
- **内置 Benchmark 一键回放与模型对比**：在设置页内置评测运行器，一键横向对比不同模型在同一任务下的步数、耗时、Token 成本与成功率。

### 3. 企业级安全与商业化/开源分发（v0.4+）
- **API Key 本地加密锁**：可选主密码（Web Crypto `PBKDF2 + AES-GCM`）加密本地密钥，支持加密配置文件一键导入导出与跨设备迁移。
- **细粒度域名策略**：从简单黑名单升级为域名级三态权限（自动允许、每次询问、严格禁止），内置金融与密码管理器保护预设。
- **Chrome Web Store 正式上架与跨浏览器适配**：借助 WXT 同步打包 Edge 与 Firefox 版本，配套官网文档、一键安装本地桥接 CLI（`npx anysail-bridge`）及开源社区 Skill 市场。
