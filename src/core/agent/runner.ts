import {
  runDeterministicBatch,
  type BatchJitterSpec,
  type BatchStep,
} from '@/core/browser/batch';
import {
  cdpCaptureNetworkResponse,
  cdpClickAt,
  cdpInsertText,
  cdpPressKey,
  cdpScrollWheel,
  detachAllCdp,
  detachCdp,
} from '@/core/browser/cdp';
import {
  executePageExtraction,
  type ExtractSchema,
} from '@/core/browser/extractor';
import {
  isDomainAllowedForScript,
  normalizeScriptMaxBytes,
  sanitizeExtractedResult,
} from '@/core/safety/script-policy';
import {
  captureTabScreenshot,
  computeSameDomainStaggerDelays,
  ensureTabsInAgentGroup,
  executeSubframeElementAction,
  getActiveTab,
  getPageSnapshot,
  sendContentAction,
  setPageOverlay,
  waitForActionSettle,
  waitForTabLoad,
} from '@/core/browser/controller';
import {
  BROWSER_TOOLS,
  formatSnapshotForLLM,
  shouldAutoCaptureVision,
} from '@/core/browser/tools';
import { callLLM } from '@/core/llm';
import {
  callBridgeMcpTool,
  fetchBridgeMcpTools,
  isMcpToolName,
  mcpToolsToDefinitions,
} from '@/core/mcp/client';
import {
  assessToolRisk,
  isBlockedDomain,
  isRestrictedBrowserUrl,
  requiresApproval,
  summarizeElement,
} from '@/core/safety/classifier';
import type { BackgroundEvent } from '@/shared/messages';
import { MAX_STEPS_DEFAULT, normalizeMaxSteps } from '@/shared/presets';
import {
  appendActivityLog,
  deleteSessionById,
  getActiveProvider,
  getLastActiveSession,
  loadAllSessions,
  loadSessionById,
  loadSettings,
  saveSessionRecord,
  setActiveSessionId,
  toSessionSummaries,
} from '@/shared/storage';
import type {
  ActivityLogEntry,
  AgentRunState,
  AgentStepItem,
  ApprovalRequest,
  ExtensionSettings,
  LLMMessage,
  McpToolInfo,
  PageSnapshot,
  ProviderProfile,
  RiskLevel,
  SafetySettings,
  SessionSummary,
  ToolDefinition,
} from '@/shared/types';
import { compactConversationMessages } from './compactor';
import {
  buildSnapshotFingerprint,
  RunConvergenceGuard,
  sanitizeInterruptedMessages,
} from './guard';
import { buildSystemPrompt } from './prompt';

function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function createInitialState(sessionId = uid('sess')): AgentRunState {
  return {
    sessionId,
    runId: null,
    status: 'idle',
    goal: '',
    stepCount: 0,
    maxSteps: MAX_STEPS_DEFAULT,
    activeTabId: null,
    tabGroupId: null,
    streamingText: undefined,
    steps: [],
    pendingApproval: null,
    pendingQuestion: null,
    tokenUsage: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
    },
    updatedAt: Date.now(),
  };
}

export class AgentRunner {
  private state: AgentRunState = createInitialState();
  private sessionCreatedAt = Date.now();
  private sessionTitle = '新会话';
  private conversationMessages: LLMMessage[] = [];
  private hydrated = false;
  private abortController: AbortController | null = null;
  private latestSnapshot: PageSnapshot | null = null;
  private consecutiveToolErrors = 0;
  private convergenceGuard = new RunConvergenceGuard();
  private enforceRunGuards = false;
  private closingTabIds = new Set<number>();
  private groupingTabIds = new Set<number>();
  private groupedTabIds = new Set<number>();
  private activeMcpTools = new Map<string, McpToolInfo>();
  private currentSettings: ExtensionSettings | null = null;
  private onRunSettled: ((state: AgentRunState) => void) | null = null;
  private approvalResolver: ((approved: boolean) => void) | null = null;
  private questionResolver: ((reply: string) => void) | null = null;
  private lastStreamEmitAt = 0;

  async ensureHydrated(): Promise<void> {
    if (this.hydrated) return;
    this.hydrated = true;
    const last = await getLastActiveSession().catch(() => null);
    if (last) {
      this.state = {
        ...last.state,
        sessionId: last.id,
        streamingText: undefined,
      };
      this.sessionCreatedAt = last.createdAt;
      this.sessionTitle = last.title;
      this.conversationMessages = Array.isArray(last.messages) ? [...last.messages] : [];
    }
  }

  getState(): AgentRunState {
    return {
      ...this.state,
      steps: [...this.state.steps],
      tokenUsage: { ...this.state.tokenUsage },
    };
  }

  private emitState() {
    this.state.updatedAt = Date.now();
    const event: BackgroundEvent = {
      type: 'AGENT_STATE_UPDATE',
      state: this.getState(),
    };
    chrome.runtime.sendMessage(event).catch(() => {});
  }

  private emitSessions(sessions: SessionSummary[]) {
    const event: BackgroundEvent = {
      type: 'SESSIONS_UPDATE',
      sessions,
    };
    chrome.runtime.sendMessage(event).catch(() => {});
  }

  private async persistCurrentSession() {
    if (this.state.steps.length === 0) return;
    const summaries = await saveSessionRecord({
      id: this.state.sessionId,
      title: this.sessionTitle,
      createdAt: this.sessionCreatedAt,
      updatedAt: Date.now(),
      providerName: this.state.providerName,
      model: this.state.model,
      state: this.getState(),
      messages: this.conversationMessages,
    });
    this.emitSessions(summaries);
  }

  private pushStep(step: Omit<AgentStepItem, 'id' | 'timestamp'>): AgentStepItem {
    const item: AgentStepItem = {
      id: uid('step'),
      timestamp: Date.now(),
      ...step,
    };
    this.state.steps.push(item);
    this.emitState();
    return item;
  }

  private updateStep(stepId: string, patch: Partial<AgentStepItem>) {
    const idx = this.state.steps.findIndex((s) => s.id === stepId);
    if (idx === -1) return;
    this.state.steps[idx] = { ...this.state.steps[idx], ...patch };
    this.emitState();
  }

  private async logActivity(
    entry: Omit<ActivityLogEntry, 'id' | 'runId' | 'timestamp'>
  ) {
    const logs = await appendActivityLog({
      id: uid('log'),
      runId: this.state.runId ?? 'none',
      timestamp: Date.now(),
      ...entry,
    });
    const event: BackgroundEvent = {
      type: 'ACTIVITY_LOGS_UPDATE',
      logs,
    };
    chrome.runtime.sendMessage(event).catch(() => {});
  }

  async listSessions(): Promise<SessionSummary[]> {
    await this.ensureHydrated();
    const all = await loadAllSessions();
    return toSessionSummaries(all);
  }

  async newSession(): Promise<AgentRunState> {
    await this.ensureHydrated();
    if (this.isBusy()) {
      this.stop('已切换至新会话');
    }
    this.latestSnapshot = null;
    this.conversationMessages = [];
    this.sessionCreatedAt = Date.now();
    this.sessionTitle = '新会话';
    this.state = createInitialState();
    await setActiveSessionId(null);
    this.emitState();
    return this.getState();
  }

  async loadSession(sessionId: string): Promise<AgentRunState> {
    await this.ensureHydrated();
    if (this.isBusy()) {
      this.stop('切换会话，已停止当前任务');
    }
    const record = await loadSessionById(sessionId);
    if (!record) {
      throw new Error('未找到目标会话记录');
    }
    this.latestSnapshot = null;
    this.state = {
      ...record.state,
      sessionId: record.id,
      streamingText: undefined,
      pendingApproval: null,
      pendingQuestion: null,
    };
    this.sessionCreatedAt = record.createdAt;
    this.sessionTitle = record.title;
    this.conversationMessages = Array.isArray(record.messages) ? [...record.messages] : [];
    await setActiveSessionId(record.id);
    this.emitState();
    return this.getState();
  }

  async deleteSession(sessionId: string): Promise<SessionSummary[]> {
    await this.ensureHydrated();
    const summaries = await deleteSessionById(sessionId);
    if (this.state.sessionId === sessionId) {
      await this.newSession();
    }
    this.emitSessions(summaries);
    return summaries;
  }

  isBusy(): boolean {
    return (
      this.state.status === 'running' ||
      this.state.status === 'waiting_approval' ||
      this.state.status === 'waiting_user'
    );
  }

  clear() {
    void this.newSession();
  }

