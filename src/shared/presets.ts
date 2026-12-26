import type { ProviderProtocol, SafetySettings, TaskSkill } from './types';

export type PresetCategory = 'local' | 'official' | 'gateway';

export interface ProviderPreset {
  key: string;
  label: string;
  shortMark: string;
  accentTint: string;
  category: PresetCategory;
  protocol: ProviderProtocol;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  supportsVision: boolean;
  requiresApiKey: boolean;
  placeholderKey: string;
  description: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    key: 'openai',
    label: 'OpenAI',
    shortMark: 'OA',
    accentTint: 'bg-[#10a37f]/12 text-[#0d8265] dark:bg-[#10a37f]/22 dark:text-[#34d399]',
    category: 'official',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    suggestedModels: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'o4-mini'],
    supportsVision: true,
    requiresApiKey: true,
    placeholderKey: 'sk-...',
    description: 'OpenAI 官方接口，原生支持工具调用与多模态识图',
  },
  {
    key: 'anthropic',
    label: 'Anthropic Claude',
    shortMark: 'CL',
    accentTint: 'bg-[#d97757]/14 text-[#b85637] dark:bg-[#d97757]/24 dark:text-[#f59e7d]',
    category: 'official',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    suggestedModels: ['claude-sonnet-4-20250514', 'claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
    supportsVision: true,
    requiresApiKey: true,
    placeholderKey: 'sk-ant-...',
    description: 'Anthropic 原生接口，擅长复杂网页规划与长链路操作',
  },
  {
    key: 'gemini',
    label: 'Google Gemini',
    shortMark: 'GM',
    accentTint: 'bg-[#0071e3]/12 text-[#005bb8] dark:bg-[#0a84ff]/22 dark:text-[#64b5ff]',
    category: 'official',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
    supportsVision: true,
    requiresApiKey: true,
    placeholderKey: 'AIza...',
    description: 'Google Gemini 原生接口，速度快、上下文长且性价比高',
  },
  {
    key: 'xai',
    label: 'xAI Grok',
    shortMark: 'GK',
    accentTint: 'bg-[#1d1d1f]/10 text-[#1d1d1f] dark:bg-white/14 dark:text-[#f5f5f7]',
    category: 'official',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    suggestedModels: ['grok-3', 'grok-3-mini', 'grok-2-vision-1212'],
    supportsVision: true,
    requiresApiKey: true,
    placeholderKey: 'xai-...',
    description: 'xAI 官方 OpenAI 兼容接口，实时推理响应迅速',
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    shortMark: 'DS',
    accentTint: 'bg-[#3b82f6]/12 text-[#2563eb] dark:bg-[#3b82f6]/22 dark:text-[#60a5fa]',
    category: 'official',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    supportsVision: false,
    requiresApiKey: true,
    placeholderKey: 'sk-...',
    description: 'DeepSeek 官方 OpenAI 兼容接口，极高性价比',
  },
  {
    key: 'dashscope',
    label: 'Qwen（DashScope）',
    shortMark: 'QW',
    accentTint: 'bg-[#6366f1]/12 text-[#4f46e5] dark:bg-[#6366f1]/22 dark:text-[#a5b4fc]',
    category: 'official',
    protocol: 'openai-compatible',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    suggestedModels: ['qwen-max', 'qwen-plus', 'qwen-turbo', 'qwen-vl-max'],
    supportsVision: false,
    requiresApiKey: true,
    placeholderKey: 'sk-...',
    description: '通义千问官方 OpenAI 兼容接口，多语言表现稳定',
  },
  {
    key: 'moonshot',
    label: 'Kimi（Moonshot）',
    shortMark: 'KM',
    accentTint: 'bg-[#475569]/12 text-[#334155] dark:bg-[#94a3b8]/20 dark:text-[#cbd5e1]',
    category: 'official',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-auto',
    suggestedModels: ['moonshot-v1-auto', 'kimi-k2-0711-preview'],
    supportsVision: false,
    requiresApiKey: true,
    placeholderKey: 'sk-...',
    description: 'Moonshot 官方接口，擅长长网页阅读与摘要整理',
  },
  {
    key: 'zhipu',
    label: 'Zhipu GLM',
    shortMark: 'GLM',
    accentTint: 'bg-[#0ea5e9]/12 text-[#0369a1] dark:bg-[#38bdf8]/22 dark:text-[#7dd3fc]',
    category: 'official',
    protocol: 'openai-compatible',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    suggestedModels: ['glm-4-plus', 'glm-4-air', 'glm-4v-plus'],
    supportsVision: false,
    requiresApiKey: true,
    placeholderKey: 'your-zhipu-key',
    description: '智谱开放平台官方 OpenAI 兼容接口',
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    shortMark: 'OR',
    accentTint: 'bg-[#5e5ce6]/12 text-[#4644c2] dark:bg-[#7d7aff]/22 dark:text-[#a5a3ff]',
    category: 'gateway',
    protocol: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    suggestedModels: [
      'anthropic/claude-sonnet-4',
      'openai/gpt-4.1-mini',
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat-v3-0324',
    ],
    supportsVision: true,
    requiresApiKey: true,
    placeholderKey: 'sk-or-v1-...',
    description: '一个 Key 聚合全球主流大模型，随时自由切换',
  },
  {
    key: 'siliconflow',
    label: 'SiliconFlow',
    shortMark: 'SF',
    accentTint: 'bg-[#8b5cf6]/12 text-[#6d28d9] dark:bg-[#a78bfa]/22 dark:text-[#c4b5fd]',
    category: 'gateway',
    protocol: 'openai-compatible',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    suggestedModels: ['Qwen/Qwen2.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3'],
    supportsVision: false,
    requiresApiKey: true,
    placeholderKey: 'sk-...',
    description: '开源大模型高速推理与托管平台',
  },
  {
    key: 'local-codex-cli',
    label: 'Codex CLI（本地）',
    shortMark: '>_',
    accentTint: 'bg-[#1d1d1f]/10 text-[#1d1d1f] dark:bg-white/14 dark:text-[#f5f5f7]',
    category: 'local',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:4319/v1',
    defaultModel: 'codex/default',
    suggestedModels: ['codex/default', 'codex/gpt-5.4', 'codex/gpt-5-codex', 'codex/o4-mini'],
    supportsVision: true,
    requiresApiKey: true,
    placeholderKey: '粘贴本地桥接 Token',
    description: '复用本机已登录的 Codex CLI，只读沙箱安全推理',
  },
  {
    key: 'local-gemini-cli',
    label: 'Gemini CLI（本地）',
    shortMark: '>_',
    accentTint: 'bg-[#0071e3]/12 text-[#005bb8] dark:bg-[#0a84ff]/22 dark:text-[#64b5ff]',
    category: 'local',
    protocol: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:4319/v1',
    defaultModel: 'gemini/default',
    suggestedModels: ['gemini/default', 'gemini/gemini-2.5-pro', 'gemini/gemini-2.5-flash'],
    supportsVision: false,
    requiresApiKey: true,
    placeholderKey: '粘贴本地桥接 Token',
    description: '复用本机已登录的 Gemini CLI，免配单独 API Key',
  },
  {
    key: 'ollama',
    label: 'Ollama（本地模型）',
    shortMark: 'OL',
    accentTint: 'bg-[#30d158]/14 text-[#1b7f36] dark:bg-[#32d74b]/22 dark:text-[#6ee787]',
    category: 'local',
    protocol: 'openai-compatible',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:14b',
    suggestedModels: ['qwen2.5:14b', 'llama3.3', 'mistral-nemo'],
    supportsVision: false,
    requiresApiKey: false,
    placeholderKey: '无需填写（留空即可）',
    description: '完全离线在本地运行，数据不出本机（需支持工具调用）',
  },
  {
    key: 'custom',
    label: '自定义 OpenAI 兼容',
    shortMark: 'API',
    accentTint: 'bg-[#6e6e73]/12 text-[#424245] dark:bg-white/12 dark:text-[#d1d1d6]',
    category: 'gateway',
    protocol: 'openai-compatible',
    baseUrl: 'https://your-endpoint.example.com/v1',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: [],
    supportsVision: false,
    requiresApiKey: true,
    placeholderKey: 'sk-...',
    description: '接入 OneAPI、NewAPI、LM Studio 或自建 vLLM 网关',
  },
];

