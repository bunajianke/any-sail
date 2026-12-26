import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowUp,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FolderClock,
  History,
  KeyRound,
  Loader2,
  MessageSquare,
  Monitor,
  Moon,
  Plus,
  RotateCw,
  Settings,
  ShieldAlert,
  Sparkles,
  Square,
  Sun,
  Trash2,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  createTaskSkillFromDraft,
  type GeneratedSkillDraft,
} from '@/core/agent/skill-generator';
import {
  extractSkillVariables,
  renderSkillPrompt,
  type SkillVariableSlot,
} from '@/core/skills/template';
import {
  createTranslator,
  resolveLocaleDictionary,
  type MessageKey,
} from '@/shared/i18n';
import type { BackgroundEvent, BackgroundRequest } from '@/shared/messages';
import { loadSettings, saveSettings } from '@/shared/storage';
import { nextThemePreference, subscribeTheme } from '@/shared/theme';
import type {
  ActivityLogEntry,
  AgentRunState,
  AgentStepItem,
  ExtensionSettings,
  ReasoningEffortLevel,
  RemoteControlStatus,
  RiskLevel,
  SessionSummary,
  TaskSkill,
  ThemePreference,
} from '@/shared/types';
import { ProviderModelPicker } from '@/ui/ProviderModelPicker';
import { openUrlInBrowser, RichMessage } from '@/ui/RichMessage';

function sendBg<T = { ok: boolean; error?: string }>(req: BackgroundRequest): Promise<T> {
  return chrome.runtime.sendMessage(req) as Promise<T>;
}