  stop(reason = '用户已中止任务') {
    const activeTabId = this.state.activeTabId;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.approvalResolver) {
      const resolve = this.approvalResolver;
      this.approvalResolver = null;
      resolve(false);
    }
    if (this.questionResolver) {
      const resolve = this.questionResolver;
      this.questionResolver = null;
      resolve('');
    }
    if (activeTabId !== null) {
      void setPageOverlay(activeTabId, false);
    }
    void detachAllCdp();
    if (this.isBusy()) {
      this.conversationMessages = sanitizeInterruptedMessages(
        this.conversationMessages,
        reason
      );
      this.state.status = 'stopped';
      this.state.streamingText = undefined;
      this.state.pendingApproval = null;
      this.state.pendingQuestion = null;
      this.pushStep({
        type: 'system',
        content: reason,
      });
      void this.persistCurrentSession();
      void this.logActivity({
        action: 'agent_stop',
        detail: reason,
        url: this.state.activeTabUrl,
        outcome: 'stopped',
      });
    }
  }

  resolveApproval(approvalId: string, approved: boolean): boolean {
    if (!this.state.pendingApproval || this.state.pendingApproval.id !== approvalId) {
      return false;
    }
    const resolve = this.approvalResolver;
    this.approvalResolver = null;
    this.state.pendingApproval = null;
    this.emitState();
    resolve?.(approved);
    return true;
  }

  resolveUserReply(questionId: string, reply: string): boolean {
    if (!this.state.pendingQuestion || this.state.pendingQuestion.id !== questionId) {
      return false;
    }
    const resolve = this.questionResolver;
    this.questionResolver = null;
    this.state.pendingQuestion = null;
    this.pushStep({ type: 'user', content: reply });
    resolve?.(reply);
    return true;
  }

  private async groupTabsSafely(
    tabIds: number[],
    safety: SafetySettings
  ): Promise<void> {
    if (!safety.useTabGroup || tabIds.length === 0) return;
    for (const id of tabIds) this.groupingTabIds.add(id);
    try {
      const groupId = await ensureTabsInAgentGroup(tabIds, this.state.tabGroupId);
      if (groupId !== null) {
        this.state.tabGroupId = groupId;
        for (const id of tabIds) this.groupedTabIds.add(id);
        this.emitState();
      }
    } finally {
      setTimeout(() => {
        for (const id of tabIds) this.groupingTabIds.delete(id);
      }, 800);
    }
  }

  handleTabGroupChanged(tabId: number, newGroupId: number) {
    if (!this.isBusy()) return;
    if (this.closingTabIds.has(tabId) || this.groupingTabIds.has(tabId)) return;
    if (!this.groupedTabIds.has(tabId)) return;
    if (
      this.state.activeTabId === tabId &&
      this.state.tabGroupId !== null &&
      newGroupId !== this.state.tabGroupId
    ) {
      this.groupedTabIds.delete(tabId);
      this.stop('标签页已移出 AnySail 分组，已自动释放控制权');
    }
  }

  async start(
    goal: string,
    explicitProviderId?: string,
    forceNewSession = false,
    onSettled?: (state: AgentRunState) => void,
    maxStepsOverride?: number
  ): Promise<void> {
    await this.ensureHydrated();
    const trimmedGoal = goal.trim();
    if (!trimmedGoal) throw new Error('请输入任务指令');

    if (this.isBusy()) {
      this.stop('开始新任务，已停止上一任务');
    }

    const settings = await loadSettings();
    const effectiveSafety: SafetySettings =
      typeof maxStepsOverride === 'number' && Number.isFinite(maxStepsOverride)
        ? {
            ...settings.safety,
            maxSteps: normalizeMaxSteps(maxStepsOverride, settings.safety.maxSteps),
          }
        : {
            ...settings.safety,
            maxSteps: normalizeMaxSteps(settings.safety.maxSteps, MAX_STEPS_DEFAULT),
          };
    this.currentSettings = settings;
    this.onRunSettled = onSettled ?? null;
    const provider = await getActiveProvider(explicitProviderId);
    if (!provider) {
      throw new Error('尚未配置 AI 模型，请先点击右上角「设置」添加 API Key 或本地模型。');
    }

    const tab = await getActiveTab();
    const runId = uid('run');
    this.abortController = new AbortController();
    this.latestSnapshot = null;
    this.consecutiveToolErrors = 0;
    this.convergenceGuard.reset();
    this.activeMcpTools.clear();

    if (forceNewSession) {
      this.conversationMessages = [];
      this.sessionCreatedAt = Date.now();
      this.sessionTitle = trimmedGoal.slice(0, 36);
      this.state = createInitialState();
    } else {
      // Repair any interrupted tool_calls from a previously paused run so follow-up
      // messages seamlessly preserve context without causing API 400 errors.
      this.conversationMessages = sanitizeInterruptedMessages(
        this.conversationMessages
      );
      if (this.state.steps.length === 0) {
        this.sessionCreatedAt = Date.now();
        this.sessionTitle = trimmedGoal.slice(0, 36);
      }
    }

    this.state = {
      ...this.state,
      runId,
      status: 'running',
      goal: trimmedGoal,
      stepCount: 0,
      maxSteps: effectiveSafety.maxSteps,
      activeTabId: tab.id!,
      activeTabUrl: tab.url,
      activeTabTitle: tab.title,
      providerName: provider.name,
      model: provider.model,
      streamingText: undefined,
      pendingApproval: null,
      pendingQuestion: null,
      error: undefined,
      updatedAt: Date.now(),
    };

    this.pushStep({ type: 'user', content: trimmedGoal });
    void this.persistCurrentSession();

    void this.runLoop(provider, effectiveSafety, settings.systemPromptExtra);
  }

  /**
   * Resumes a paused/stopped task in-place without starting a new turn or
   * discarding prior conversation context or the original goal.
   */
  async resume(explicitProviderId?: string, extraHint?: string): Promise<void> {
    await this.ensureHydrated();
    if (this.isBusy()) {
      throw new Error('任务当前正在运行中');
    }
    if (!this.state.goal.trim() && this.conversationMessages.length === 0) {
      throw new Error('当前没有可继续执行的已暂停任务');
    }

    const settings = await loadSettings();
    const effectiveSafety: SafetySettings = {
      ...settings.safety,
      maxSteps: normalizeMaxSteps(settings.safety.maxSteps, MAX_STEPS_DEFAULT),
    };
    this.currentSettings = settings;
    this.onRunSettled = null;
    const provider = await getActiveProvider(explicitProviderId);
    if (!provider) {
      throw new Error('尚未配置 AI 模型，请先点击右上角「设置」添加 API Key 或本地模型。');
    }

    // Prefer the tab the paused task was operating on if it is still open
    let tab: chrome.tabs.Tab | null = null;
    if (this.state.activeTabId !== null) {
      tab = await chrome.tabs.get(this.state.activeTabId).catch(() => null);
    }
    if (!tab || tab.id === undefined) {
      tab = await getActiveTab();
    }

    this.conversationMessages = sanitizeInterruptedMessages(
      this.conversationMessages
    );
    const runId = uid('run');
    this.abortController = new AbortController();
    this.latestSnapshot = null;
    this.consecutiveToolErrors = 0;
    this.convergenceGuard.reset();
    this.activeMcpTools.clear();

    this.state = {
      ...this.state,
      runId,
      status: 'running',
      stepCount: 0,
      maxSteps: effectiveSafety.maxSteps,
      activeTabId: tab.id!,
      activeTabUrl: tab.url,
      activeTabTitle: tab.title,
      providerName: provider.name,
      model: provider.model,
      streamingText: undefined,
      pendingApproval: null,
      pendingQuestion: null,
      error: undefined,
      updatedAt: Date.now(),
    };

    const trimmedHint = extraHint?.trim();
    this.pushStep({
      type: 'system',
      content: trimmedHint
        ? `已恢复任务继续执行（补充说明：${trimmedHint}）`
        : '已从暂停处恢复任务，继续执行…',
    });
    void this.persistCurrentSession();

    void this.runLoop(provider, effectiveSafety, settings.systemPromptExtra, {
      isResume: true,
      resumeHint: trimmedHint,
    });
  }

  /**
   * Executes a single atomic browser tool requested by an external AI caller
   * (via AnySail MCP Server / localhost REST API) with ALL safety guardrails intact:
   * domain blocklist, local redaction, high-risk Side Panel approval, Esc takeover,
   * and activity audit logging.
   */
  async executeExternalTool(
    toolName: string,
    args: Record<string, unknown>,
    source = 'external-ai'
  ): Promise<{ summary: string; payload: string; url?: string }> {
    await this.ensureHydrated();
    if (this.isBusy()) {
      throw new Error('AnySail 当前正在执行其他任务，请稍后重试');
    }

    const settings = await loadSettings();
    this.currentSettings = settings;

    // Preserve previous controlled tab if it still exists, otherwise use active browser tab
    let tab: chrome.tabs.Tab | null = null;
    if (this.state.activeTabId !== null) {
      tab = await chrome.tabs.get(this.state.activeTabId).catch(() => null);
    }
    if (!tab) {
      tab = await getActiveTab();
    }

    const runId = uid('ext');
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    this.state = {
      ...this.state,
      runId,
      status: 'running',
      goal: `[${source}] ${toolName}`,
      stepCount: 1,
      maxSteps: 1,
      activeTabId: tab.id ?? null,
      activeTabUrl: tab.url,
      activeTabTitle: tab.title,
      pendingApproval: null,
      pendingQuestion: null,
      error: undefined,
      updatedAt: Date.now(),
    };
    this.emitState();

    const externalProviderStub: ProviderProfile = {
      id: 'external_ai',
      name: source,
      protocol: 'openai-compatible',
      baseUrl: '',
      apiKey: '',
      model: source,
      supportsVision: false,
    };

    try {
      // Do NOT eagerly group the user's current active tab here —
      // tabs are grouped lazily only when AnySail actually opens or interacts with them.
      if (
        settings.safety.showPageOverlay &&
        this.state.activeTabId !== null &&
        this.state.activeTabUrl &&
        !isBlockedDomain(this.state.activeTabUrl, settings.safety.blockedDomains)
      ) {
        void setPageOverlay(
          this.state.activeTabId,
          true,
          `外部 AI 正在执行 ${toolName}，按 Esc 随时接管`
        );
      }

      const { resultText } = await this.executeToolWithSafety(
        toolName,
        args,
        settings.safety,
        externalProviderStub,
        signal,
        false
      );

      if (signal.aborted) {
        throw new Error('用户已中止外部 AI 操作');
      }

      const lastStep = this.state.steps[this.state.steps.length - 1];
      return {
        summary: lastStep?.toolResult || `已执行 ${toolName}`,
        payload: resultText,
        url: this.state.activeTabUrl,
      };
    } finally {
      this.abortController = null;
      if (this.state.activeTabId !== null) {
        void setPageOverlay(this.state.activeTabId, false);
      }
      if (this.state.status === 'running') {
        this.state.status = 'idle';
        this.emitState();
      }
    }
  }

  /**
   * Delegates a full multi-step natural-language browser task from an external AI
   * to AnySail's autonomous runner and resolves with the final structured result.
   */
  async runExternalTask(
    goal: string,
    maxStepsOverride?: number
  ): Promise<{
    ok: boolean;
    status: AgentRunState['status'];
    summary: string;
    url?: string;
    stepCount: number;
    error?: string;
  }> {
    await this.ensureHydrated();
    if (this.isBusy()) {
      throw new Error('AnySail 当前正在执行其他任务，请稍后重试');
    }
    return new Promise((resolve, reject) => {
      void this.start(
        goal,
        undefined,
        true,
        (finalState) => {
          const lastAssistant = [...finalState.steps]
            .reverse()
            .find((s) => s.type === 'assistant')?.content;
          const ok = finalState.status === 'completed';
          resolve({
            ok,
            status: finalState.status,
            summary:
              lastAssistant?.trim() ||
              finalState.error ||
              `Task finished with status: ${finalState.status}`,
            url: finalState.activeTabUrl,
            stepCount: finalState.stepCount,
            error: ok ? undefined : finalState.error || `Task ${finalState.status}`,
          });
        },
        maxStepsOverride
      ).catch(reject);
    });
  }

  private async runLoop(
    provider: ProviderProfile,
    safety: SafetySettings,
    systemPromptExtra: string,
    resumeOptions?: { isResume?: boolean; resumeHint?: string }
  ) {
    const signal = this.abortController?.signal;
    const systemPrompt = buildSystemPrompt(systemPromptExtra);
    this.enforceRunGuards = true;

    // Keep Chrome MV3 Service Worker alive during long LLM/bridge requests (>30s)
    const keepAliveTimer = setInterval(() => {
      try {
        chrome.runtime.getPlatformInfo?.(() => {});
      } catch {
        // Ignore outside extension context
      }
    }, 18_000);

    if (this.conversationMessages.length === 0) {
      this.conversationMessages = [{ role: 'system', content: systemPrompt }];
    } else if (this.conversationMessages[0]?.role === 'system') {
      this.conversationMessages[0] = { role: 'system', content: systemPrompt };
    } else {
      this.conversationMessages.unshift({ role: 'system', content: systemPrompt });
    }

    const messages = this.conversationMessages;

    // Discover optional local MCP tools from bridge when enabled
    let activeTools: ToolDefinition[] = BROWSER_TOOLS;
    if (this.currentSettings?.mcpBridge.enabled) {
      const mcpDiscovery = await fetchBridgeMcpTools(this.currentSettings).catch(() => null);
      if (mcpDiscovery?.ok && mcpDiscovery.tools.length > 0) {
        this.activeMcpTools.clear();
        for (const t of mcpDiscovery.tools) {
          this.activeMcpTools.set(t.fullName, t);
        }
        activeTools = [...BROWSER_TOOLS, ...mcpToolsToDefinitions(mcpDiscovery.tools)];
      }
    }

    try {
      // Only add tabs to the AnySail group lazily when AnySail opens new tabs
      // or actively interacts with the current tab — never hijack an unrelated
      // starting tab when a task immediately opens its own tabs.

      // Initial context snapshot for this turn (or seamless resume continuation)
      let initialContext = resumeOptions?.isResume
        ? `Resume the paused task directly from your previous progress without starting over.\nOriginal Goal: ${this.state.goal}\n${
            resumeOptions.resumeHint
              ? `Additional User Guidance: ${resumeOptions.resumeHint}\n`
              : ''
          }Note: The user may have just completed a manual step (such as scanning a QR code or logging in) while paused. Inspect the latest state below and continue from where you left off.\n`
        : `User Goal: ${this.state.goal}\n`;
      let initialImage: string | undefined;

      if (
        this.state.activeTabId !== null &&
        this.state.activeTabUrl &&
        !isBlockedDomain(this.state.activeTabUrl, safety.blockedDomains)
      ) {
        if (safety.showPageOverlay) {
          await setPageOverlay(
            this.state.activeTabId,
            true,
            'AnySail 正在读取页面，按 Esc 随时接管'
          );
        }
        try {
          const snap = await getPageSnapshot(
            this.state.activeTabId,
            safety.highlightElements,
            safety.blockedDomains
          );
          this.latestSnapshot = snap;
          this.state.activeTabUrl = snap.url;
          this.state.activeTabTitle = snap.title;
          initialContext += `\nCurrent Active Tab Snapshot:\n${formatSnapshotForLLM(snap)}`;

          if (
            provider.supportsVision &&
            (safety.includeScreenshot || shouldAutoCaptureVision(snap, 0))
          ) {
            const tabInfo = await chrome.tabs.get(this.state.activeTabId).catch(() => null);
            initialImage = await captureTabScreenshot(tabInfo?.windowId);
          }
        } catch (err) {
          initialContext += `\n(Unable to read current tab snapshot yet: ${
            err instanceof Error ? err.message : String(err)
          }. You may navigate to a URL first.)`;
        }
      } else {
        initialContext += `\nCurrent tab (${
          this.state.activeTabUrl ?? 'unknown'
        }) is a restricted or blocked page. Use \`navigate\` or \`open_tab\` to visit a regular website if needed.`;
      }

      messages.push({
        role: 'user',
        content: initialContext,
        imageDataUrl: initialImage,
      });

      const formatStepProgress = (step: number, max: number) =>
        max > 0 ? `第 ${step}/${max} 步` : `第 ${step} 步`;

      while (safety.maxSteps === 0 || this.state.stepCount < safety.maxSteps) {
        if (!this.abortController || signal?.aborted) return;

        this.state.stepCount += 1;
        this.state.streamingText = '';
        this.lastStreamEmitAt = 0;
        this.emitState();

        if (safety.showPageOverlay && this.state.activeTabId !== null) {
          void setPageOverlay(
            this.state.activeTabId,
            true,
            `AnySail 正在思考（${formatStepProgress(this.state.stepCount, safety.maxSteps)}），按 Esc 接管`
          );
        }

        const llmRes = await callLLM(provider, {
          messages: this.compactMessages(messages),
          tools: activeTools,
          signal,
          onTextDelta: (_delta, fullText) => {
            if (signal?.aborted) return;
            this.state.streamingText = fullText;
            const now = Date.now();
            if (now - this.lastStreamEmitAt >= 55) {
              this.lastStreamEmitAt = now;
              this.emitState();
            }
          },
        });

        if (signal?.aborted) return;

        this.state.streamingText = undefined;

        if (llmRes.usage) {
          this.state.tokenUsage.promptTokens += llmRes.usage.promptTokens ?? 0;
          this.state.tokenUsage.completionTokens += llmRes.usage.completionTokens ?? 0;
          this.state.tokenUsage.totalTokens += llmRes.usage.totalTokens ?? 0;
        }
        this.emitState();

        messages.push({
          role: 'assistant',
          content: llmRes.content,
          toolCalls: llmRes.toolCalls.length > 0 ? llmRes.toolCalls : undefined,
        });

        if (llmRes.content) {
          this.pushStep({
            type: 'assistant',
            content: llmRes.content,
            status: 'done',
          });
        }

        // If the model produced a final text answer with no tool calls, complete gracefully
        if (llmRes.toolCalls.length === 0) {
          this.state.status = 'completed';
          this.emitState();
          await this.cleanupRunResources();
          await this.persistCurrentSession();
          await this.logActivity({
            action: 'task_completed',
            detail: llmRes.content.slice(0, 200) || '任务已完成',
            url: this.state.activeTabUrl,
            outcome: 'ok',
          });
          return;
        }

        for (let tcIdx = 0; tcIdx < llmRes.toolCalls.length; tcIdx++) {
          const tc = llmRes.toolCalls[tcIdx];
          if (signal?.aborted) return;

          if (tc.name === 'finish_task') {
            const summary = String(tc.arguments.summary ?? '任务已完成。');
            if (!llmRes.content || llmRes.content.trim() !== summary.trim()) {
              this.pushStep({
                type: 'assistant',
                content: summary,
                status: 'done',
              });
            }
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: tc.name,
              content: JSON.stringify({ ok: true }),
            });
            this.state.status = 'completed';
            this.emitState();
            await this.cleanupRunResources();
            await this.persistCurrentSession();
            await this.logActivity({
              action: 'finish_task',
              detail: summary.slice(0, 200),
              url: this.state.activeTabUrl,
              outcome: 'ok',
            });
            return;
          }

          if (tc.name === 'ask_user') {
            const question = String(tc.arguments.question ?? '请补充更多信息以便继续：');
            const qId = uid('q');
            this.state.status = 'waiting_user';
            this.state.pendingQuestion = {
              id: qId,
              question,
              createdAt: Date.now(),
            };
            this.pushStep({
              type: 'assistant',
              content: question,
              status: 'pending',
            });
            if (this.state.activeTabId !== null) {
              await setPageOverlay(this.state.activeTabId, false);
            }

            const reply = await new Promise<string>((resolve) => {
              this.questionResolver = resolve;
            });

            if (signal?.aborted) return;

            this.state.status = 'running';
            this.emitState();

            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: tc.name,
              content: JSON.stringify({ user_reply: reply }),
            });
            continue;
          }

          // Skip slow intermediate DOM snapshots when another independent action or finish_task immediately follows in the same turn
          const nextTc = llmRes.toolCalls[tcIdx + 1];
          const deferSnapshot = Boolean(
            nextTc &&
              (nextTc.name === 'finish_task' ||
                nextTc.name === 'type_text' ||
                nextTc.name === 'select_option' ||
                nextTc.name === 'close_tab' ||
                nextTc.name === 'close_tabs' ||
                (nextTc.name === 'click_element' &&
                  (tc.name === 'type_text' || tc.name === 'select_option')))
          );

          const beforeFp = buildSnapshotFingerprint(this.latestSnapshot);
          const { resultText, screenshot, failed, errorDetail } =
            await this.executeToolWithSafety(
              tc.name,
              tc.arguments,
              safety,
              provider,
              signal,
              deferSnapshot
            );

          if (signal?.aborted) return;

          const afterFp = buildSnapshotFingerprint(this.latestSnapshot);
          const convergence = failed
            ? this.convergenceGuard.recordFailure(tc.name, errorDetail ?? resultText)
            : this.convergenceGuard.recordSuccess(
                tc.name,
                JSON.stringify(tc.arguments ?? {}),
                beforeFp,
                afterFp
              );

          const finalToolText =
            convergence.shouldWarnStrategySwitch && convergence.message
              ? `${resultText}\n\n[CONVERGENCE_WARNING] ${convergence.message}`
              : resultText;

          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: finalToolText,
          });

          if (screenshot && provider.supportsVision) {
            messages.push({
              role: 'user',
              content: 'Updated viewport screenshot after the previous action.',
              imageDataUrl: screenshot,
            });
          }

          if (convergence.shouldStop) {
            this.conversationMessages = sanitizeInterruptedMessages(
              this.conversationMessages,
              convergence.message ?? '同类操作连续失败，已自动暂停'
            );
            this.state.status = 'stopped';
            this.state.streamingText = undefined;
            this.pushStep({
              type: 'system',
              content:
                convergence.message ??
                '同类操作连续失败两次，已自动暂停以避免死循环。',
            });
            await this.cleanupRunResources();
            await this.persistCurrentSession();
            await this.logActivity({
              action: 'convergence_stopped',
              detail: convergence.message ?? `同类操作 ${tc.name} 连续失败收敛停止`,
              url: this.state.activeTabUrl,
              outcome: 'stopped',
            });
            return;
          }
        }
      }

      // Max steps reached
      this.state.status = 'stopped';
      this.state.streamingText = undefined;
      this.pushStep({
        type: 'system',
        content: `已达到最大执行步数限制（${safety.maxSteps} 步），已自动暂停。你可以调整设置中的步数上限或继续下达下一步指令。`,
      });
      await this.cleanupRunResources();
      await this.persistCurrentSession();
      await this.logActivity({
        action: 'max_steps_reached',
        detail: `达到最大步数 ${safety.maxSteps}`,
        url: this.state.activeTabUrl,
        outcome: 'stopped',
      });
    } catch (err) {
      if (signal?.aborted) return;
      const message = err instanceof Error ? err.message : String(err);
      this.state.status = 'error';
      this.state.streamingText = undefined;
      this.state.error = message;
      this.pushStep({
        type: 'error',
        content: message,
        status: 'error',
      });
      await this.cleanupRunResources();
      await this.persistCurrentSession();
      await this.logActivity({
        action: 'agent_error',
        detail: message,
        url: this.state.activeTabUrl,
        outcome: 'error',
      });
    } finally {
      this.enforceRunGuards = false;
      clearInterval(keepAliveTimer);
      const cb = this.onRunSettled;
      this.onRunSettled = null;
      if (cb) {
        try {
          cb(this.getState());
        } catch {
          // Ignore callback errors
        }
      }
    }
  }

  private async cleanupRunResources() {
    if (this.state.activeTabId !== null) {
      await setPageOverlay(this.state.activeTabId, false);
    }
    await detachAllCdp();
  }

  private compactMessages(messages: LLMMessage[]): LLMMessage[] {
    return compactConversationMessages(messages);
  }

  private async executeToolWithSafety(
    toolName: string,
    args: Record<string, unknown>,
    safety: SafetySettings,
    provider: ProviderProfile,
    signal?: AbortSignal,
    deferSnapshot = false
  ): Promise<{
    resultText: string;
    screenshot?: string;
    failed?: boolean;
    errorDetail?: string;
  }> {
    const startMs = Date.now();
    const elementId =
      typeof args.element_id === 'number' ? args.element_id : Number(args.element_id);
    const targetEl = Number.isFinite(elementId)
      ? this.latestSnapshot?.elements.find((e) => e.id === elementId)
      : undefined;

    if (toolName === 'open_tabs') {
      const urls = Array.isArray(args.urls)
        ? args.urls.map((u) => String(u ?? '').trim()).filter(Boolean)
        : [];
      const blockedUrl = urls.find((u) => isBlockedDomain(u, safety.blockedDomains));
      if (blockedUrl) {
        const blockedMsg = `安全策略已阻止访问受限域名或浏览器内部页面：${blockedUrl}`;
        this.pushStep({
          type: 'tool',
          toolName,
          toolArgs: args,
          content: blockedMsg,
          riskLevel: 'high',
          status: 'rejected',
        });
        await this.logActivity({
          action: toolName,
          detail: blockedMsg,
          url: blockedUrl,
          riskLevel: 'high',
          outcome: 'blocked',
          durationMs: Date.now() - startMs,
        });
        return { resultText: JSON.stringify({ ok: false, error: blockedMsg }) };
      }
    }

    const targetUrlToCheck =
      toolName === 'navigate' || toolName === 'open_tab'
        ? String(args.url ?? '')
        : this.state.activeTabUrl ?? '';

    const needsPageAccess = [
      'get_page_state',
      'click_element',
      'click_at',
      'type_text',
      'select_option',
      'scroll_page',
      'press_key',
      'navigate',
      'open_tab',
    ].includes(toolName);

    if (
      needsPageAccess &&
      targetUrlToCheck &&
      isBlockedDomain(targetUrlToCheck, safety.blockedDomains)
    ) {
      const blockedMsg = `安全策略已阻止访问受限域名或浏览器内部页面：${targetUrlToCheck}`;
      this.pushStep({
        type: 'tool',
        toolName,
        toolArgs: args,
        content: blockedMsg,
        riskLevel: 'high',
        status: 'rejected',
      });
      await this.logActivity({
        action: toolName,
        detail: blockedMsg,
        url: targetUrlToCheck,
        riskLevel: 'high',
        outcome: 'blocked',
        durationMs: Date.now() - startMs,
      });
      return { resultText: JSON.stringify({ ok: false, error: blockedMsg }) };
    }

    const mcpTool = isMcpToolName(toolName)
      ? this.activeMcpTools.get(toolName)
      : undefined;

    const assessment = mcpTool
      ? {
          level: mcpTool.riskLevel,
          reason:
            mcpTool.riskLevel === 'high'
              ? `即将调用可能修改本机数据的 MCP 工具 ${mcpTool.server}.${mcpTool.name}`
              : `调用只读本地 MCP 工具 ${mcpTool.server}.${mcpTool.name}`,
        }
      : assessToolRisk(toolName, args, targetEl, this.state.activeTabUrl);
    const stepItem = this.pushStep({
      type: 'tool',
      toolName,
      toolArgs: args,
      content: assessment.reason,
      riskLevel: assessment.level,
      status: 'running',
    });

    if (requiresApproval(assessment.level, safety.approvalMode)) {
      const approval: ApprovalRequest = {
        id: uid('appr'),
        toolName,
        args,
        riskLevel: assessment.level,
        reason: assessment.reason,
        targetUrl: this.state.activeTabUrl,
        targetElementSummary: summarizeElement(targetEl),
        createdAt: Date.now(),
      };
      this.state.status = 'waiting_approval';
      this.state.pendingApproval = approval;
      this.updateStep(stepItem.id, { status: 'pending' });

      if (this.state.activeTabId !== null && safety.showPageOverlay) {
        void setPageOverlay(
          this.state.activeTabId,
          true,
          'AnySail 等待你确认，请查看侧边栏'
        );
      }

      const approved = await new Promise<boolean>((resolve) => {
        this.approvalResolver = resolve;
      });

      if (signal?.aborted) {
        return { resultText: JSON.stringify({ ok: false, error: 'Aborted' }) };
      }

      this.state.status = 'running';
      this.emitState();

      if (!approved) {
        const rejectedMsg = '用户拒绝了此操作，请调整方案或向用户确认下一步。';
        this.updateStep(stepItem.id, {
          status: 'rejected',
          toolResult: rejectedMsg,
        });
        await this.logActivity({
          action: toolName,
          detail: `${assessment.reason}（用户已拒绝）`,
          url: this.state.activeTabUrl,
          riskLevel: assessment.level,
          outcome: 'rejected',
          durationMs: Date.now() - startMs,
        });
        return { resultText: JSON.stringify({ ok: false, rejected: true, message: rejectedMsg }) };
      }

      this.updateStep(stepItem.id, { status: 'approved' });
    }

    try {
      const result = mcpTool
        ? await (async () => {
            if (!this.currentSettings) {
              throw new Error('MCP 桥接配置未加载');
            }
            const res = await callBridgeMcpTool(
              this.currentSettings,
              mcpTool.server,
              mcpTool.name,
              args,
              signal
            );
            return {
              summary: `已调用 MCP 工具 ${mcpTool.server}.${mcpTool.name}`,
              payload: res.content,
              screenshot: undefined,
            };
          })()
        : await this.dispatchBrowserTool(
            toolName,
            args,
            safety,
            provider,
            assessment.level,
            deferSnapshot,
            signal
          );
      this.consecutiveToolErrors = 0;
      this.updateStep(stepItem.id, {
        status: 'done',
        toolResult: result.summary,
      });
      await this.logActivity({
        action: toolName,
        detail: result.summary,
        url: this.state.activeTabUrl,
        riskLevel: assessment.level,
        outcome: requiresApproval(assessment.level, safety.approvalMode)
          ? 'approved'
          : 'ok',
        durationMs: Date.now() - startMs,
      });
      return {
        resultText: result.payload,
        screenshot: result.screenshot,
      };
    } catch (err) {
      this.consecutiveToolErrors += 1;
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.updateStep(stepItem.id, {
        status: 'error',
        toolResult: errorMsg,
      });
      await this.logActivity({
        action: toolName,
        detail: errorMsg,
        url: this.state.activeTabUrl,
        riskLevel: assessment.level,
        outcome: 'error',
        durationMs: Date.now() - startMs,
      });
      // Auto-capture a diagnostic viewport screenshot on failure for Vision models
      let recoveryScreenshot: string | undefined;
      if (provider.supportsVision && this.state.activeTabId !== null) {
        const tab = await chrome.tabs.get(this.state.activeTabId).catch(() => null);
        recoveryScreenshot = await captureTabScreenshot(tab?.windowId);
      }
      return {
        resultText: JSON.stringify({ ok: false, error: errorMsg }),
        screenshot: recoveryScreenshot,
        failed: true,
        errorDetail: errorMsg,
      };
    }
  }

  private async dispatchBrowserTool(
    toolName: string,
    args: Record<string, unknown>,
    safety: SafetySettings,
    provider: ProviderProfile,
    _riskLevel: RiskLevel,
    deferSnapshot = false,
    signal?: AbortSignal
  ): Promise<{ summary: string; payload: string; screenshot?: string }> {
    const tabId = this.state.activeTabId;
    if (tabId === null) throw new Error('没有可操作的活动标签页');

    const refreshSnapshotIfAllowed = async (
      full = false
    ): Promise<{
      snapshotText?: string;
      screenshot?: string;
    }> => {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab?.url || isBlockedDomain(tab.url, safety.blockedDomains)) {
        return {};
      }
      this.state.activeTabUrl = tab.url;
      this.state.activeTabTitle = tab.title;
      if (safety.showPageOverlay) {
        // Non-blocking overlay update so IPC never stalls DOM extraction
        const stepLabel =
          safety.maxSteps > 0
            ? `第 ${this.state.stepCount}/${safety.maxSteps} 步`
            : `第 ${this.state.stepCount} 步`;
        void setPageOverlay(
          tabId,
          true,
          `AnySail 正在执行（${stepLabel}），按 Esc 接管`
        );
      }
      const snap = await getPageSnapshot(
        tabId,
        safety.highlightElements,
        safety.blockedDomains
      );
      this.latestSnapshot = snap;
      let screenshot: string | undefined;
      if (
        provider.supportsVision &&
        (safety.includeScreenshot ||
          shouldAutoCaptureVision(snap, this.consecutiveToolErrors))
      ) {
        screenshot = await captureTabScreenshot(tab.windowId);
      }
      return { snapshotText: formatSnapshotForLLM(snap, { full }), screenshot };
    };

    const safeRefresh = (): Promise<{
      snapshotText?: string;
      screenshot?: string;
    }> => (deferSnapshot ? Promise.resolve({}) : refreshSnapshotIfAllowed().catch(() => ({})));

    // Lazily group the active tab ONLY when AnySail actually interacts with or navigates it
    const activeInteractionTools = new Set([
      'click_element',
      'click_at',
      'type_text',
      'select_option',
      'scroll_page',
      'press_key',
      'go_back',
    ]);
    if (
      safety.useTabGroup &&
      activeInteractionTools.has(toolName) &&
      (!this.state.activeTabUrl || !isRestrictedBrowserUrl(this.state.activeTabUrl))
    ) {
      await this.groupTabsSafely([tabId], safety);
    }

    switch (toolName) {
      case 'get_page_state': {
        const full = Boolean(args.full);
        const { snapshotText, screenshot } = await refreshSnapshotIfAllowed(full);
        if (!snapshotText) throw new Error('无法读取当前页面状态');
        const iframeCount = this.latestSnapshot?.iframes?.length ?? 0;
        return {
          summary: `已读取页面（${this.latestSnapshot?.elements.length ?? 0} 个元素${
            iframeCount > 0 ? `，含 ${iframeCount} 个跨源 iframe` : ''
          }${full ? '，全量模式' : ''}）`,
          payload: snapshotText,
          screenshot,
        };
      }

      case 'click_element': {
        const elementId = Number(args.element_id);
        const targetEl = this.latestSnapshot?.elements.find((e) => e.id === elementId);
        let usedCdp = false;
        let actionMessage = `已点击元素 [${elementId}]`;

        if (
          targetEl?.frameId &&
          targetEl.frameId !== 0 &&
          targetEl.frameLocalId !== undefined
        ) {
          const subRes = await executeSubframeElementAction(
            tabId,
            targetEl.frameId,
            targetEl.frameLocalId,
            { kind: 'click' }
          );
          if (!subRes.ok) throw new Error(subRes.error ?? '点击跨源 iframe 元素失败');
          actionMessage = `已点击跨源 iframe（${targetEl.frameOrigin ?? targetEl.frameId}）中的元素 [${elementId}]`;
        } else {
          if (safety.useCdpMode) {
            const prep = await sendContentAction(tabId, {
              type: 'CS_PREPARE_ELEMENT',
              elementId,
              focus: true,
            });
            if (!prep.ok) throw new Error(prep.error);
            if (prep.point) {
              await sendContentAction(tabId, {
                type: 'CS_CURSOR_MOVE',
                x: prep.point.x,
                y: prep.point.y,
                effect: 'click',
                label: '点击',
                suppressInterruptMs: 900,
              }).catch(() => {});
              usedCdp = await cdpClickAt(tabId, prep.point.x, prep.point.y);
              if (usedCdp) {
                actionMessage = `已通过原生 CDP 点击元素 [${elementId}] (${prep.point.x}, ${prep.point.y})`;
              }
            }
          }

          if (!usedCdp) {
            const res = await sendContentAction(tabId, { type: 'CS_CLICK', elementId });
            if (!res.ok) throw new Error(res.error);
            actionMessage = res.message ?? actionMessage;
          }
        }

        await waitForActionSettle(tabId, this.state.activeTabUrl, 6000, 90);
        const { snapshotText, screenshot } = await safeRefresh();
        return {
          summary: actionMessage,
          payload: snapshotText
            ? `${actionMessage}\n\nUpdated Page State:\n${snapshotText}`
            : JSON.stringify({ ok: true, message: actionMessage }),
          screenshot,
        };
      }

      case 'click_at': {
        const x = Number(args.x);
        const y = Number(args.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error('click_at 需要有效的数字坐标 (x, y)');
        }
        await sendContentAction(tabId, {
          type: 'CS_CURSOR_MOVE',
          x,
          y,
          effect: 'click',
          label: '点击',
          suppressInterruptMs: 900,
        }).catch(() => {});
        const ok = await cdpClickAt(tabId, x, y);
        if (!ok) {
          throw new Error(
            '坐标点击需要启用「精准 CDP 原生键鼠模式」并授予 debugger 权限（可在设置页开启）'
          );
        }
        await waitForActionSettle(tabId, this.state.activeTabUrl, 6000, 90);
        const { snapshotText, screenshot } = await safeRefresh();
        const msg = `已在坐标 (${Math.round(x)}, ${Math.round(y)}) 执行原生点击`;
        return {
          summary: msg,
          payload: snapshotText ? `${msg}\n\nUpdated Page State:\n${snapshotText}` : msg,
          screenshot,
        };
      }

      case 'type_text': {
        const elementId = Number(args.element_id);
        const text = String(args.text ?? '');
        const clearFirst = args.clear_first !== false;
        const pressEnter = Boolean(args.press_enter);
        const targetEl = this.latestSnapshot?.elements.find((e) => e.id === elementId);
        let usedCdp = false;
        let actionMessage = `已向元素 [${elementId}] 输入内容${pressEnter ? '并回车' : ''}`;

        if (
          targetEl?.frameId &&
          targetEl.frameId !== 0 &&
          targetEl.frameLocalId !== undefined
        ) {
          const subRes = await executeSubframeElementAction(
            tabId,
            targetEl.frameId,
            targetEl.frameLocalId,
            { kind: 'type', text, clearFirst, pressEnter }
          );
          if (!subRes.ok) throw new Error(subRes.error ?? '向跨源 iframe 输入失败');
          actionMessage = `已向跨源 iframe（${targetEl.frameOrigin ?? targetEl.frameId}）中的元素 [${elementId}] 输入内容`;
        } else {
          if (safety.useCdpMode) {
            const prep = await sendContentAction(tabId, {
              type: 'CS_PREPARE_ELEMENT',
              elementId,
              focus: true,
              clearValue: clearFirst,
            });
            if (!prep.ok) throw new Error(prep.error);
            if (prep.point) {
              await sendContentAction(tabId, {
                type: 'CS_CURSOR_MOVE',
                x: prep.point.x,
                y: prep.point.y,
                effect: 'type',
                label: '输入',
                suppressInterruptMs: 900,
              }).catch(() => {});
              await cdpClickAt(tabId, prep.point.x, prep.point.y);
              usedCdp = await cdpInsertText(tabId, text, pressEnter);
              if (usedCdp) {
                actionMessage = `已通过原生 CDP 向元素 [${elementId}] 输入内容${pressEnter ? '并回车' : ''}`;
              }
            }
          }

          if (!usedCdp) {
            const res = await sendContentAction(tabId, {
              type: 'CS_TYPE',
              elementId,
              text,
              clearFirst,
              pressEnter,
            });
            if (!res.ok) throw new Error(res.error);
          }
        }

        if (pressEnter) {
          await waitForActionSettle(tabId, this.state.activeTabUrl, 8000, 140);
        }
        const { snapshotText, screenshot } = await safeRefresh();
        return {
          summary: actionMessage,
          payload: snapshotText
            ? `${actionMessage}\n\nUpdated Page State:\n${snapshotText}`
            : JSON.stringify({ ok: true, message: actionMessage }),
          screenshot,
        };
      }

      case 'select_option': {
        const elementId = Number(args.element_id);
        const value = String(args.value ?? '');
        const targetEl = this.latestSnapshot?.elements.find((e) => e.id === elementId);
        if (
          targetEl?.frameId &&
          targetEl.frameId !== 0 &&
          targetEl.frameLocalId !== undefined
        ) {
          const subRes = await executeSubframeElementAction(
            tabId,
            targetEl.frameId,
            targetEl.frameLocalId,
            { kind: 'select', value }
          );
          if (!subRes.ok) throw new Error(subRes.error ?? '跨源 iframe 选择失败');
          return {
            summary: subRes.message ?? `已在跨源 iframe 中选择 ${value}`,
            payload: JSON.stringify(subRes),
          };
        }
        const res = await sendContentAction(tabId, {
          type: 'CS_SELECT',
          elementId,
          value,
        });
        if (!res.ok) throw new Error(res.error);
        return {
          summary: res.message ?? `已选择选项 ${value}`,
          payload: JSON.stringify(res),
        };
      }

      case 'scroll_page': {
        const direction = (args.direction as 'up' | 'down' | 'top' | 'bottom') ?? 'down';
        const amount = typeof args.amount === 'number' ? args.amount : undefined;
        const elementId =
          args.element_id !== undefined && Number.isFinite(Number(args.element_id))
            ? Number(args.element_id)
            : undefined;
        let usedCdpWheel = false;
        let scrollMessage = `已滚动页面 (${direction})`;

        if (safety.useCdpMode && (direction === 'up' || direction === 'down')) {
          const prep = await sendContentAction(tabId, {
            type: 'CS_PREPARE_SCROLL',
            direction,
            elementId,
          });
          if (prep.ok && prep.point) {
            const delta = amount ?? Math.round((this.latestSnapshot?.viewportHeight ?? 760) * 0.78);
            const deltaY = direction === 'up' ? -delta : delta;
            await sendContentAction(tabId, {
              type: 'CS_CURSOR_MOVE',
              x: prep.point.x,
              y: prep.point.y,
              effect: direction === 'up' ? 'scroll_up' : 'scroll_down',
              label: direction === 'up' ? '↑ 向上滚动' : '↓ 向下滚动',
              suppressInterruptMs: 700,
            }).catch(() => {});
            usedCdpWheel = await cdpScrollWheel(
              tabId,
              prep.point.x,
              prep.point.y,
              0,
              deltaY
            );
            if (usedCdpWheel) {
              await new Promise((r) => setTimeout(r, 150));
              scrollMessage = `已通过原生滚轮滚动${prep.targetLabel ? `「${prep.targetLabel}」` : '页面'} (${direction}, ${Math.abs(delta)}px)`;
            }
          }
        }

        if (!usedCdpWheel) {
          const res = await sendContentAction(tabId, {
            type: 'CS_SCROLL',
            direction,
            amount,
            elementId,
          });
          if (!res.ok) throw new Error(res.error);
          scrollMessage = res.message ?? scrollMessage;
        }

        const { snapshotText, screenshot } = await safeRefresh();
        return {
          summary: scrollMessage,
          payload: snapshotText
            ? `${scrollMessage}\n\nUpdated Page State:\n${snapshotText}`
            : JSON.stringify({ ok: true, message: scrollMessage }),
          screenshot,
        };
      }

      case 'press_key': {
        const key = String(args.key ?? 'Enter');
        let usedCdp = false;
        if (safety.useCdpMode) {
          usedCdp = await cdpPressKey(tabId, key);
        }
        if (!usedCdp) {
          const res = await sendContentAction(tabId, { type: 'CS_PRESS_KEY', key });
          if (!res.ok) throw new Error(res.error);
        }
        await waitForActionSettle(tabId, this.state.activeTabUrl, 5000, 80);
        return {
          summary: usedCdp ? `已通过原生 CDP 按键 ${key}` : `已按键 ${key}`,
          payload: JSON.stringify({ ok: true, key }),
        };
      }

      case 'navigate': {
        const url = String(args.url ?? '').trim();
        if (!/^https?:\/\//i.test(url)) {
          throw new Error('URL 必须以 http:// 或 https:// 开头');
        }
        await chrome.tabs.update(tabId, { url });
        await waitForTabLoad(tabId, 10_000);
        await new Promise((r) => setTimeout(r, 80));
        await this.groupTabsSafely([tabId], safety);
        const { snapshotText, screenshot } = await refreshSnapshotIfAllowed();
        return {
          summary: `已跳转至 ${url}`,
          payload: snapshotText ?? `Navigated to ${url}`,
          screenshot,
        };
      }

      case 'go_back': {
        await chrome.tabs.goBack(tabId);
        await waitForTabLoad(tabId, 8000);
        await new Promise((r) => setTimeout(r, 80));
        const { snapshotText, screenshot } = await safeRefresh();
        return {
          summary: '已返回上一页',
          payload: snapshotText ?? 'Went back',
          screenshot,
        };
      }

      case 'open_tab': {
        const url = String(args.url ?? '').trim();
        if (!/^https?:\/\//i.test(url)) {
          throw new Error('URL 必须以 http:// 或 https:// 开头');
        }
        if (this.enforceRunGuards) {
          const check = this.convergenceGuard.checkCanOpenTabs([url]);
          if (!check.ok) throw new Error(check.error);
        }
        void setPageOverlay(tabId, false);
        void detachCdp(tabId);
        const newTab = await chrome.tabs.create({ url, active: true });
        if (newTab.id === undefined) throw new Error('创建新标签页失败');
        if (this.enforceRunGuards) {
          this.convergenceGuard.recordTabsOpened([url]);
        }
        this.state.activeTabId = newTab.id;
        this.state.activeTabUrl = url;
        await this.groupTabsSafely([newTab.id], safety);
        await waitForTabLoad(newTab.id, 10_000);
        await new Promise((r) => setTimeout(r, 80));
        const snap = await getPageSnapshot(
          newTab.id,
          safety.highlightElements,
          safety.blockedDomains
        );
        this.latestSnapshot = snap;
        this.state.activeTabUrl = snap.url;
        this.state.activeTabTitle = snap.title;
        if (safety.showPageOverlay) {
          void setPageOverlay(
            newTab.id,
            true,
            'AnySail 正在操作新标签页，按 Esc 接管'
          );
        }
        return {
          summary: `已在新标签页打开 ${url}`,
          payload: `[tab_id=${newTab.id}]\n${formatSnapshotForLLM(snap)}`,
        };
      }

      case 'open_tabs': {
        const rawUrls = Array.isArray(args.urls)
          ? args.urls.map((u) => String(u ?? '').trim()).filter(Boolean)
          : [];
        if (rawUrls.length === 0) {
          throw new Error('open_tabs 需要至少 1 个有效 URL');
        }
        const urls = rawUrls.slice(0, 6);
        for (const u of urls) {
          if (!/^https?:\/\//i.test(u)) {
            throw new Error(`URL 必须以 http:// 或 https:// 开头：${u}`);
          }
        }
        if (this.enforceRunGuards) {
          const check = this.convergenceGuard.checkCanOpenTabs(urls);
          if (!check.ok) throw new Error(check.error);
        }
        const readAll = args.read_all !== false;

        void setPageOverlay(tabId, false);
        void detachCdp(tabId);

        // 1. Open all tabs concurrently, with subtle per-hostname micro-stagger (260–440ms)
        // so same-domain bursts don't trigger WAF / 429 anti-bot rate limits.
        const staggerDelays = computeSameDomainStaggerDelays(urls);
        const createdTabs = await Promise.all(
          urls.map(async (url, idx) => {
            const delay = staggerDelays[idx] ?? 0;
            if (delay > 0) {
              await new Promise((r) => setTimeout(r, delay));
            }
            return chrome.tabs.create({ url, active: idx === urls.length - 1 });
          })
        );
        const createdIds = createdTabs
          .map((t) => t.id)
          .filter((id): id is number => id !== undefined);
        if (createdIds.length === 0) {
          throw new Error('批量创建新标签页失败');
        }
        if (this.enforceRunGuards) {
          this.convergenceGuard.recordTabsOpened(urls.slice(0, createdIds.length));
        }

        const lastTabId = createdIds[createdIds.length - 1];
        this.state.activeTabId = lastTabId;
        this.state.activeTabUrl = urls[urls.length - 1];

        // 2. Group all newly created tabs in ONE call & wait for ALL page loads in parallel
        await Promise.all([
          this.groupTabsSafely(createdIds, safety),
          Promise.all(createdIds.map((id) => waitForTabLoad(id, 10_000))),
        ]);
        await new Promise((r) => setTimeout(r, 80));

        if (!readAll) {
          const infos = await Promise.all(
            createdIds.map((id) => chrome.tabs.get(id).catch(() => null))
          );
          const list = infos
            .filter((t): t is chrome.tabs.Tab => t !== null)
            .map((t) => ({ tab_id: t.id, title: t.title ?? '', url: t.url ?? '' }));
          return {
            summary: `已并行打开 ${createdIds.length} 个标签页`,
            payload: JSON.stringify(list, null, 2),
          };
        }

        // 3. Extract ALL page snapshots concurrently!
        const perTabTextBudget = createdIds.length >= 3 ? 5200 : 7500;
        const perTabElemBudget = createdIds.length >= 3 ? 35 : 60;
        const results = await Promise.all(
          createdIds.map(async (id, idx) => {
            try {
              const snap = await getPageSnapshot(
                id,
                idx === createdIds.length - 1 && safety.highlightElements,
                safety.blockedDomains
              );
              return { id, snap, error: null as string | null };
            } catch (err) {
              const info = await chrome.tabs.get(id).catch(() => null);
              return {
                id,
                snap: null,
                url: info?.url ?? urls[idx],
                title: info?.title ?? '',
                error: err instanceof Error ? err.message : String(err),
              };
            }
          })
        );

        const lastRes = results[results.length - 1];
        if (lastRes?.snap) {
          this.latestSnapshot = lastRes.snap;
          this.state.activeTabUrl = lastRes.snap.url;
          this.state.activeTabTitle = lastRes.snap.title;
        }
        if (safety.showPageOverlay) {
          void setPageOverlay(
            lastTabId,
            true,
            `AnySail 已并行读取 ${createdIds.length} 个页面，按 Esc 接管`
          );
        }

        const sections = results.map((r, i) => {
          if (r.snap) {
            return `=== TAB #${i + 1} (tab_id=${r.id}) ===\n${formatSnapshotForLLM(r.snap, {
              maxElements: perTabElemBudget,
              maxTextChars: perTabTextBudget,
            })}`;
          }
          return `=== TAB #${i + 1} (tab_id=${r.id}) ===\nURL: ${r.url ?? ''}\nError: ${r.error}`;
        });

        return {
          summary: `已并行打开并读取 ${createdIds.length} 个标签页`,
          payload: sections.join('\n\n'),
        };
      }

      case 'read_tabs': {
        const rawIds = Array.isArray(args.tab_ids)
          ? args.tab_ids.map((n) => Number(n)).filter((n) => Number.isFinite(n))
          : [];
        if (rawIds.length === 0) {
          throw new Error('read_tabs 需要至少 1 个有效的 tab_id');
        }
        const ids = Array.from(new Set(rawIds)).slice(0, 8);
        const perTabTextBudget = ids.length >= 3 ? 5200 : 7500;
        const perTabElemBudget = ids.length >= 3 ? 35 : 60;

        const results = await Promise.all(
          ids.map(async (id) => {
            const tab = await chrome.tabs.get(id).catch(() => null);
            if (!tab) return { id, snap: null, error: '标签页不存在' };
            if (tab.url && isBlockedDomain(tab.url, safety.blockedDomains)) {
              return { id, snap: null, error: `受限域名已拦截：${tab.url}` };
            }
            try {
              const snap = await getPageSnapshot(id, false, safety.blockedDomains);
              return { id, snap, error: null as string | null };
            } catch (err) {
              return {
                id,
                snap: null,
                error: err instanceof Error ? err.message : String(err),
              };
            }
          })
        );

        const sections = results.map((r, i) =>
          r.snap
            ? `=== TAB #${i + 1} (tab_id=${r.id}) ===\n${formatSnapshotForLLM(r.snap, {
                maxElements: perTabElemBudget,
                maxTextChars: perTabTextBudget,
              })}`
            : `=== TAB #${i + 1} (tab_id=${r.id}) ===\nError: ${r.error}`
        );

        return {
          summary: `已并行读取 ${ids.length} 个标签页`,
          payload: sections.join('\n\n'),
        };
      }

      case 'close_tabs': {
        const rawIds = Array.isArray(args.tab_ids)
          ? args.tab_ids.map((n) => Number(n)).filter((n) => Number.isFinite(n))
          : [];
        if (rawIds.length === 0) {
          throw new Error('close_tabs 需要至少 1 个有效的 tab_id');
        }
        const windowTabs = await chrome.tabs.query({ currentWindow: true });
        const windowTabMap = new Map(windowTabs.map((t) => [t.id, t]));
        const toClose = Array.from(new Set(rawIds)).filter((id) => windowTabMap.has(id));
        if (toClose.length === 0) {
          return {
            summary: '未找到需要关闭的标签页',
            payload: JSON.stringify({ ok: true, closed_tab_ids: [] }),
          };
        }
        if (toClose.length >= windowTabs.length) {
          // Always preserve at least 1 tab in the window
          toClose.pop();
        }
        for (const id of toClose) {
          this.closingTabIds.add(id);
          void setPageOverlay(id, false);
          void detachCdp(id);
        }
        try {
          await chrome.tabs.remove(toClose);
        } finally {
          setTimeout(() => {
            for (const id of toClose) this.closingTabIds.delete(id);
          }, 1500);
        }

        const remaining = await chrome.tabs.query({ currentWindow: true });
        const nextTab =
          remaining.find(
            (t) =>
              this.state.tabGroupId !== null && t.groupId === this.state.tabGroupId
          ) ??
          remaining.find((t) => t.active) ??
          remaining[0];

        if (nextTab?.id !== undefined) {
          if (!nextTab.active) {
            await chrome.tabs.update(nextTab.id, { active: true });
          }
          this.state.activeTabId = nextTab.id;
          this.state.activeTabUrl = nextTab.url;
          this.state.activeTabTitle = nextTab.title;
          const { snapshotText, screenshot } = await safeRefresh();
          return {
            summary: `已批量关闭 ${toClose.length} 个标签页`,
            payload: snapshotText
              ? `Closed ${toClose.length} tabs (${toClose.join(', ')}). Active tab is now "${nextTab.title ?? ''}" (${nextTab.url ?? ''}).\n\nUpdated Page State:\n${snapshotText}`
              : JSON.stringify({
                  ok: true,
                  closed_tab_ids: toClose,
                  active_tab_id: nextTab.id,
                }),
            screenshot,
          };
        }

        return {
          summary: `已批量关闭 ${toClose.length} 个标签页`,
          payload: JSON.stringify({ ok: true, closed_tab_ids: toClose }),
        };
      }

      case 'list_tabs': {
        const tabs = await chrome.tabs.query({ currentWindow: true });
        const list = tabs.map((t) => ({
          tab_id: t.id,
          active: t.active,
          in_anysail_group:
            this.state.tabGroupId !== null && t.groupId === this.state.tabGroupId,
          title: t.title ?? '',
          url: t.url ?? '',
        }));
        return {
          summary: `已列出当前窗口 ${list.length} 个标签页`,
          payload: JSON.stringify(list, null, 2),
        };
      }

      case 'switch_tab': {
        const targetTabId = Number(args.tab_id);
        const targetTab = await chrome.tabs.get(targetTabId);
        if (
          targetTab.url &&
          isBlockedDomain(targetTab.url, safety.blockedDomains)
        ) {
          throw new Error(`目标标签页属于受限域名：${targetTab.url}`);
        }
        void setPageOverlay(tabId, false);
        void detachCdp(tabId);
        await chrome.tabs.update(targetTabId, { active: true });
        this.state.activeTabId = targetTabId;
        this.state.activeTabUrl = targetTab.url;
        this.state.activeTabTitle = targetTab.title;
        // Switching to inspect a tab does not hijack an unrelated tab into the AnySail group;
        // it will join the group only if AnySail actually interacts with it.
        const snap = await getPageSnapshot(
          targetTabId,
          safety.highlightElements,
          safety.blockedDomains
        );
        this.latestSnapshot = snap;
        return {
          summary: `已切换至标签页「${targetTab.title ?? targetTabId}」`,
          payload: formatSnapshotForLLM(snap),
        };
      }

      case 'close_tab': {
        const targetTabId =
          args.tab_id !== undefined && Number.isFinite(Number(args.tab_id))
            ? Number(args.tab_id)
            : tabId;
        const windowTabs = await chrome.tabs.query({ currentWindow: true });
        if (windowTabs.length <= 1) {
          throw new Error('当前窗口仅剩最后一个标签页，无法关闭');
        }
        const closingTab = windowTabs.find((t) => t.id === targetTabId);
        this.closingTabIds.add(targetTabId);
        void setPageOverlay(targetTabId, false);
        void detachCdp(targetTabId);
        try {
          await chrome.tabs.remove(targetTabId);
        } finally {
          setTimeout(() => this.closingTabIds.delete(targetTabId), 1500);
        }

        // Pick the best remaining tab (prefer another tab in AnySail group, then active tab)
        const remaining = await chrome.tabs.query({ currentWindow: true });
        const nextTab =
          remaining.find(
            (t) =>
              this.state.tabGroupId !== null && t.groupId === this.state.tabGroupId
          ) ??
          remaining.find((t) => t.active) ??
          remaining[0];

        if (nextTab?.id !== undefined) {
          await chrome.tabs.update(nextTab.id, { active: true });
          this.state.activeTabId = nextTab.id;
          this.state.activeTabUrl = nextTab.url;
          this.state.activeTabTitle = nextTab.title;
          const { snapshotText, screenshot } = await safeRefresh();
          return {
            summary: `已关闭标签页「${closingTab?.title ?? targetTabId}」并切换至「${nextTab.title ?? nextTab.id}」`,
            payload: snapshotText
              ? `Closed tab ${targetTabId}. Active tab is now "${nextTab.title ?? ''}" (${nextTab.url ?? ''}).\n\nUpdated Page State:\n${snapshotText}`
              : `Closed tab ${targetTabId}.`,
            screenshot,
          };
        }

        return {
          summary: `已关闭标签页 ${targetTabId}`,
          payload: JSON.stringify({ ok: true, closed_tab_id: targetTabId }),
        };
      }

      case 'wait': {
        const ms = Math.min(5000, Math.max(300, Number(args.ms ?? 1000)));
        await new Promise((r) => setTimeout(r, ms));
        return {
          summary: `已等待 ${ms}ms`,
          payload: JSON.stringify({ ok: true, waited_ms: ms }),
        };
      }

      case 'eval_extract': {
        const latestSettings = this.currentSettings ?? (await loadSettings());
        const targetTabId =
          args.tab_id !== undefined && Number.isFinite(Number(args.tab_id))
            ? Number(args.tab_id)
            : tabId;
        const extracted = await executePageExtraction(
          {
            tabId: targetTabId,
            script: typeof args.script === 'string' ? args.script : undefined,
            schema:
              args.schema && typeof args.schema === 'object'
                ? (args.schema as ExtractSchema)
                : undefined,
            maxBytes:
              typeof args.max_bytes === 'number' ? args.max_bytes : undefined,
            timeoutMs:
              typeof args.timeout_ms === 'number' ? args.timeout_ms : undefined,
          },
          latestSettings
        );
        return {
          summary: `已结构化提取（${extracted.mode}, ${extracted.bytes}B${extracted.truncated ? ', 已截断' : ''}）`,
          payload: JSON.stringify(extracted, null, 2),
        };
      }

      case 'screenshot': {
        const targetTabId =
          args.tab_id !== undefined && Number.isFinite(Number(args.tab_id))
            ? Number(args.tab_id)
            : tabId;
        const tab = await chrome.tabs.get(targetTabId).catch(() => null);
        if (!tab || tab.windowId === undefined) {
          throw new Error('找不到要截屏的目标标签页');
        }
        if (tab.url && isBlockedDomain(tab.url, safety.blockedDomains)) {
          throw new Error(`安全策略已阻止在受限页面截屏：${tab.url}`);
        }
        if (!tab.active) {
          await chrome.tabs.update(targetTabId, { active: true });
          await new Promise((r) => setTimeout(r, 120));
        }
        const quality = Math.min(90, Math.max(30, Math.round(Number(args.quality ?? 65))));
        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
          format: 'jpeg',
          quality,
        });
        const prefix = 'data:image/jpeg;base64,';
        const dataBase64 = dataUrl.startsWith(prefix) ? dataUrl.slice(prefix.length) : dataUrl;
        const approxBytes = Math.round((dataBase64.length * 3) / 4);
        return {
          summary: `已截取当前视口截图（JPEG ${Math.round(approxBytes / 1024)} KB）`,
          payload: JSON.stringify({
            ok: true,
            kind: 'screenshot',
            mimeType: 'image/jpeg',
            dataBase64,
            bytes: approxBytes,
            url: tab.url ?? '',
            title: tab.title ?? '',
          }),
          screenshot: dataUrl,
        };
      }

      case 'capture_network': {
        const latestSettings = this.currentSettings ?? (await loadSettings());
        if (!latestSettings.scriptExecution.enabled) {
          throw new Error(
            '按需网络捕获复用「页面结构化脚本提取」白名单策略，请先在设置页开启并添加允许域名。'
          );
        }
        const targetTabId =
          args.tab_id !== undefined && Number.isFinite(Number(args.tab_id))
            ? Number(args.tab_id)
            : tabId;
        const tab = await chrome.tabs.get(targetTabId).catch(() => null);
        const navUrl = typeof args.navigate_url === 'string' ? args.navigate_url.trim() : undefined;
        const checkUrl = navUrl || tab?.url || '';
        const domainCheck = isDomainAllowedForScript(
          checkUrl,
          latestSettings.scriptExecution.allowedDomains,
          latestSettings.safety.blockedDomains
        );
        if (!domainCheck.allowed) {
          throw new Error(domainCheck.reason);
        }
        const urlPattern = String(args.url_pattern ?? '').trim();
        const timeoutMs =
          typeof args.timeout_ms === 'number' ? args.timeout_ms : 8000;
        const captured = await cdpCaptureNetworkResponse(targetTabId, {
          urlPattern,
          navigateUrl: navUrl,
          timeoutMs,
          signal,
        });
        const maxBytes = normalizeScriptMaxBytes(
          typeof args.max_bytes === 'number'
            ? Math.min(args.max_bytes, latestSettings.scriptExecution.maxResultBytes)
            : latestSettings.scriptExecution.maxResultBytes,
          latestSettings.scriptExecution.maxResultBytes
        );
        const sanitized = sanitizeExtractedResult(captured.body, maxBytes);
        return {
          summary: `已按需捕获接口响应（HTTP ${captured.status}, ${sanitized.bytes}B）`,
          payload: JSON.stringify(
            {
              ok: true,
              url: captured.url,
              status: captured.status,
              mimeType: captured.mimeType,
              matchedDomain: domainCheck.matchedDomain,
              data: sanitized.data,
              truncated: sanitized.truncated,
              bytes: sanitized.bytes,
              maxBytes: sanitized.maxBytes,
              redactedCount: sanitized.redactedCount,
            },
            null,
            2
          ),
        };
      }

      case 'run_batch': {
        const latestSettings = this.currentSettings ?? (await loadSettings());
        const steps = Array.isArray(args.steps)
          ? (args.steps as BatchStep[])
          : [];
        const stopOnError = args.stop_on_error !== false;
        const jitterMs =
          typeof args.jitter_ms === 'number' || Array.isArray(args.jitter_ms)
            ? (args.jitter_ms as BatchJitterSpec)
            : undefined;
        const batchRes = await runDeterministicBatch(
          steps,
          {
            initialTabId: tabId,
            tabGroupId: this.state.tabGroupId,
            settings: latestSettings,
            signal,
            onActiveTabChanged: (nextTabId, url, title) => {
              this.state.activeTabId = nextTabId;
              if (url) this.state.activeTabUrl = url;
              if (title) this.state.activeTabTitle = title;
            },
            onTabGroupChanged: (groupId) => {
              this.state.tabGroupId = groupId;
              if (groupId !== null && this.state.activeTabId !== null) {
                this.groupedTabIds.add(this.state.activeTabId);
              }
            },
            onBeforeCloseTab: (closingId) => {
              this.closingTabIds.add(closingId);
              this.groupedTabIds.delete(closingId);
              setTimeout(() => this.closingTabIds.delete(closingId), 1500);
            },
            onSnapshotUpdated: (snap) => {
              this.latestSnapshot = snap;
              this.state.activeTabUrl = snap.url;
              this.state.activeTabTitle = snap.title;
            },
          },
          stopOnError,
          jitterMs
        );
        const okCount = batchRes.steps.filter((s) => s.status === 'ok').length;
        const skippedCount = batchRes.steps.filter((s) => s.status === 'skipped').length;
        return {
          summary: batchRes.ok
            ? `批量序列执行完成（成功 ${okCount} 步${skippedCount > 0 ? `，跳过 ${skippedCount} 步` : ''}，耗时 ${batchRes.totalDurationMs}ms）`
            : `批量序列在第 ${(batchRes.stoppedAtStep ?? 0) + 1} 步停止：${batchRes.error ?? '执行失败'}`,
          payload: JSON.stringify(batchRes, null, 2),
        };
      }

      default:
        throw new Error(`未知工具：${toolName}`);
    }
  }
}