export const DEFAULT_BLOCKED_DOMAINS: string[] = [
  '1password.com',
  'bitwarden.com',
  'lastpass.com',
  'chrome.google.com',
  'chromewebstore.google.com',
];

export const MAX_STEPS_MIN = 5;
export const MAX_STEPS_MAX = 500;
export const MAX_STEPS_DEFAULT = 50;
export const MAX_STEPS_PRESETS = [30, 50, 100, 200, 0] as const;

/**
 * Normalizes a max-steps setting.
 * `0` (or any non-positive integer) means unlimited steps.
 * Positive values are clamped to [MAX_STEPS_MIN, MAX_STEPS_MAX].
 */
export function normalizeMaxSteps(
  raw: number | string,
  fallback = MAX_STEPS_DEFAULT
): number {
  const parsed =
    typeof raw === 'number'
      ? Math.round(raw)
      : Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  if (parsed <= 0) return 0;
  return Math.min(MAX_STEPS_MAX, Math.max(MAX_STEPS_MIN, parsed));
}

export const DEFAULT_SAFETY_SETTINGS: SafetySettings = {
  approvalMode: 'high-only',
  blockedDomains: DEFAULT_BLOCKED_DOMAINS,
  maxSteps: MAX_STEPS_DEFAULT,
  showPageOverlay: true,
  highlightElements: true,
  useTabGroup: true,
  includeScreenshot: false,
  useCdpMode: false,
};