function RiskBadge({
  level,
  t,
}: {
  level?: RiskLevel;
  t: (k: MessageKey) => string;
}) {
  if (!level || level === 'low') return null;
  if (level === 'medium') {
    return (
      <span className="inline-flex items-center rounded-full bg-[#ff9f0a]/12 px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning-text)] shrink-0">
        {t('riskMedium')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-[#ff3b30]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--danger-text)] shrink-0">
      {t('riskHigh')}
    </span>
  );
}

function CompactTraceRow({
  step,
  t,
}: {
  step: AgentStepItem;
  t: (k: MessageKey) => string;
}) {
  const [expanded, setExpanded] = useState(false);

  if (step.type === 'assistant') {
    return (
      <div className="rounded-xl bg-[var(--fill-subtle)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--text-body)] break-words [overflow-wrap:anywhere]">
        <RichMessage content={step.content} />
      </div>
    );
  }

  const statusIcon =
    step.status === 'running' ? (
      <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)] shrink-0" />
    ) : step.status === 'error' || step.status === 'rejected' ? (
      <XCircle className="h-3 w-3 text-[#ff3b30] shrink-0" />
    ) : step.status === 'pending' ? (
      <ShieldAlert className="h-3 w-3 text-[#ff9f0a] shrink-0" />
    ) : (
      <CheckCircle2 className="h-3 w-3 text-[#30d158] shrink-0" />
    );

  const hasArgs = Boolean(step.toolArgs && Object.keys(step.toolArgs).length > 0);
  const summary = step.toolResult || step.content;

  return (
    <div className="min-w-0 rounded-xl bg-[var(--row-bg)] px-2.5 py-1.5 text-[11px] transition-colors hover:bg-[var(--surface-hover-strong)]">
      <button
        type="button"
        onClick={() => hasArgs && setExpanded((v) => !v)}
        className={`flex w-full min-w-0 items-center gap-1.5 text-left ${
          hasArgs ? 'cursor-pointer' : 'cursor-default'
        }`}
      >
        {statusIcon}
        <span className="font-mono text-[10.5px] font-medium text-[var(--text)] shrink-0">
          {step.toolName}
        </span>
        <RiskBadge level={step.riskLevel} t={t} />
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-2)]">
          {summary}
        </span>
        {hasArgs && (
          <span className="text-[var(--text-4)] shrink-0">
            {expanded ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
          </span>
        )}
      </button>
      {expanded && (
        <div className="mt-1.5 space-y-1.5 pt-1 text-[10.5px]">
          <div className="text-[var(--text-body)] break-all">
            <RichMessage content={summary} />
          </div>
          {hasArgs && (
            <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-lg bg-[var(--fill-subtle)] px-2 py-1.5 font-mono text-[10px] text-[var(--text-body)]">
              {JSON.stringify(step.toolArgs, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

function ExecutionTraceBox({
  steps,
  isRunning,
  hasFinalAnswer,
  t,
}: {
  steps: AgentStepItem[];
  isRunning: boolean;
  hasFinalAnswer: boolean;
  t: (k: MessageKey, params?: Record<string, string | number>) => string;
}) {
  const [open, setOpen] = useState(!hasFinalAnswer);
  const userToggledRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (userToggledRef.current) return;
    if (hasFinalAnswer && !isRunning) {
      setOpen(false);
    } else if (isRunning) {
      setOpen(true);
    }
  }, [hasFinalAnswer, isRunning]);

  useEffect(() => {
    if (open && listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [steps.length, open]);

  const toolSteps = steps.filter((s) => s.type === 'tool');
  const latestTool = toolSteps[toolSteps.length - 1];
  const hasError = steps.some((s) => s.status === 'error' || s.status === 'rejected');

  return (
    <div className="glass-pill min-w-0 overflow-hidden rounded-[18px] transition-all">
      <button
        type="button"
        onClick={() => {
          userToggledRef.current = true;
          setOpen((v) => !v);
        }}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
      >
        {isRunning ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)] shrink-0" />
        ) : hasError ? (
          <AlertTriangle className="h-3.5 w-3.5 text-[#ff9f0a] shrink-0" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 text-[#30d158] shrink-0" />
        )}
        <span className="text-[11px] font-medium text-[var(--text)] shrink-0 tabular-nums">
          {isRunning
            ? t('executingStep', { count: toolSteps.length })
            : t('completedSteps', { count: toolSteps.length })}
        </span>
        {latestTool && !open && (
          <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-[var(--text-3)]">
            {latestTool.toolName}
          </span>
        )}
        <span className="ml-auto text-[var(--text-3)] shrink-0">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </span>
      </button>

      {open && (
        <div
          ref={listRef}
          className="max-h-48 overflow-y-auto overflow-x-hidden px-2 pb-2 pt-0.5 space-y-1"
        >
          {steps.map((s) => (
            <CompactTraceRow key={s.id} step={s} t={t} />
          ))}
        </div>
      )}
    </div>
  );
}

interface ConversationTurn {
  id: string;
  userStep?: AgentStepItem;
  traceSteps: AgentStepItem[];
  finalAssistant?: AgentStepItem;
  notices: AgentStepItem[];
  isActiveTurn: boolean;
}

function groupStepsIntoTurns(
  steps: AgentStepItem[],
  isAgentActive: boolean
): ConversationTurn[] {
  const rawTurns: Array<{ userStep?: AgentStepItem; rest: AgentStepItem[] }> = [];

  for (const step of steps) {
    if (step.type === 'user') {
      rawTurns.push({ userStep: step, rest: [] });
    } else {
      if (rawTurns.length === 0) {
        rawTurns.push({ rest: [] });
      }
      rawTurns[rawTurns.length - 1].rest.push(step);
    }
  }

  return rawTurns.map((raw, idx) => {
    const isLastTurn = idx === rawTurns.length - 1;
    const isActiveTurn = isLastTurn && isAgentActive;

    const notices: AgentStepItem[] = [];
    const workSteps: AgentStepItem[] = [];

    for (const s of raw.rest) {
      if (s.type === 'error' || s.type === 'system') {
        notices.push(s);
      } else {
        workSteps.push(s);
      }
    }

    let finalAssistant: AgentStepItem | undefined;
    const traceSteps: AgentStepItem[] = [];

    const hasTools = workSteps.some((s) => s.type === 'tool');
    const lastWork = workSteps[workSteps.length - 1];

    if (lastWork && lastWork.type === 'assistant' && (!isActiveTurn || !hasTools)) {
      finalAssistant = lastWork;
      traceSteps.push(...workSteps.slice(0, -1));
    } else {
      traceSteps.push(...workSteps);
    }

    return {
      id: raw.userStep?.id ?? `turn_${idx}`,
      userStep: raw.userStep,
      traceSteps,
      finalAssistant,
      notices,
      isActiveTurn,
    };
  });
}

const COMPOSER_MIN_HEIGHT = 40;
const COMPOSER_MAX_HEIGHT = 180;

type PanelView = 'chat' | 'sessions' | 'logs';

export default function App() {
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [runState, setRunState] = useState<AgentRunState | null>(null);
  const [remoteStatus, setRemoteStatus] = useState<RemoteControlStatus | null>(null);
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [view, setView] = useState<PanelView>('chat');
  const [showSkillsPopover, setShowSkillsPopover] = useState(false);
  const [input, setInput] = useState('');
  const [questionReply, setQuestionReply] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [generatingTurnId, setGeneratingTurnId] = useState<string | null>(null);
  const [skillDraft, setSkillDraft] = useState<GeneratedSkillDraft | null>(null);
  const [pendingParamSkill, setPendingParamSkill] = useState<{
    skill: TaskSkill;
    slots: SkillVariableSlot[];
    values: Record<string, string>;
  } | null>(null);
  const [toastNotice, setToastNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);

  const resizeComposer = useCallback(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextHeight = Math.min(
      COMPOSER_MAX_HEIGHT,
      Math.max(COMPOSER_MIN_HEIGHT, el.scrollHeight)
    );
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > COMPOSER_MAX_HEIGHT ? 'auto' : 'hidden';
  }, []);

  useEffect(() => {
    resizeComposer();
  }, [input, view, resizeComposer]);

  useEffect(() => {
    window.addEventListener('resize', resizeComposer);
    return () => window.removeEventListener('resize', resizeComposer);
  }, [resizeComposer]);

  useEffect(() => {
    const init = async () => {
      const s = await loadSettings();
      setSettings(s);

      const [stateRes, sessRes, logRes, remoteRes] = await Promise.all([
        sendBg<{ ok: boolean; state?: AgentRunState }>({ type: 'AGENT_GET_STATE' }).catch(() => null),
        sendBg<{ ok: boolean; sessions?: SessionSummary[] }>({ type: 'SESSION_LIST' }).catch(() => null),
        sendBg<{ ok: boolean; logs?: ActivityLogEntry[] }>({ type: 'ACTIVITY_GET_LOGS' }).catch(() => null),
        sendBg<{ ok: boolean; status?: RemoteControlStatus }>({ type: 'REMOTE_GET_STATUS' }).catch(() => null),
      ]);

      if (stateRes?.ok && stateRes.state) setRunState(stateRes.state);
      if (sessRes?.ok && sessRes.sessions) setSessions(sessRes.sessions);
      if (logRes?.ok && logRes.logs) setLogs(logRes.logs);
      if (remoteRes?.ok && remoteRes.status) setRemoteStatus(remoteRes.status);
    };
    void init();

    const onMessage = (msg: BackgroundEvent) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'AGENT_STATE_UPDATE') {
        setRunState(msg.state);
      } else if (msg.type === 'ACTIVITY_LOGS_UPDATE') {
        setLogs(msg.logs);
      } else if (msg.type === 'SESSIONS_UPDATE') {
        setSessions(msg.sessions);
      } else if (msg.type === 'REMOTE_STATUS_UPDATE') {
        setRemoteStatus(msg.status);
      }
    };

    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes.anysail_settings_v1) {
        void loadSettings().then(setSettings);
      }
    };

    chrome.runtime.onMessage.addListener(onMessage);
    chrome.storage.onChanged.addListener(onStorageChange);

    // Keep MV3 background service worker awake while Side Panel is open,
    // and resync state immediately if the worker ever restarts.
    let port: chrome.runtime.Port | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let disposed = false;

    const connectPort = () => {
      if (disposed) return;
      try {
        port = chrome.runtime.connect({ name: 'anysail-sidepanel' });
        port.onDisconnect.addListener(() => {
          port = null;
          if (!disposed) {
            setTimeout(() => {
              connectPort();
              void sendBg<{ ok: boolean; state?: AgentRunState }>({
                type: 'AGENT_GET_STATE',
              })
                .then((res) => {
                  if (res?.ok && res.state) setRunState(res.state);
                })
                .catch(() => {});
            }, 500);
          }
        });
      } catch {
        // Ignore if extension context invalidated
      }
    };

    connectPort();
    pingTimer = setInterval(() => {
      try {
        port?.postMessage({ type: 'PING' });
      } catch {
        // Reconnect handled by onDisconnect
      }
    }, 20_000);

    return () => {
      disposed = true;
      if (pingTimer) clearInterval(pingTimer);
      try {
        port?.disconnect();
      } catch {
        // Ignore
      }
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorageChange);
    };
  }, []);

  const isActive =
    runState?.status === 'running' ||
    runState?.status === 'waiting_approval' ||
    runState?.status === 'waiting_user';

  const turns = useMemo(
    () => groupStepsIntoTurns(runState?.steps ?? [], isActive),
    [runState?.steps, isActive]
  );

  useEffect(() => {
    if (view === 'chat') {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [
    turns.length,
    runState?.streamingText,
    runState?.pendingApproval,
    runState?.pendingQuestion,
    runState?.status,
    view,
  ]);

  const activeProvider =
    settings?.providers.find((p) => p.id === settings.activeProviderId) ??
    settings?.providers[0] ??
    null;

  const skills = settings?.skills ?? [];

  const { t } = useMemo(() => {
    const resolved = resolveLocaleDictionary(
      settings?.locale ?? 'auto',
      settings?.customLanguagePacks ?? []
    );
    return { ...resolved, t: createTranslator(resolved.dict) };
  }, [settings?.locale, settings?.customLanguagePacks]);

  useEffect(() => {
    return subscribeTheme(settings?.theme ?? 'system');
  }, [settings?.theme]);

  async function handleProviderSwitch(providerId: string) {
    if (!settings) return;
    const next: ExtensionSettings = { ...settings, activeProviderId: providerId };
    setSettings(next);
    await saveSettings(next);
  }

  async function handleModelSwitch(providerId: string, model: string) {
    if (!settings) return;
    const trimmed = model.trim();
    if (!trimmed) return;
    const next: ExtensionSettings = {
      ...settings,
      activeProviderId: providerId,
      providers: settings.providers.map((p) =>
        p.id === providerId ? { ...p, model: trimmed } : p
      ),
    };
    setSettings(next);
    await saveSettings(next);
  }

  async function handleReasoningEffortSwitch(
    providerId: string,
    effort: ReasoningEffortLevel
  ) {
    if (!settings) return;
    const next: ExtensionSettings = {
      ...settings,
      providers: settings.providers.map((p) =>
        p.id === providerId ? { ...p, reasoningEffort: effort } : p
      ),
    };
    setSettings(next);
    await saveSettings(next);
  }

  function handleExportMarkdown(turn: ConversationTurn) {
    const content = turn.finalAssistant?.content?.trim();
    if (!content) return;
    const header = turn.userStep?.content
      ? `> ${turn.userStep.content.split('\n')[0].slice(0, 120)}\n\n`
      : '';
    const blob = new Blob([`${header}${content}\n`], {
      type: 'text/markdown;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anysail-report-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCopyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1800);
    } catch {
      // Ignore clipboard permission errors
    }
  }

  async function handleCycleTheme() {
    if (!settings) return;
    const nextTheme: ThemePreference = nextThemePreference(settings.theme);
    const next: ExtensionSettings = { ...settings, theme: nextTheme };
    setSettings(next);
    await saveSettings(next);
  }

  const themePref: ThemePreference = settings?.theme ?? 'system';
  const themeModeLabel =
    themePref === 'dark'
      ? t('themeDark')
      : themePref === 'light'
        ? t('themeLight')
        : t('themeSystem');

  async function handleSubmit(goalText?: string, forceNewSession = false) {
    const goal = (goalText ?? input).trim();
    if (!goal || submitting) return;
    setLocalError(null);
    setShowSkillsPopover(false);
    setView('chat');
    setSubmitting(true);
    try {
      const res = await sendBg<{ ok: boolean; error?: string; state?: AgentRunState }>({
        type: 'AGENT_START',
        goal,
        providerId: activeProvider?.id,
        ...(forceNewSession ? { newSession: true } : {}),
      });
      if (!res.ok) {
        setLocalError(res.error ?? '无法启动任务');
      } else {
        setInput('');
        if (res.state) setRunState(res.state);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResume(hint?: string) {
    if (submitting || isActive) return;
    setLocalError(null);
    setShowSkillsPopover(false);
    setView('chat');
    setSubmitting(true);
    try {
      const res = await sendBg<{ ok: boolean; error?: string; state?: AgentRunState }>({
        type: 'AGENT_RESUME',
        providerId: activeProvider?.id,
        ...(hint?.trim() ? { hint: hint.trim() } : {}),
      });
      if (!res.ok) {
        setLocalError(res.error ?? '无法继续执行任务');
      } else if (res.state) {
        setRunState(res.state);
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunSkill(skill: TaskSkill) {
    setShowSkillsPopover(false);
    const slots = extractSkillVariables(skill.prompt);
    if (slots.length > 0) {
      const initialValues: Record<string, string> = {};
      for (const s of slots) {
        initialValues[s.name] = s.defaultValue;
      }
      setPendingParamSkill({ skill, slots, values: initialValues });
      return;
    }
    await handleSubmit(skill.prompt);
  }

  async function handleSubmitParamSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!pendingParamSkill) return;
    const rendered = renderSkillPrompt(
      pendingParamSkill.skill.prompt,
      pendingParamSkill.values
    );
    setPendingParamSkill(null);
    await handleSubmit(rendered);
  }

  function showToast(msg: string) {
    setToastNotice(msg);
    setTimeout(() => setToastNotice(null), 2400);
  }

  async function handleExtractSkillFromTurn(turn: ConversationTurn) {
    if (!turn.userStep || generatingTurnId) return;
    setGeneratingTurnId(turn.id);
    setLocalError(null);
    try {
      const res = await sendBg<{
        ok: boolean;
        draft?: GeneratedSkillDraft;
        error?: string;
      }>({
        type: 'SKILL_GENERATE',
        goal: turn.userStep.content,
        traceSteps: turn.traceSteps,
        finalAnswer: turn.finalAssistant?.content,
        providerId: activeProvider?.id,
      });
      if (res.ok && res.draft) {
        setSkillDraft(res.draft);
      } else {
        setLocalError(res.error ?? '总结快捷指令失败');
      }
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingTurnId(null);
    }
  }

  async function handleSaveSkillDraft(e: React.FormEvent) {
    e.preventDefault();
    if (!settings || !skillDraft || !skillDraft.name.trim() || !skillDraft.prompt.trim()) {
      return;
    }
    const newSkill = createTaskSkillFromDraft(skillDraft);
    const next: ExtensionSettings = {
      ...settings,
      skills: [newSkill, ...settings.skills],
    };
    setSettings(next);
    await saveSettings(next);
    setSkillDraft(null);
    showToast(t('skillSavedToast', { name: newSkill.name }));
  }

  async function handleStop() {
    await sendBg({ type: 'AGENT_STOP', reason: '已手动停止' });
  }

  async function handleNewSession() {
    setLocalError(null);
    setShowSkillsPopover(false);
    setView('chat');
    const res = await sendBg<{ ok: boolean; state?: AgentRunState }>({
      type: 'SESSION_NEW',
    });
    if (res.ok && res.state) setRunState(res.state);
  }

  async function handleLoadSession(sessionId: string) {
    setLocalError(null);
    const res = await sendBg<{ ok: boolean; state?: AgentRunState; error?: string }>({
      type: 'SESSION_LOAD',
      sessionId,
    });
    if (res.ok && res.state) {
      setRunState(res.state);
      setView('chat');
    } else if (res.error) {
      setLocalError(res.error);
    }
  }

  async function handleDeleteSession(e: React.MouseEvent, sessionId: string) {
    e.stopPropagation();
    const res = await sendBg<{
      ok: boolean;
      sessions?: SessionSummary[];
      state?: AgentRunState;
    }>({
      type: 'SESSION_DELETE',
      sessionId,
    });
    if (res.ok) {
      if (res.sessions) setSessions(res.sessions);
      if (res.state) setRunState(res.state);
    }
  }

  async function handleApproval(approved: boolean) {
    if (!runState?.pendingApproval) return;
    await sendBg({
      type: 'AGENT_APPROVAL_DECISION',
      approvalId: runState.pendingApproval.id,
      approved,
    });
  }

  async function handleQuestionReply() {
    if (!runState?.pendingQuestion || !questionReply.trim()) return;
    const reply = questionReply.trim();
    setQuestionReply('');
    await sendBg({
      type: 'AGENT_USER_REPLY',
      questionId: runState.pendingQuestion.id,
      reply,
    });
  }

  function handleExportLogs() {
    const blob = new Blob([JSON.stringify(logs, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anysail-activity-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleClearLogs() {
    const res = await sendBg<{ ok: boolean; logs?: ActivityLogEntry[] }>({
      type: 'ACTIVITY_CLEAR_LOGS',
    });
    if (res.ok) setLogs([]);
  }

  async function openOptions(
    targetTab?: 'providers' | 'skills' | 'workflows' | 'safety' | 'language' | 'logs'
  ) {
    const baseUrl = chrome.runtime.getURL('options.html');
    const targetUrl = targetTab ? `${baseUrl}#${targetTab}` : baseUrl;
    try {
      const existingTabs = await chrome.tabs.query({ url: `${baseUrl}*` });
      const existing = existingTabs[0];
      if (existing?.id !== undefined) {
        await chrome.tabs.update(existing.id, { url: targetUrl, active: true });
        if (existing.windowId !== undefined) {
          await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
        }
        return;
      }
      await chrome.tabs.create({ url: targetUrl, active: true });
    } catch {
      chrome.runtime.openOptionsPage();
    }
  }

  return (
    <div className="liquid-canvas relative flex h-screen w-full flex-col overflow-x-hidden text-[var(--text)]">
      {/* Floating Apple Liquid Glass Header — backdrop sits on sibling layer so child popovers blur cleanly */}
      <header className="sticky top-0 z-20 px-3 pt-2.5 pb-2">
        <div
          aria-hidden="true"
          className={`glass-nav-bar pointer-events-none absolute inset-0 -z-10 transition-opacity duration-300 shadow-[0_1px_12px_rgba(0,0,0,0.05)] ${
            scrolled ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            {settings && settings.providers.length > 0 && activeProvider ? (
              <ProviderModelPicker
                providers={settings.providers}
                activeProvider={activeProvider}
                onSelectProvider={(id) => void handleProviderSwitch(id)}
                onSelectModel={(id, model) => void handleModelSwitch(id, model)}
                onSelectReasoningEffort={(id, effort) =>
                  void handleReasoningEffortSwitch(id, effort)
                }
                onManageProviders={() => void openOptions('providers')}
                labels={{
                  ariaLabel: t('connectModel'),
                  switchModel: t('switchModelLabel'),
                  customModelPlaceholder: t('customModelPlaceholder'),
                  refreshModels: t('refreshModels'),
                  reasoningEffortLabel: t('reasoningEffortLabel'),
                  effortLow: t('effortLow'),
                  effortMedium: t('effortMedium'),
                  effortHigh: t('effortHigh'),
                  manageOrAddModel: t('manageOrAddModel'),
                  visionBadge: t('visionBadge'),
                }}
              />
            ) : (
              <button
                type="button"
                onClick={() => void openOptions('providers')}
                className="glass-pill inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11.5px] font-medium text-[var(--accent)] hover:bg-[var(--surface-hover-strong)] transition-all cursor-pointer"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {t('connectModel')}
              </button>
            )}
          </div>

          <div className="glass-pill flex h-8 items-center gap-0.5 rounded-full px-1 shrink-0">
            <button
              type="button"
              onClick={() => void handleNewSession()}
              title={t('newChat')}
              className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)] transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setView((v) => (v === 'sessions' ? 'chat' : 'sessions'))}
              title={t('chatHistory')}
              className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors cursor-pointer ${
                view === 'sessions'
                  ? 'bg-[var(--surface-active)] text-[var(--accent)] shadow-xs'
                  : 'text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)]'
              }`}
            >
              <FolderClock className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setView((v) => (v === 'logs' ? 'chat' : 'logs'))}
              title={view === 'logs' ? t('backToChat') : t('activityLogs')}
              className={`flex h-6 w-6 items-center justify-center rounded-full transition-colors cursor-pointer ${
                view === 'logs'
                  ? 'bg-[var(--surface-active)] text-[var(--accent)] shadow-xs'
                  : 'text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)]'
              }`}
            >
              {view === 'logs' ? (
                <MessageSquare className="h-3.5 w-3.5" />
              ) : (
                <History className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void handleCycleTheme()}
              title={t('toggleThemeTooltip', { mode: themeModeLabel })}
              className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)] transition-colors cursor-pointer"
            >
              {themePref === 'dark' ? (
                <Moon className="h-3.5 w-3.5" />
              ) : themePref === 'light' ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Monitor className="h-3.5 w-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={() => void openOptions()}
              title={t('settings')}
              className="flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)] transition-colors cursor-pointer"
            >
              <Settings className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Floating Live Status Pill — only visible while active or external AI controlling */}
        {view === 'chat' && !isActive && remoteStatus?.enabled && remoteStatus.connected && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-full bg-[var(--surface)] px-3 py-1 text-[10.5px] backdrop-blur-md shadow-[0_1px_6px_rgba(0,0,0,0.04)]">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`h-2 w-2 rounded-full shrink-0 ${
                  remoteStatus.busy ? 'bg-[#5e5ce6] animate-pulse' : 'bg-[#30d158]'
                }`}
              />
              <span className="truncate font-medium text-[var(--text-2)]">
                {remoteStatus.busy
                  ? `${t('remoteBusyBanner')}${remoteStatus.activeCommand ? ` (${remoteStatus.activeCommand})` : ''}`
                  : `MCP Server ${t('remoteConnectedBadge')}`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void openOptions('workflows')}
              className="text-[10px] font-medium text-[var(--accent)] hover:underline shrink-0 cursor-pointer"
            >
              {t('manage')}
            </button>
          </div>
        )}

        {view === 'chat' && isActive && runState && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-full bg-[var(--surface)] px-3 py-1 text-[11px] backdrop-blur-md shadow-[0_1px_6px_rgba(0,0,0,0.04)]">
            <div className="flex items-center gap-2 min-w-0">
              <span className="live-dot h-2 w-2 rounded-full bg-[#30d158] shrink-0" />
              <span className="font-medium text-[var(--text)] shrink-0">
                {runState.status === 'running' && t('statusRunning')}
                {runState.status === 'waiting_approval' && t('statusWaitingApproval')}
                {runState.status === 'waiting_user' && t('statusWaitingUser')}
              </span>
              <span className="text-[var(--text-3)] tabular-nums shrink-0">
                {runState.maxSteps > 0
                  ? `${runState.stepCount}/${runState.maxSteps}`
                  : `${runState.stepCount} / ∞`}
              </span>
              {settings?.safety.useCdpMode && (
                <span className="rounded-full bg-[#5e5ce6]/10 px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--indigo)] shrink-0">
                  CDP
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleStop()}
              className="inline-flex items-center gap-1 rounded-full bg-[#ff3b30]/10 px-2 py-0.5 text-[10.5px] font-medium text-[var(--danger-btn)] hover:bg-[#ff3b30]/18 transition-colors shrink-0 cursor-pointer"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              {t('stop')}
            </button>
          </div>
        )}
      </header>

      {/* Sessions History View */}
      {view === 'sessions' && (
        <div
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
          className="flex-1 overflow-y-auto overflow-x-hidden px-3 pb-4 pt-1 space-y-3"
        >
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold tracking-[-0.01em] text-[var(--text)]">
              {t('chatHistory')}
            </h2>
            <button
              type="button"
              onClick={() => void handleNewSession()}
              className="inline-flex items-center gap-1 rounded-full bg-[#0071e3] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#0062c4] transition-colors cursor-pointer"
            >
              <Plus className="h-3 w-3" />
              {t('newChat')}
            </button>
          </div>

          {sessions.length === 0 ? (
            <div className="glass-surface rounded-[22px] p-7 text-center text-xs text-[var(--text-2)]">
              {t('noHistoryYet')}
            </div>
          ) : (
            <div className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
              {sessions.map((s) => {
                const isCurrent = runState?.sessionId === s.id;
                return (
                  <div
                    key={s.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void handleLoadSession(s.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleLoadSession(s.id);
                    }}
                    className={`group flex cursor-pointer items-center justify-between gap-2 px-3.5 py-3 transition-colors ${
                      isCurrent ? 'bg-[#0071e3]/[0.06]' : 'hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="truncate text-xs font-medium text-[var(--text)]">
                        {s.title || t('untitledChat')}
                      </div>
                      <div className="flex items-center gap-2 text-[10.5px] text-[var(--text-3)] tabular-nums">
                        <span>{new Date(s.updatedAt).toLocaleString()}</span>
                        {s.model && (
                          <span className="truncate font-mono text-[var(--text-2)]">
                            {s.model}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => void handleDeleteSession(e, s.id)}
                      title={t('delete')}
                      className="rounded-full p-1.5 text-[var(--text-3)] opacity-50 hover:bg-[#ff3b30]/10 hover:text-[#ff3b30] group-hover:opacity-100 transition-all"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Activity Logs View */}
      {view === 'logs' && (
        <div
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
          className="flex-1 overflow-y-auto overflow-x-hidden px-3 pb-4 pt-1 space-y-3"
        >
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold tracking-[-0.01em] text-[var(--text)] tabular-nums">
              {t('logsTitleWithCount', { count: logs.length })}
            </h2>
            {logs.length > 0 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleExportLogs}
                  className="glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--surface-hover-strong)] cursor-pointer"
                >
                  <Download className="h-3 w-3" />
                  {t('exportJson')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleClearLogs()}
                  className="glass-pill inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--danger-btn)] hover:bg-[var(--surface-hover-strong)] cursor-pointer"
                >
                  <Trash2 className="h-3 w-3" />
                  {t('clear')}
                </button>
              </div>
            )}
          </div>

          {logs.length === 0 ? (
            <div className="glass-surface rounded-[22px] p-7 text-center text-xs text-[var(--text-2)]">
              {t('noLogsYet')}
            </div>
          ) : (
            <div className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
              {logs.map((entry) => (
                <div key={entry.id} className="px-3.5 py-2.5 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-medium text-[var(--text)]">
                      {entry.action}
                    </span>
                    <span className="inline-flex items-center gap-1 text-[10px] text-[var(--text-3)] tabular-nums">
                      <Clock className="h-2.5 w-2.5" />
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-body)] break-words [overflow-wrap:anywhere]">
                    {entry.detail}
                  </p>
                  {entry.url && (
                    <button
                      type="button"
                      onClick={(e) =>
                        void openUrlInBrowser(
                          entry.url!,
                          e.metaKey || e.ctrlKey ? 'new-tab-bg' : 'current'
                        )
                      }
                      title="点击在当前标签页打开"
                      className="block max-w-full truncate text-left text-[10.5px] text-[var(--accent-link)] hover:underline cursor-pointer"
                    >
                      {entry.url}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main Chat View */}
      {view === 'chat' && (
        <div
          onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}
          className="flex flex-1 flex-col overflow-y-auto overflow-x-hidden px-3 pb-2 pt-1"
        >
          {settings && settings.providers.length === 0 ? (
            <div className="glass-panel my-auto rounded-[26px] p-6 text-center space-y-3.5">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#0071e3]/10 text-[var(--accent)]">
                <KeyRound className="h-5 w-5" />
              </div>
              <div className="space-y-1.5">
                <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--text)]">
                  {t('connectAiTitle')}
                </h1>
                <p className="text-xs leading-relaxed text-[var(--text-2)]">
                  {t('connectAiDesc')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void openOptions('providers')}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-full bg-[#0071e3] px-4 py-2.5 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] transition-all cursor-pointer"
              >
                {t('goToSettings')}
              </button>
            </div>
          ) : turns.length === 0 ? (
            <div className="mt-auto space-y-3.5 pb-1 pt-4">
                <div className="glass-panel rounded-[22px] p-4 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                    <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--text)]">
                      {t('heroTitle')}
                    </h1>
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--text-2)]">
                    {t('heroDesc')}
                  </p>
                </div>

                {/* Unified Skills Panel anchored right above the composer */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between px-1.5">
                    <span className="text-[11px] font-semibold text-[var(--text-2)]">
                      {t('quickCommands')}
                    </span>
                    <button
                      type="button"
                      onClick={() => void openOptions('skills')}
                      className="text-[11px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      {t('manage')}
                    </button>
                  </div>
                  <div className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
                    {skills.slice(0, 6).map((skill) => (
                      <button
                        key={skill.id}
                        type="button"
                        onClick={() => void handleRunSkill(skill)}
                        className="flex w-full items-center justify-between gap-2.5 px-3.5 py-2.5 text-left hover:bg-[var(--surface-hover)] transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-[var(--text)]">
                            {skill.name}
                          </div>
                          <div className="truncate text-[10.5px] text-[var(--text-2)]">
                            {skill.description}
                          </div>
                        </div>
                        <ChevronRight className="h-3.5 w-3.5 text-[var(--text-4)] shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
            </div>
          ) : (
            <div className="space-y-3.5">
              {turns.map((turn) => (
                <div key={turn.id} className="space-y-2 min-w-0">
                  {/* User Main Goal Bubble */}
                  {turn.userStep && (
                    <div className="group/user flex flex-col items-end gap-1 min-w-0">
                      <div className="apple-user-bubble max-w-[88%] rounded-[20px] rounded-br-[6px] px-3.5 py-2.5 text-xs leading-relaxed text-white whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                        {turn.userStep.content}
                      </div>
                      {turn.finalAssistant && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(`user_${turn.id}`, turn.userStep!.content)
                          }
                          title={copiedId === `user_${turn.id}` ? t('copied') : t('copy')}
                          aria-label={t('copy')}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-3)] opacity-0 transition-all hover:bg-[var(--surface-hover)] hover:text-[var(--text)] group-hover/user:opacity-100 focus:opacity-100 cursor-pointer"
                        >
                          {copiedId === `user_${turn.id}` ? (
                            <Check className="h-3 w-3 text-[#30d158]" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Collapsible Liquid Glass Trace Window */}
                  {turn.traceSteps.length > 0 && (
                    <ExecutionTraceBox
                      steps={turn.traceSteps}
                      isRunning={turn.isActiveTurn}
                      hasFinalAnswer={Boolean(turn.finalAssistant)}
                      t={t}
                    />
                  )}

                  {/* Final Assistant Response */}
                  {turn.finalAssistant && (
                    <div className="glass-surface rounded-[20px] rounded-bl-[6px] px-3.5 py-3 text-xs leading-[1.68] text-[var(--text)] break-words [overflow-wrap:anywhere]">
                      <RichMessage content={turn.finalAssistant.content} />
                    </div>
                  )}

                  {/* Turn actions: Copy + Retry (icon-only with tooltip) + Save as reusable Skill */}
                  {!turn.isActiveTurn && turn.userStep && (
                    <div className="flex flex-wrap items-center justify-end gap-1 pt-0.5">
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyText(
                            `turn_${turn.id}`,
                            turn.finalAssistant
                              ? turn.finalAssistant.content
                              : turn.userStep!.content
                          )
                        }
                        title={copiedId === `turn_${turn.id}` ? t('copied') : t('copy')}
                        aria-label={t('copy')}
                        className={`inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors cursor-pointer ${
                          !turn.finalAssistant
                            ? 'glass-pill text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)]'
                            : 'text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'
                        }`}
                      >
                        {copiedId === `turn_${turn.id}` ? (
                          <Check className="h-3 w-3 text-[#30d158]" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                      {turn.finalAssistant && (
                        <button
                          type="button"
                          onClick={() => handleExportMarkdown(turn)}
                          title={t('exportMarkdown')}
                          aria-label={t('exportMarkdown')}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)] transition-colors cursor-pointer"
                        >
                          <Download className="h-3 w-3" />
                        </button>
                      )}
                      {!isActive && activeProvider && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() =>
                            void handleSubmit(
                              turn.userStep!.content,
                              turns.length === 1
                            )
                          }
                          title={t('retry')}
                          aria-label={t('retry')}
                          className={`inline-flex h-6 w-6 items-center justify-center rounded-full disabled:opacity-50 transition-colors cursor-pointer ${
                            !turn.finalAssistant
                              ? 'glass-pill text-[var(--accent)] hover:bg-[var(--surface-hover-strong)]'
                              : 'text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--accent)]'
                          }`}
                        >
                          <RotateCw className="h-3 w-3" />
                        </button>
                      )}
                      {(turn.traceSteps.length > 0 || turn.finalAssistant) && (
                        <button
                          type="button"
                          disabled={generatingTurnId !== null}
                          onClick={() => void handleExtractSkillFromTurn(turn)}
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-2)] hover:bg-[var(--surface-hover)] hover:text-[var(--accent)] disabled:opacity-50 transition-colors cursor-pointer"
                        >
                          {generatingTurnId === turn.id ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                              <span>{t('distillingSkill')}</span>
                            </>
                          ) : (
                            <>
                              <BookmarkPlus className="h-3 w-3" />
                              <span>{t('saveAsSkill')}</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Notices */}
                  {turn.notices.map((notice) =>
                    notice.type === 'error' ? (
                      <div
                        key={notice.id}
                        className="flex items-start gap-2 rounded-2xl bg-[#ff3b30]/10 px-3 py-2.5 text-xs text-[var(--danger-text)] min-w-0"
                      >
                        <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                        <span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                          {notice.content}
                        </span>
                      </div>
                    ) : (
                      <div
                        key={notice.id}
                        className="py-1 text-center text-[11px] text-[var(--text-3)] break-words [overflow-wrap:anywhere] space-y-2"
                      >
                        <div>{notice.content}</div>
                        {!isActive &&
                          activeProvider &&
                          runState?.status === 'stopped' &&
                          turn.id === turns[turns.length - 1]?.id &&
                          notice.id === turn.notices[turn.notices.length - 1]?.id && (
                            <div className="flex items-center justify-center gap-2">
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => void handleResume()}
                                className="inline-flex items-center gap-1 rounded-full bg-[#0071e3] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#0062c4] disabled:opacity-50 transition-colors cursor-pointer"
                              >
                                <ArrowUp className="h-3 w-3" />
                                {t('continueRunning')}
                              </button>
                              {notice.content.includes('最大执行步数') && (
                                <button
                                  type="button"
                                  onClick={() => void openOptions('safety')}
                                  className="rounded-full bg-[var(--fill)] px-3 py-1 text-[11px] font-medium text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)] transition-colors cursor-pointer"
                                >
                                  {t('settings')}
                                </button>
                              )}
                            </div>
                          )}
                      </div>
                    )
                  )}
                </div>
              ))}

              {/* Live Streaming Typewriter Bubble */}
              {runState?.status === 'running' &&
                runState.streamingText &&
                runState.streamingText.length > 0 && (
                  <div className="glass-surface rounded-[20px] rounded-bl-[6px] px-3.5 py-3 text-xs leading-[1.68] text-[var(--text)] break-words [overflow-wrap:anywhere]">
                    <RichMessage content={runState.streamingText} />
                    <span className="ml-0.5 inline-block h-3.5 w-1 align-middle rounded-full bg-[#0071e3] animate-pulse" />
                  </div>
                )}

              {/* Human-in-the-Loop Approval Sheet */}
              {runState?.pendingApproval && (
                <div className="glass-popover rounded-[22px] p-4 space-y-2.5 ring-1 ring-[#ff9f0a]/35">
                  <div className="flex items-center gap-2 text-[var(--text)]">
                    <ShieldAlert className="h-4 w-4 text-[#ff9f0a] shrink-0" />
                    <span className="text-xs font-semibold">{t('approvalTitle')}</span>
                    <RiskBadge level={runState.pendingApproval.riskLevel} t={t} />
                  </div>
                  <p className="text-xs leading-relaxed text-[var(--text-body)] break-words [overflow-wrap:anywhere]">
                    {runState.pendingApproval.reason}
                  </p>
                  {runState.pendingApproval.targetElementSummary && (
                    <div className="rounded-xl bg-[var(--fill)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--text)] break-all">
                      {runState.pendingApproval.targetElementSummary}
                    </div>
                  )}
                  {runState.pendingApproval.targetUrl && (
                    <div className="truncate text-[10.5px] text-[var(--text-3)]">
                      {runState.pendingApproval.targetUrl}
                    </div>
                  )}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleApproval(false)}
                      className="flex-1 rounded-full bg-[var(--fill)] px-3 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] transition-colors cursor-pointer"
                    >
                      {t('approvalDeny')}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleApproval(true)}
                      className="flex-1 rounded-full bg-[#0071e3] px-3 py-2 text-xs font-semibold text-white hover:bg-[#0062c4] transition-colors cursor-pointer"
                    >
                      {t('approvalAllow')}
                    </button>
                  </div>
                </div>
              )}

              {/* Agent Question Card */}
              {runState?.pendingQuestion && (
                <div className="glass-popover rounded-[22px] p-3.5 space-y-2">
                  <div className="text-xs font-semibold text-[var(--text)]">
                    {t('questionTitle')}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={questionReply}
                      onChange={(e) => setQuestionReply(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleQuestionReply();
                      }}
                      placeholder={t('questionPlaceholder')}
                      className="flex-1 rounded-full bg-[var(--fill)] px-3.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--text-3)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                    />
                    <button
                      type="button"
                      onClick={() => void handleQuestionReply()}
                      className="rounded-full bg-[#0071e3] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0062c4] transition-colors cursor-pointer"
                    >
                      {t('send')}
                    </button>
                  </div>
                </div>
              )}

              {runState?.status === 'running' &&
                !runState.streamingText &&
                !(
                  turns[turns.length - 1]?.isActiveTurn &&
                  turns[turns.length - 1].traceSteps.length > 0
                ) && (
                  <div className="flex items-center gap-2 px-1.5 py-1 text-[11px] text-[var(--text-3)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                    <span>{t('thinkingNext')}</span>
                  </div>
                )}
            </div>
          )}

          {localError && (
            <div className="rounded-2xl bg-[#ff3b30]/10 px-3 py-2 text-xs text-[var(--danger-text)]">
              {localError}
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>
      )}

      {/* Floating Apple Liquid Glass Composer — zero hard dividers */}
      {view === 'chat' && (
        <footer className="relative z-20 px-3 pb-3 pt-1">
          {showSkillsPopover && skills.length > 0 && (
            <>
              <div
                aria-hidden="true"
                onClick={() => setShowSkillsPopover(false)}
                className="fixed inset-0 z-30 bg-[var(--fill)]"
              />
              <div className="glass-popover absolute bottom-full left-3 right-3 z-40 mb-2 overflow-hidden rounded-[22px]">
                <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5 text-[11px] font-semibold text-[var(--text-2)]">
                  <span>{t('quickCommands')}</span>
                  <button
                    type="button"
                    onClick={() => setShowSkillsPopover(false)}
                    className="text-[var(--text-3)] hover:text-[var(--text)] cursor-pointer"
                  >
                    {t('close')}
                  </button>
                </div>
                <div className="max-h-56 overflow-y-auto px-1.5 pb-2 space-y-0.5">
                  {skills.map((skill) => (
                    <button
                      key={skill.id}
                      type="button"
                      onClick={() => void handleRunSkill(skill)}
                      className="w-full rounded-2xl px-3 py-2 text-left hover:bg-[var(--fill)] transition-colors cursor-pointer"
                    >
                      <div className="text-xs font-medium text-[var(--text)]">{skill.name}</div>
                      <div className="truncate text-[10.5px] text-[var(--text-2)]">{skill.description}</div>
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          <div className="glass-chrome rounded-[22px] px-3.5 pt-2.5 pb-2 focus-within:bg-[var(--surface-hover-strong)] focus-within:ring-2 focus-within:ring-[#0071e3]/20 transition-all">
            <textarea
              ref={composerRef}
              rows={1}
              value={input}
              disabled={!activeProvider || submitting}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder={
                activeProvider
                  ? turns.length > 0
                    ? t('composerPlaceholderFollowUp')
                    : t('composerPlaceholderEmpty')
                  : t('composerPlaceholderNoModel')
              }
              className="block w-full min-h-[40px] max-h-[180px] resize-none overflow-y-hidden bg-transparent text-xs leading-relaxed text-[var(--text)] placeholder:text-[var(--text-3)] outline-none disabled:opacity-50"
            />
            <div className="mt-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  disabled={!activeProvider || isActive}
                  onClick={() => setShowSkillsPopover((v) => !v)}
                  title={t('quickCommands')}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                    showSkillsPopover
                      ? 'bg-[#0071e3]/12 text-[var(--accent)]'
                      : 'text-[var(--text-2)] hover:bg-[var(--fill)] hover:text-[var(--text)] disabled:opacity-40'
                  }`}
                >
                  <Zap className="h-3.5 w-3.5 shrink-0" />
                  <span>{t('commandsButton')}</span>
                </button>
                <span className="truncate text-[10px] text-[var(--text-4)]">
                  {t('escHint')}
                </span>
              </div>

              {isActive ? (
                <button
                  type="button"
                  onClick={() => void handleStop()}
                  title={t('stop')}
                  className="inline-flex h-7 items-center gap-1 rounded-full bg-[#ff3b30] px-2.5 text-[11px] font-medium text-white hover:bg-[#e0352b] transition-colors shrink-0 cursor-pointer"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                  <span>{t('stop')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!activeProvider || !input.trim() || submitting}
                  onClick={() => void handleSubmit()}
                  title={t('send')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#0071e3] text-white hover:bg-[#0062c4] disabled:bg-[var(--fill)] disabled:text-[var(--text-4)] transition-all shrink-0 cursor-pointer"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </footer>
      )}
      {/* Floating Save Confirmation Toast */}
      {toastNotice && (
        <div className="glass-popover fixed left-1/2 top-14 z-50 -translate-x-1/2 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[11px] font-medium text-[var(--text)]">
          <Check className="h-3.5 w-3.5 text-[#30d158] shrink-0" />
          <span className="whitespace-nowrap">{toastNotice}</span>
        </div>
      )}

      {/* Parameterized Skill Variable Fill Sheet */}
      {pendingParamSkill &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--backdrop-scrim)] p-3">
            <form
              onSubmit={(e) => void handleSubmitParamSkill(e)}
              className="glass-popover w-full max-w-sm overflow-hidden rounded-[24px]"
            >
              <div className="flex items-center justify-between px-4 pt-4 pb-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Zap className="h-4 w-4 text-[var(--accent)] shrink-0" />
                  <h3 className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                    {pendingParamSkill.skill.name}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setPendingParamSkill(null)}
                  className="rounded-full p-1 text-[var(--text-3)] hover:bg-[var(--fill-hover)] hover:text-[var(--text)] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="max-h-[70vh] overflow-y-auto px-4 pb-4 space-y-3">
                <p className="text-[11px] text-[var(--text-2)]">
                  {pendingParamSkill.skill.description || t('skillParamsTitle')}
                </p>

                {pendingParamSkill.slots.map((slot, idx) => (
                  <div key={slot.name} className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-body)]">
                      {slot.name}
                    </label>
                    <input
                      autoFocus={idx === 0}
                      required={!slot.defaultValue}
                      type="text"
                      value={pendingParamSkill.values[slot.name] ?? ''}
                      placeholder={slot.defaultValue || slot.name}
                      onChange={(e) =>
                        setPendingParamSkill({
                          ...pendingParamSkill,
                          values: {
                            ...pendingParamSkill.values,
                            [slot.name]: e.target.value,
                          },
                        })
                      }
                      className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-3)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                    />
                  </div>
                ))}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setPendingParamSkill(null)}
                    className="rounded-full bg-[var(--fill)] px-3.5 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    className="rounded-full bg-[#0071e3] px-4 py-1.5 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] cursor-pointer"
                  >
                    {t('skillParamsRunBtn')}
                  </button>
                </div>
              </div>
            </form>
          </div>,
          document.body
        )}

      {/* Generate & Save Skill Preview Sheet (Portaled to body for crisp backdrop blur) */}
      {skillDraft &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--backdrop-scrim)] p-3">
            <form
              onSubmit={(e) => void handleSaveSkillDraft(e)}
              className="glass-popover w-full max-w-sm overflow-hidden rounded-[24px]"
            >
              <div className="flex items-center justify-between px-4 pt-4 pb-2">
                <div className="flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                  <h3 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                    {t('generateSkillTitle')}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSkillDraft(null)}
                  className="rounded-full p-1 text-[var(--text-3)] hover:bg-[var(--fill-hover)] hover:text-[var(--text)] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="max-h-[70vh] overflow-y-auto px-4 pb-4 space-y-3">
                <p className="text-[11px] text-[var(--text-2)]">
                  {t('generateSkillDesc')}
                </p>

                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2 space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-body)]">
                      {t('skillNameLabel')}
                    </label>
                    <input
                      required
                      type="text"
                      value={skillDraft.name}
                      onChange={(e) =>
                        setSkillDraft({ ...skillDraft, name: e.target.value })
                      }
                      className="w-full rounded-xl bg-[var(--fill)] px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-[var(--text-body)]">
                      {t('skillCategoryLabel')}
                    </label>
                    <input
                      type="text"
                      value={skillDraft.category}
                      onChange={(e) =>
                        setSkillDraft({ ...skillDraft, category: e.target.value })
                      }
                      className="w-full rounded-xl bg-[var(--fill)] px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-body)]">
                    {t('skillDescLabel')}
                  </label>
                  <input
                    type="text"
                    value={skillDraft.description}
                    onChange={(e) =>
                      setSkillDraft({
                        ...skillDraft,
                        description: e.target.value,
                      })
                    }
                    className="w-full rounded-xl bg-[var(--fill)] px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-body)]">
                    {t('skillPromptLabel')}
                  </label>
                  <textarea
                    required
                    rows={5}
                    value={skillDraft.prompt}
                    onChange={(e) =>
                      setSkillDraft({ ...skillDraft, prompt: e.target.value })
                    }
                    className="w-full rounded-2xl bg-[var(--fill)] px-2.5 py-2 text-xs leading-relaxed text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setSkillDraft(null)}
                    className="rounded-full bg-[var(--fill)] px-3.5 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  >
                    {t('cancel')}
                  </button>
                  <button
                    type="submit"
                    className="rounded-full bg-[#0071e3] px-4 py-1.5 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] cursor-pointer"
                  >
                    {t('saveSkillBtn')}
                  </button>
                </div>
              </div>
            </form>
          </div>,
          document.body
        )}
    </div>
  );
}
