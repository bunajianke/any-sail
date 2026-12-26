import {
  cdpClickAt,
  cdpInsertText,
  cdpPressKey,
  detachAllCdp,
  detachCdp,
} from '@/core/browser/cdp';
import {
  captureTabScreenshot,
  computeSameDomainStaggerDelays,
  ensureTabInAgentGroup,
  ensureTabsInAgentGroup,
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
  private closingTabIds = new Set<number>();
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

  handleTabGroupChanged(tabId: number, newGroupId: number) {
    if (!this.isBusy()) return;
    if (this.closingTabIds.has(tabId)) return;
    if (
      this.state.activeTabId === tabId &&
      this.state.tabGroupId !== null &&
      newGroupId !== this.state.tabGroupId
    ) {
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
    this.activeMcpTools.clear();

    if (forceNewSession) {
      this.conversationMessages = [];
      this.sessionCreatedAt = Date.now();
      this.sessionTitle = trimmedGoal.slice(0, 36);
      this.state = createInitialState();
    } else if (this.state.steps.length === 0) {
      this.sessionCreatedAt = Date.now();
      this.sessionTitle = trimmedGoal.slice(0, 36);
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
      if (
        settings.safety.useTabGroup &&
        this.state.activeTabId !== null &&
        this.state.activeTabUrl &&
        !isRestrictedBrowserUrl(this.state.activeTabUrl)
      ) {
        this.state.tabGroupId = await ensureTabInAgentGroup(
          this.state.activeTabId,
          this.state.tabGroupId
        );
      }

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
    systemPromptExtra: string
  ) {
    const signal = this.abortController?.signal;
    const systemPrompt = buildSystemPrompt(systemPromptExtra);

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
      // Group active tab if enabled and not restricted
      if (
        safety.useTabGroup &&
        this.state.activeTabId !== null &&
        this.state.activeTabUrl &&
        !isRestrictedBrowserUrl(this.state.activeTabUrl)
      ) {
        this.state.tabGroupId = await ensureTabInAgentGroup(
          this.state.activeTabId,
          this.state.tabGroupId
        );
        this.emitState();
      }

      // Initial context snapshot for this turn
      let initialContext = `User Goal: ${this.state.goal}\n`;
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
            safety.highlightElements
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

          const { resultText, screenshot } = await this.executeToolWithSafety(
            tc.name,
            tc.arguments,
            safety,
            provider,
            signal,
            deferSnapshot
          );

          if (signal?.aborted) return;

          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            toolName: tc.name,
            content: resultText,
          });

          if (screenshot && provider.supportsVision) {
            messages.push({
              role: 'user',
              content: 'Updated viewport screenshot after the previous action.',
              imageDataUrl: screenshot,
            });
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
  ): Promise<{ resultText: string; screenshot?: string }> {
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
            deferSnapshot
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
      };
    }
  }

  private async dispatchBrowserTool(
    toolName: string,
    args: Record<string, unknown>,
    safety: SafetySettings,
    provider: ProviderProfile,
    _riskLevel: RiskLevel,
    deferSnapshot = false
  ): Promise<{ summary: string; payload: string; screenshot?: string }> {
    const tabId = this.state.activeTabId;
    if (tabId === null) throw new Error('没有可操作的活动标签页');

    const refreshSnapshotIfAllowed = async (): Promise<{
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
      const snap = await getPageSnapshot(tabId, safety.highlightElements);
      this.latestSnapshot = snap;
      let screenshot: string | undefined;
      if (
        provider.supportsVision &&
        (safety.includeScreenshot ||
          shouldAutoCaptureVision(snap, this.consecutiveToolErrors))
      ) {
        screenshot = await captureTabScreenshot(tab.windowId);
      }
      return { snapshotText: formatSnapshotForLLM(snap), screenshot };
    };

    const safeRefresh = (): Promise<{
      snapshotText?: string;
      screenshot?: string;
    }> => (deferSnapshot ? Promise.resolve({}) : refreshSnapshotIfAllowed().catch(() => ({})));

    switch (toolName) {
      case 'get_page_state': {
        const { snapshotText, screenshot } = await refreshSnapshotIfAllowed();
        if (!snapshotText) throw new Error('无法读取当前页面状态');
        return {
          summary: `已读取页面（${this.latestSnapshot?.elements.length ?? 0} 个可交互元素）`,
          payload: snapshotText,
          screenshot,
        };
      }

      case 'click_element': {
        const elementId = Number(args.element_id);
        let usedCdp = false;
        let actionMessage = `已点击元素 [${elementId}]`;

        if (safety.useCdpMode) {
          const prep = await sendContentAction(tabId, {
            type: 'CS_PREPARE_ELEMENT',
            elementId,
            focus: true,
          });
          if (!prep.ok) throw new Error(prep.error);
          if (prep.point) {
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
        let usedCdp = false;
        let actionMessage = `已向元素 [${elementId}] 输入内容${pressEnter ? '并回车' : ''}`;

        if (safety.useCdpMode) {
          const prep = await sendContentAction(tabId, {
            type: 'CS_PREPARE_ELEMENT',
            elementId,
            focus: true,
            clearValue: clearFirst,
          });
          if (!prep.ok) throw new Error(prep.error);
          if (prep.point) {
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
        const res = await sendContentAction(tabId, {
          type: 'CS_SCROLL',
          direction,
          amount,
        });
        if (!res.ok) throw new Error(res.error);
        const { snapshotText, screenshot } = await safeRefresh();
        return {
          summary: res.message ?? `已滚动页面 (${direction})`,
          payload: snapshotText
            ? `${res.message}\n\nUpdated Page State:\n${snapshotText}`
            : JSON.stringify(res),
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
        if (safety.useTabGroup) {
          this.state.tabGroupId = await ensureTabInAgentGroup(tabId, this.state.tabGroupId);
        }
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
        void setPageOverlay(tabId, false);
        void detachCdp(tabId);
        const newTab = await chrome.tabs.create({ url, active: true });
        if (newTab.id === undefined) throw new Error('创建新标签页失败');
        this.state.activeTabId = newTab.id;
        this.state.activeTabUrl = url;
        if (safety.useTabGroup) {
          this.state.tabGroupId = await ensureTabInAgentGroup(
            newTab.id,
            this.state.tabGroupId
          );
        }
        await waitForTabLoad(newTab.id, 10_000);
        await new Promise((r) => setTimeout(r, 80));
        const snap = await getPageSnapshot(newTab.id, safety.highlightElements);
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

        const lastTabId = createdIds[createdIds.length - 1];
        this.state.activeTabId = lastTabId;
        this.state.activeTabUrl = urls[urls.length - 1];

        // 2. Group all tabs in ONE single API call & wait for ALL page loads in parallel
        const [groupId] = await Promise.all([
          safety.useTabGroup
            ? ensureTabsInAgentGroup(createdIds, this.state.tabGroupId)
            : Promise.resolve(this.state.tabGroupId),
          Promise.all(createdIds.map((id) => waitForTabLoad(id, 10_000))),
        ]);
        this.state.tabGroupId = groupId;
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
                idx === createdIds.length - 1 && safety.highlightElements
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
              const snap = await getPageSnapshot(id, false);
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
        const [groupId, snap] = await Promise.all([
          safety.useTabGroup
            ? ensureTabInAgentGroup(targetTabId, this.state.tabGroupId)
            : Promise.resolve(this.state.tabGroupId),
          getPageSnapshot(targetTabId, safety.highlightElements),
        ]);
        this.state.tabGroupId = groupId;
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

      default:
        throw new Error(`未知工具：${toolName}`);
    }
  }
}