export const DEFAULT_SKILLS: TaskSkill[] = [
  {
    id: 'skill_summarize',
    name: '精华速读',
    category: '阅读',
    description: '提炼当前页面的核心结论、关键数据与建议',
    prompt:
      '请阅读当前页面内容，用简体中文输出：1）一句话核心结论；2）3~6 条关键要点（保留重要数字与事实）；3）值得关注的结论或后续建议。无需点击无关链接。',
    builtin: true,
  },
  {
    id: 'skill_compare_tabs',
    name: '多页对比',
    category: '调研',
    description: '汇总当前窗口相关标签页，生成清晰对比表',
    prompt:
      '请先列出当前窗口所有打开的标签页，逐一查看与当前主题相关的页面（排除浏览器内部页），整理成清晰的对比总结，包含每个页面的关键差异、价格/参数或核心观点，并附上可点击链接。',
    builtin: true,
  },
  {
    id: 'skill_form_assistant',
    name: '表单填写',
    category: '效率',
    description: '询问缺失项后自动填写，提交前必经你确认',
    prompt:
      '请检查当前页面的表单字段。先向我列出需要填写的项目，通过 ask_user 询问我缺失的信息，得到回复后再逐项填写。注意：绝对不要在未经我确认的情况下点击最终提交按钮。',
    builtin: true,
  },
  {
    id: 'skill_price_check',
    name: '商品参评',
    category: '购物',
    description: '提取商品型号、价格、核心参数与注意事项',
    prompt:
      '请读取当前页面的商品或服务信息，提取：名称/型号、价格与优惠、核心规格参数、发货/售后条款，并指出需要注意的隐藏限制或对比要点。',
    builtin: true,
  },
  {
    id: 'skill_extract_markdown',
    name: '提取数据',
    category: '提取',
    description: '将页面表格、清单或参数整理为标准 Markdown',
    prompt:
      '请将当前页面中最核心的结构化数据（表格、产品清单、文档参数或链接目录）提取并整理成干净规范的 Markdown 表格或清单。',
    builtin: true,
  },
  {
    id: 'skill_draft_reply',
    name: '起草回复',
    category: '沟通',
    description: '基于当前页面上下文起草得体回复，不自动发送',
    prompt:
      '请先阅读当前页面中的对话、邮件或帖子上下文，帮我起草一版专业、清晰、礼貌的回复内容并直接展示给我审阅，不要自动点击发送。',
    builtin: true,
  },
];
