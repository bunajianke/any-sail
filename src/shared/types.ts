import type { CustomLanguagePack, LocalePreference } from './i18n/types';

export type ProviderProtocol = 'openai-compatible' | 'anthropic' | 'gemini';

export type ReasoningEffortLevel = 'low' | 'medium' | 'high';

export interface ProviderProfile {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  supportsVision: boolean;
  reasoningEffort?: ReasoningEffortLevel;
  temperature?: number;
  maxTokens?: number;
  customHeaders?: Record<string, string>;
}

export type RiskLevel = 'low' | 'medium' | 'high';

export type ApprovalMode = 'high-only' | 'medium-and-high' | 'always-ask';

export type ThemePreference = 'system' | 'light' | 'dark';

export interface SafetySettings {
  approvalMode: ApprovalMode;
  blockedDomains: string[];
  maxSteps: number;
  showPageOverlay: boolean;
  highlightElements: boolean;
  useTabGroup: boolean;
  includeScreenshot: boolean;
  useCdpMode: boolean;
}

export interface TaskSkill {
  id: string;
  name: string;
  description: string;
  prompt: string;
  category?: string;
  builtin?: boolean;
}

export interface McpBridgeSettings {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
}

export interface RemoteControlSettings {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  allowTaskDelegation: boolean;
  profileName?: string;
}

export interface RemoteControlStatus {
  enabled: boolean;
  connected: boolean;
  busy: boolean;
  activeCommand?: string;
  lastError?: string;
}

export interface McpServerSummary {
  name: string;
  status: 'connected' | 'error' | 'disabled';
  toolCount: number;
  error?: string;
}

export interface McpToolInfo {
  fullName: string;
  server: string;
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  riskLevel: RiskLevel;
}

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  skillId?: string;
  intervalMinutes: number;
  enabled: boolean;
  notifyOnComplete: boolean;
  createdAt: number;
  lastRunAt?: number;
  lastStatus?: 'ok' | 'error' | 'skipped';
  lastSummary?: string;
}

export interface ScriptExecutionSettings {
  enabled: boolean;
  allowedDomains: string[];
  maxResultBytes: number;
}

export interface ExtensionSettings {
  providers: ProviderProfile[];
  activeProviderId: string | null;
  safety: SafetySettings;
  systemPromptExtra: string;
  skills: TaskSkill[];
  locale: LocalePreference;
  customLanguagePacks: CustomLanguagePack[];
  theme: ThemePreference;
  mcpBridge: McpBridgeSettings;
  remoteControl: RemoteControlSettings;
  scriptExecution: ScriptExecutionSettings;
  scheduledTasks: ScheduledTask[];
}

export interface InteractiveElementInfo {
  id: number;
  tag: string;
  role?: string;
  type?: string;
  text: string;
  placeholder?: string;
  ariaLabel?: string;
  name?: string;
  href?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  redacted?: boolean;
  inViewport: boolean;
  inNav?: boolean;
  frameId?: number;
  frameOrigin?: string;
  frameLocalId?: number;
  rect: { x: number; y: number; width: number; height: number };
}

export interface IframeSnapshotSummary {
  frameId: number;
  url: string;
  origin: string;
  title?: string;
  textExcerpt: string;
  elementIds: number[];
}

export interface PageSnapshot {
  url: string;
  title: string;
  scrollY: number;
  scrollHeight: number;
  viewportHeight: number;
  viewportWidth: number;
  textExcerpt: string;
  viewportTextExcerpt?: string;
  elements: InteractiveElementInfo[];
  iframes?: IframeSnapshotSummary[];
  redactedCount: number;
  capturedAt: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, Record<string, unknown>>;
    required?: string[];
  };
}

export interface LLMToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type LLMMessageRole = 'system' | 'user' | 'assistant' | 'tool';

export interface LLMMessage {
  role: LLMMessageRole;
  content: string;
  imageDataUrl?: string;
  toolCalls?: LLMToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface LLMTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface LLMResponse {
  content: string;
  toolCalls: LLMToolCall[];
  usage?: LLMTokenUsage;
  finishReason?: string;
}

export type AgentStatus =
  | 'idle'
  | 'running'
  | 'waiting_approval'
  | 'waiting_user'
  | 'paused'
  | 'completed'
  | 'stopped'
  | 'error';

export interface ApprovalRequest {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  riskLevel: RiskLevel;
  reason: string;
  targetUrl?: string;
  targetElementSummary?: string;
  createdAt: number;
}

export interface UserQuestionRequest {
  id: string;
  question: string;
  createdAt: number;
}

export interface AgentStepItem {
  id: string;
  type: 'user' | 'assistant' | 'tool' | 'approval' | 'system' | 'error';
  content: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: string;
  riskLevel?: RiskLevel;
  status?: 'pending' | 'running' | 'approved' | 'rejected' | 'done' | 'error';
  timestamp: number;
}

export interface ActivityLogEntry {
  id: string;
  runId: string;
  timestamp: number;
  action: string;
  detail: string;
  url?: string;
  riskLevel?: RiskLevel;
  outcome: 'ok' | 'blocked' | 'approved' | 'rejected' | 'error' | 'stopped';
  durationMs?: number;
}

export interface AgentRunState {
  sessionId: string;
  runId: string | null;
  status: AgentStatus;
  goal: string;
  stepCount: number;
  maxSteps: number;
  activeTabId: number | null;
  activeTabUrl?: string;
  activeTabTitle?: string;
  tabGroupId: number | null;
  providerName?: string;
  model?: string;
  streamingText?: string;
  steps: AgentStepItem[];
  pendingApproval: ApprovalRequest | null;
  pendingQuestion: UserQuestionRequest | null;
  error?: string;
  tokenUsage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  updatedAt: number;
}

export interface ChatSessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  providerName?: string;
  model?: string;
  state: AgentRunState;
  messages: LLMMessage[];
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  stepCount: number;
  providerName?: string;
  model?: string;
}
