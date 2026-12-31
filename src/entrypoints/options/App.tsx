import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  Blocks,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Cpu,
  Download,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Monitor,
  Moon,
  Pencil,
  Play,
  PlugZap,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { SAMPLE_MCP_CONFIG_JSON, type McpDiscoveryResult } from '@/core/mcp/client';
import type { RecorderStateSnapshot } from '@/core/recorder/generator';
import { buildMcpServerConfigSnippet } from '@/core/remote/client';
import {
  normalizeAllowedDomainEntry,
  normalizeScriptMaxBytes,
} from '@/core/safety/script-policy';
import {
  buildSkillExportBundle,
  extractSkillVariables,
  parseAndMergeSkillBundle,
} from '@/core/skills/template';
import { getLocalAiSetupPrompt } from '@/shared/bridge-prompt';
import { decodeBridgePairCode } from '@/shared/pair-code';
import { getRemoteMcpSetupPrompt } from '@/shared/remote-prompt';
import {
  BUILTIN_LOCALE_OPTIONS,
  createTranslator,
  detectBrowserLanguageTag,
  getBuiltinLocaleLabel,
  matchBuiltinLocale,
  resolveLocaleDictionary,
  type CustomLanguagePack,
  type LocalePreference,
} from '@/shared/i18n';
import type { BackgroundRequest } from '@/shared/messages';
import {
  DEFAULT_SKILLS,
  MAX_STEPS_DEFAULT,
  MAX_STEPS_MAX,
  MAX_STEPS_PRESETS,
  normalizeMaxSteps,
  PROVIDER_PRESETS,
  type ProviderPreset,
} from '@/shared/presets';
import {
  clearActivityLogs,
  loadActivityLogs,
  loadSettings,
  saveSettings,
} from '@/shared/storage';
import { nextThemePreference, subscribeTheme } from '@/shared/theme';
import type {
  ActivityLogEntry,
  ApprovalMode,
  ExtensionSettings,
  ProviderProfile,
  ProviderProtocol,
  RemoteControlStatus,
  ScheduledTask,
  TaskSkill,
  ThemePreference,
} from '@/shared/types';
import { GlassSelect } from '@/ui/GlassSelect';
import { SailLogo } from '@/ui/SailLogo';

function uid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

interface TestResult {
  testing: boolean;
  ok?: boolean;
  latencyMs?: number;
  error?: string;
}

type OptionsTab = 'providers' | 'skills' | 'workflows' | 'safety' | 'language' | 'logs';

function readTabFromHash(): OptionsTab | null {
  const hash = window.location.hash.replace(/^#/, '').trim();
  if (
    hash === 'providers' ||
    hash === 'skills' ||
    hash === 'workflows' ||
    hash === 'safety' ||
    hash === 'language' ||
    hash === 'logs'
  ) {
    return hash;
  }
  return null;
}

const AI_LANGUAGE_SUGGESTIONS = [
  'Português (Brasil)',
  'Italiano',
  'Русский',
  'Tiếng Việt',
  'ไทย',
  'العربية',
  'Türkçe',
  '粤语',
];

export default function App() {
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const settingsRef = useRef<ExtensionSettings | null>(null);
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [tab, setTab] = useState<OptionsTab>(() => readTabFromHash() ?? 'providers');
  const [editing, setEditing] = useState<ProviderProfile | null>(null);
  const [editingSkill, setEditingSkill] = useState<TaskSkill | null>(null);
  const [editingSchedule, setEditingSchedule] = useState<ScheduledTask | null>(null);
  const [editingSuggestedModels, setEditingSuggestedModels] = useState<string[]>([]);
  const [mcpDiscovery, setMcpDiscovery] = useState<McpDiscoveryResult | null>(null);
  const [mcpLoading, setMcpLoading] = useState(false);
  const [mcpSampleCopied, setMcpSampleCopied] = useState(false);
  const [remoteStatus, setRemoteStatus] = useState<RemoteControlStatus | null>(null);
  const [remoteSnippetCopied, setRemoteSnippetCopied] = useState(false);
  const [remotePromptCopied, setRemotePromptCopied] = useState(false);
  const [showRemotePrompt, setShowRemotePrompt] = useState(false);
  const [pairCodeInput, setPairCodeInput] = useState('');
  const [pairError, setPairError] = useState<string | null>(null);
  const [scriptDomainsText, setScriptDomainsText] = useState('');
  const [scriptMaxKbText, setScriptMaxKbText] = useState('64');
  const [recorderState, setRecorderState] = useState<RecorderStateSnapshot | null>(null);
  const [recorderCopied, setRecorderCopied] = useState(false);
  const [runningScheduleId, setRunningScheduleId] = useState<string | null>(null);
  const skillImportInputRef = useRef<HTMLInputElement>(null);
  const [showKey, setShowKey] = useState(false);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [blockedDomainsText, setBlockedDomainsText] = useState('');
  const [maxStepsText, setMaxStepsText] = useState(String(MAX_STEPS_DEFAULT));
  const [cdpGranted, setCdpGranted] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [aiTargetLang, setAiTargetLang] = useState('');
  const [aiTranslating, setAiTranslating] = useState(false);
  const [aiTranslateError, setAiTranslateError] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const [showSetupPrompt, setShowSetupPrompt] = useState(false);

  const browserTag = useMemo(() => detectBrowserLanguageTag(), []);
  const detectedBuiltin = matchBuiltinLocale(browserTag) ?? 'en';
  const detectedLangLabel = getBuiltinLocaleLabel(detectedBuiltin);

  const { resolvedCode, resolvedLabel, t } = useMemo(() => {
    const resolved = resolveLocaleDictionary(
      settings?.locale ?? 'auto',
      settings?.customLanguagePacks ?? [],
      browserTag
    );
    return { ...resolved, t: createTranslator(resolved.dict) };
  }, [settings?.locale, settings?.customLanguagePacks, browserTag]);

  const localSetupPrompt = useMemo(
    () => getLocalAiSetupPrompt(resolvedCode, resolvedLabel),
    [resolvedCode, resolvedLabel]
  );

  const remoteMcpSetupPrompt = useMemo(
    () => getRemoteMcpSetupPrompt(resolvedCode),
    [resolvedCode]
  );

  async function handleCopySetupPrompt() {
    try {
      await navigator.clipboard.writeText(localSetupPrompt);
      setPromptCopied(true);
      flashSaved(t('aiSetupCopiedBtn'));
      setTimeout(() => setPromptCopied(false), 2200);
    } catch {
      setShowSetupPrompt(true);
    }
  }

  async function handleCopyRemoteSetupPrompt() {
    try {
      await navigator.clipboard.writeText(remoteMcpSetupPrompt);
      setRemotePromptCopied(true);
      flashSaved('已复制给本机 AI 的部署提示词');
      setTimeout(() => setRemotePromptCopied(false), 2200);
    } catch {
      setShowRemotePrompt(true);
    }
  }

  async function applyPairCode(rawInput: string) {
    const base = settingsRef.current ?? settings;
    if (!base) return;
    setPairError(null);
    try {
      const { baseUrl, token } = decodeBridgePairCode(rawInput);
      const next: ExtensionSettings = {
        ...base,
        remoteControl: {
          ...base.remoteControl,
          enabled: true,
          baseUrl,
          apiKey: token,
        },
        mcpBridge: {
          ...base.mcpBridge,
          baseUrl: base.mcpBridge.baseUrl || baseUrl,
          apiKey: base.mcpBridge.apiKey || token,
        },
      };
      await persist(next, '配对已导入，正在连接本机桥接…');
      setPairCodeInput('');
      const res = (await chrome.runtime.sendMessage({
        type: 'REMOTE_RECONNECT',
      } satisfies BackgroundRequest)) as { ok?: boolean; status?: RemoteControlStatus };
      if (res?.status) setRemoteStatus(res.status);
    } catch (err) {
      setPairError(err instanceof Error ? err.message : String(err));
    }
  }

  async function handlePastePairFromClipboard() {
    setPairError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        setPairError('剪贴板为空，请先复制桥接配对码或 Token');
        return;
      }
      setPairCodeInput(text.trim());
      await applyPairCode(text);
    } catch {
      setPairError('无法直接读取剪贴板，请将配对码手动粘贴到上方输入框后点击「配对并连接」');
    }
  }

  useEffect(() => {
    void loadSettings().then((s) => {
      settingsRef.current = s;
      setSettings(s);
      setBlockedDomainsText(s.safety.blockedDomains.join('\n'));
      setMaxStepsText(String(s.safety.maxSteps));
      setScriptDomainsText(s.scriptExecution.allowedDomains.join('\n'));
      setScriptMaxKbText(String(Math.round(s.scriptExecution.maxResultBytes / 1024)));
    });
    void loadActivityLogs().then(setLogs);
    void chrome.permissions
      ?.contains({ permissions: ['debugger'] })
      .then(setCdpGranted)
      .catch(() => {});

    const onScroll = () => setScrolled(window.scrollY > 8);
    const onHashChange = () => {
      const nextTab = readTabFromHash();
      if (nextTab) setTab(nextTab);
    };
    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area === 'local' && changes.anysail_settings_v1) {
        void loadSettings().then((s) => {
          settingsRef.current = s;
          setSettings(s);
        });
      }
    };
    const onBgEvent = (msg: {
      type?: string;
      status?: RemoteControlStatus;
      recorder?: RecorderStateSnapshot;
    }) => {
      if (msg?.type === 'REMOTE_STATUS_UPDATE' && msg.status) {
        setRemoteStatus(msg.status);
      }
      if (msg?.type === 'RECORDER_STATE_UPDATE' && msg.recorder) {
        setRecorderState(msg.recorder);
      }
    };
    void chrome.runtime
      .sendMessage({ type: 'REMOTE_GET_STATUS' } satisfies BackgroundRequest)
      .then((res: { ok?: boolean; status?: RemoteControlStatus }) => {
        if (res?.ok && res.status) setRemoteStatus(res.status);
      })
      .catch(() => {});
    void chrome.runtime
      .sendMessage({ type: 'RECORDER_GET_STATE' } satisfies BackgroundRequest)
      .then((res: { ok?: boolean; recorder?: RecorderStateSnapshot }) => {
        if (res?.ok && res.recorder) setRecorderState(res.recorder);
      })
      .catch(() => {});
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('hashchange', onHashChange);
    chrome.storage.onChanged.addListener(onStorageChange);
    chrome.runtime.onMessage.addListener(onBgEvent);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('hashchange', onHashChange);
      chrome.storage.onChanged.removeListener(onStorageChange);
      chrome.runtime.onMessage.removeListener(onBgEvent);
    };
  }, []);

  useEffect(() => {
    return subscribeTheme(settings?.theme ?? 'system');
  }, [settings?.theme]);

  function flashSaved(msg = '已保存') {
    setSavedNotice(msg);
    setTimeout(() => setSavedNotice(null), 2200);
  }

  function updateSettingsState(next: ExtensionSettings) {
    settingsRef.current = next;
    setSettings(next);
  }

  async function persist(next: ExtensionSettings, msg = '已保存') {
    settingsRef.current = next;
    setSettings(next);
    await saveSettings(next);
    flashSaved(msg);
  }

  function startFromPreset(preset: ProviderPreset) {
    setEditing({
      id: uid('prov'),
      name: preset.label,
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
      apiKey: '',
      model: preset.defaultModel,
      supportsVision: preset.supportsVision,
      temperature: 0.2,
    });
    setEditingSuggestedModels(preset.suggestedModels);
    setShowKey(false);
  }

  function startEdit(profile: ProviderProfile) {
    setEditing({ ...profile });
    const matched = PROVIDER_PRESETS.find((p) => p.baseUrl === profile.baseUrl);
    setEditingSuggestedModels(matched?.suggestedModels ?? []);
    setShowKey(false);
  }

  async function saveEditingProvider(e: React.FormEvent) {
    e.preventDefault();
    if (!settings || !editing) return;
    if (!editing.name.trim() || !editing.baseUrl.trim() || !editing.model.trim()) {
      return;
    }

    const exists = settings.providers.some((p) => p.id === editing.id);
    const nextProviders = exists
      ? settings.providers.map((p) => (p.id === editing.id ? editing : p))
      : [...settings.providers, editing];

    const nextActiveId = settings.activeProviderId ?? editing.id;
    await persist(
      {
        ...settings,
        providers: nextProviders,
        activeProviderId: nextActiveId,
      },
      exists ? '已更新模型' : '已添加模型'
    );
    setEditing(null);
  }

  async function deleteProvider(id: string) {
    if (!settings) return;
    const nextProviders = settings.providers.filter((p) => p.id !== id);
    const nextActive =
      settings.activeProviderId === id
        ? (nextProviders[0]?.id ?? null)
        : settings.activeProviderId;
    await persist(
      { ...settings, providers: nextProviders, activeProviderId: nextActive },
      '已移除模型'
    );
  }

  async function setActiveProvider(id: string) {
    if (!settings) return;
    await persist({ ...settings, activeProviderId: id }, '已设为默认');
  }

  async function runConnectionTest(profile: ProviderProfile) {
    setTestResults((prev) => ({ ...prev, [profile.id]: { testing: true } }));
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'PROVIDER_TEST',
        provider: profile,
      } satisfies BackgroundRequest)) as {
        ok: boolean;
        latencyMs?: number;
        error?: string;
      };
      setTestResults((prev) => ({
        ...prev,
        [profile.id]: {
          testing: false,
          ok: res.ok,
          latencyMs: res.latencyMs,
          error: res.error,
        },
      }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [profile.id]: {
          testing: false,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  }

  async function handleToggleCdp(enabled: boolean) {
    if (!settings) return;
    if (enabled) {
      try {
        const granted = await chrome.permissions.request({ permissions: ['debugger'] });
        setCdpGranted(granted);
        if (!granted) {
          flashSaved('未授权 debugger，保持默认模式');
          return;
        }
      } catch {
        flashSaved('当前环境不支持请求 debugger 权限');
        return;
      }
    }
    setSettings({
      ...settings,
      safety: { ...settings.safety, useCdpMode: enabled },
    });
  }

  function clampMaxSteps(raw: string, fallback = MAX_STEPS_DEFAULT): number {
    return normalizeMaxSteps(raw, fallback);
  }

  async function saveScriptExecutionSettings() {
    const base = settingsRef.current ?? settings;
    if (!base) return;
    const domains = Array.from(
      new Set(
        scriptDomainsText
          .split(/[\n,]/)
          .map(normalizeAllowedDomainEntry)
          .filter((d): d is string => Boolean(d))
      )
    );
    const kb = Number.parseInt(scriptMaxKbText.trim(), 10);
    const maxResultBytes = normalizeScriptMaxBytes(
      Number.isFinite(kb) ? kb * 1024 : base.scriptExecution.maxResultBytes,
      base.scriptExecution.maxResultBytes
    );
    setScriptDomainsText(domains.join('\n'));
    setScriptMaxKbText(String(Math.round(maxResultBytes / 1024)));
    await persist(
      {
        ...base,
        scriptExecution: {
          ...base.scriptExecution,
          allowedDomains: domains,
          maxResultBytes,
        },
      },
      '脚本提取白名单已保存'
    );
  }

  async function saveSafetySettings() {
    if (!settings) return;
    const domains = blockedDomainsText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const maxSteps = clampMaxSteps(maxStepsText, settings.safety.maxSteps);
    setMaxStepsText(String(maxSteps));
    await persist(
      {
        ...settings,
        safety: {
          ...settings.safety,
          maxSteps,
          blockedDomains: domains,
        },
      },
      '安全策略已保存'
    );
  }

  async function saveEditingSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!settings || !editingSkill) return;
    if (!editingSkill.name.trim() || !editingSkill.prompt.trim()) return;
    const exists = settings.skills.some((s) => s.id === editingSkill.id);
    const nextSkills = exists
      ? settings.skills.map((s) => (s.id === editingSkill.id ? editingSkill : s))
      : [editingSkill, ...settings.skills];
    await persist(
      { ...settings, skills: nextSkills },
      exists ? '已更新指令' : '已新建指令'
    );
    setEditingSkill(null);
  }

  async function deleteSkill(id: string) {
    if (!settings) return;
    await persist(
      { ...settings, skills: settings.skills.filter((s) => s.id !== id) },
      '已删除指令'
    );
  }

  async function resetDefaultSkills() {
    if (!settings) return;
    await persist(
      { ...settings, skills: DEFAULT_SKILLS.map((s) => ({ ...s })) },
      '已恢复默认指令'
    );
  }

  function handleExportSkills() {
    if (!settings) return;
    const bundle = buildSkillExportBundle(settings.skills);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anysail-skills-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportSkillsFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !settings) return;
    try {
      const text = await file.text();
      const { merged, addedCount, updatedCount } = parseAndMergeSkillBundle(
        text,
        settings.skills
      );
      await persist(
        { ...settings, skills: merged },
        `已导入指令（新增 ${addedCount}，更新 ${updatedCount}）`
      );
    } catch (err) {
      flashSaved(err instanceof Error ? err.message : '导入失败');
    }
  }

  async function refreshMcpTools(reload = false) {
    setMcpLoading(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: reload ? 'MCP_RELOAD' : 'MCP_LIST_TOOLS',
      } satisfies BackgroundRequest)) as McpDiscoveryResult;
      setMcpDiscovery(res);
      if (reload && res.ok) {
        flashSaved(`已发现 ${res.tools.length} 个 MCP 工具`);
      }
    } catch (err) {
      setMcpDiscovery({
        ok: false,
        servers: [],
        tools: [],
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setMcpLoading(false);
    }
  }

  useEffect(() => {
    if (tab === 'workflows' && settings && !mcpDiscovery && !mcpLoading) {
      void refreshMcpTools(false);
    }
  }, [tab, settings]);

  async function saveScheduleItem(e: React.FormEvent) {
    e.preventDefault();
    if (!settings || !editingSchedule) return;
    if (!editingSchedule.name.trim() || !editingSchedule.prompt.trim()) return;
    const exists = settings.scheduledTasks.some((s) => s.id === editingSchedule.id);
    const nextTasks = exists
      ? settings.scheduledTasks.map((s) =>
          s.id === editingSchedule.id ? editingSchedule : s
        )
      : [editingSchedule, ...settings.scheduledTasks];
    await persist(
      { ...settings, scheduledTasks: nextTasks },
      exists ? '已更新定时任务' : '已创建定时任务'
    );
    await chrome.runtime
      .sendMessage({ type: 'SCHEDULE_SYNC' } satisfies BackgroundRequest)
      .catch(() => {});
    setEditingSchedule(null);
  }

  async function toggleScheduleEnabled(taskId: string, enabled: boolean) {
    if (!settings) return;
    const nextTasks = settings.scheduledTasks.map((t) =>
      t.id === taskId ? { ...t, enabled } : t
    );
    await persist({ ...settings, scheduledTasks: nextTasks }, t('saved'));
    await chrome.runtime
      .sendMessage({ type: 'SCHEDULE_SYNC' } satisfies BackgroundRequest)
      .catch(() => {});
  }

  async function deleteScheduleTask(taskId: string) {
    if (!settings) return;
    const nextTasks = settings.scheduledTasks.filter((t) => t.id !== taskId);
    await persist({ ...settings, scheduledTasks: nextTasks }, '已删除定时任务');
    await chrome.runtime
      .sendMessage({ type: 'SCHEDULE_SYNC' } satisfies BackgroundRequest)
      .catch(() => {});
  }

  async function runScheduleNow(taskId: string) {
    setRunningScheduleId(taskId);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'SCHEDULE_RUN_NOW',
        taskId,
      } satisfies BackgroundRequest)) as { ok: boolean; error?: string };
      flashSaved(res?.ok ? '已在后台启动巡检' : res?.error || '启动失败');
    } catch (err) {
      flashSaved(err instanceof Error ? err.message : '启动失败');
    } finally {
      setTimeout(() => setRunningScheduleId(null), 1200);
    }
  }

  async function handleCopySampleMcpConfig() {
    try {
      await navigator.clipboard.writeText(SAMPLE_MCP_CONFIG_JSON);
      setMcpSampleCopied(true);
      flashSaved('已复制示例配置');
      setTimeout(() => setMcpSampleCopied(false), 2000);
    } catch {
      // Ignore
    }
  }

  async function handleCopyRemoteMcpSnippet() {
    try {
      await navigator.clipboard.writeText(buildMcpServerConfigSnippet());
      setRemoteSnippetCopied(true);
      flashSaved('已复制 MCP Server 配置');
      setTimeout(() => setRemoteSnippetCopied(false), 2000);
    } catch {
      // Ignore
    }
  }

  async function handleStartRecorder() {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'RECORDER_START',
      } satisfies BackgroundRequest)) as {
        ok?: boolean;
        recorder?: RecorderStateSnapshot;
        error?: string;
      };
      if (res?.ok && res.recorder) {
        setRecorderState(res.recorder);
        flashSaved('已开始录制，请在目标网页正常操作');
      } else {
        flashSaved(res?.error || '无法开始录制');
      }
    } catch (err) {
      flashSaved(err instanceof Error ? err.message : '无法开始录制');
    }
  }

  async function handleStopRecorder() {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'RECORDER_STOP',
      } satisfies BackgroundRequest)) as { ok?: boolean; recorder?: RecorderStateSnapshot };
      if (res?.recorder) setRecorderState(res.recorder);
      flashSaved('已完成录制');
    } catch {
      // Ignore
    }
  }

  async function handleClearRecorder() {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'RECORDER_CLEAR',
      } satisfies BackgroundRequest)) as { ok?: boolean; recorder?: RecorderStateSnapshot };
      if (res?.recorder) setRecorderState(res.recorder);
    } catch {
      // Ignore
    }
  }

  async function handleCopyRecordedBatch() {
    if (!recorderState) return;
    try {
      await navigator.clipboard.writeText(
        JSON.stringify(recorderState.batchPayload, null, 2)
      );
      setRecorderCopied(true);
      flashSaved('已复制 browser_run_batch 脚本 JSON');
      setTimeout(() => setRecorderCopied(false), 2000);
    } catch {
      // Ignore
    }
  }

  async function handleRemoteReconnect() {
    try {
      if (settingsRef.current) {
        await saveSettings(settingsRef.current);
      }
      const res = (await chrome.runtime.sendMessage({
        type: 'REMOTE_RECONNECT',
      } satisfies BackgroundRequest)) as { ok?: boolean; status?: RemoteControlStatus };
      if (res?.status) setRemoteStatus(res.status);
      flashSaved('已发起重连');
    } catch {
      // Ignore
    }
  }

  function exportLogs() {
    const blob = new Blob([JSON.stringify(logs, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anysail-logs-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleClearLogs() {
    await clearActivityLogs();
    setLogs([]);
    flashSaved(t('saved'));
  }

  async function handleLocaleChange(nextLocale: LocalePreference) {
    if (!settings) return;
    await persist({ ...settings, locale: nextLocale }, t('saved'));
  }

  async function handleThemeChange(nextTheme: ThemePreference) {
    if (!settings) return;
    await persist({ ...settings, theme: nextTheme }, t('saved'));
  }

  const themePref: ThemePreference = settings?.theme ?? 'system';
  const themeModeLabel =
    themePref === 'dark'
      ? t('themeDark')
      : themePref === 'light'
        ? t('themeLight')
        : t('themeSystem');

  async function handleGenerateLanguagePack(e?: React.FormEvent, explicitLang?: string) {
    e?.preventDefault();
    if (!settings) return;
    const target = (explicitLang ?? aiTargetLang).trim();
    if (!target || aiTranslating) return;

    if (settings.providers.length === 0) {
      setAiTranslateError(t('aiTranslateNeedModel'));
      return;
    }

    setAiTranslateError(null);
    setAiTranslating(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'I18N_GENERATE_PACK',
        targetLanguage: target,
        providerId: settings.activeProviderId ?? settings.providers[0]?.id,
      } satisfies BackgroundRequest)) as {
        ok: boolean;
        pack?: CustomLanguagePack;
        error?: string;
      };

      if (!res.ok || !res.pack) {
        setAiTranslateError(res.error ?? 'AI translation failed');
        return;
      }

      const nextPacks = [
        res.pack,
        ...settings.customLanguagePacks.filter((p) => p.code !== res.pack!.code),
      ];
      await persist(
        {
          ...settings,
          customLanguagePacks: nextPacks,
          locale: `custom:${res.pack.id}`,
        },
        t('aiTranslateSuccess', { name: res.pack.name })
      );
      setAiTargetLang('');
    } catch (err) {
      setAiTranslateError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiTranslating(false);
    }
  }

  async function handleDeleteLanguagePack(packId: string) {
    if (!settings) return;
    const nextPacks = settings.customLanguagePacks.filter((p) => p.id !== packId);
    const nextLocale: LocalePreference =
      settings.locale === `custom:${packId}` ? 'auto' : settings.locale;
    await persist(
      { ...settings, customLanguagePacks: nextPacks, locale: nextLocale },
      t('saved')
    );
  }

  function handleExportLanguagePack(pack: CustomLanguagePack) {
    const blob = new Blob([JSON.stringify(pack, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `anysail-locale-${pack.code}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!settings) {
    return (
      <div className="liquid-canvas flex min-h-screen items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" />
      </div>
    );
  }

  return (
    <div className="liquid-canvas min-h-screen text-[var(--text)]">
      {/* Sticky Apple Liquid Glass Navbar — always cleanly frosted over scrolled content */}
      <header
        className={`glass-nav-bar sticky top-0 z-20 transition-shadow duration-300 ${
          scrolled ? 'shadow-[0_1px_16px_rgba(0,0,0,0.06)]' : 'shadow-none'
        }`}
      >
        <div className="mx-auto flex max-w-[780px] flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-3">
            <SailLogo size={30} />
            <div>
              <h1 className="text-[17px] font-semibold tracking-[-0.02em] text-[var(--text)]">
                AnySail
              </h1>
              <p className="text-[11.5px] text-[var(--text-2)]">
                {t('optionsTagline')}
              </p>
            </div>
          </div>

          {/* Apple Segmented Glass Pill + Quick Theme Switcher */}
          <div className="flex items-center gap-2">
            <nav
              aria-label={t('settings')}
              className="glass-pill inline-flex items-center rounded-full p-1"
            >
              {(
                [
                  { id: 'providers', label: t('tabModels') },
                  { id: 'skills', label: t('tabSkills') },
                  { id: 'workflows', label: t('tabWorkflows') },
                  { id: 'safety', label: t('tabSafety') },
                  { id: 'language', label: t('tabLanguage') },
                  { id: 'logs', label: t('tabLogs') },
                ] as const
              ).map(({ id, label }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                    tab === id
                      ? 'bg-[var(--surface-active)] text-[var(--text)] shadow-[0_1px_4px_rgba(0,0,0,0.12)]'
                      : 'text-[var(--text-2)] hover:text-[var(--text)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>

            <button
              type="button"
              onClick={() => void handleThemeChange(nextThemePreference(themePref))}
              title={t('toggleThemeTooltip', { mode: themeModeLabel })}
              className="glass-pill flex h-9 w-9 items-center justify-center rounded-full text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)] transition-colors cursor-pointer"
            >
              {themePref === 'dark' ? (
                <Moon className="h-4 w-4" />
              ) : themePref === 'light' ? (
                <Sun className="h-4 w-4" />
              ) : (
                <Monitor className="h-4 w-4" />
              )}
            </button>
          </div>

          {savedNotice && (
            <div className="glass-pill fixed right-6 top-20 z-30 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--text)]">
              <Check className="h-3.5 w-3.5 text-[#30d158]" />
              {savedNotice}
            </div>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[780px] px-6 pb-14 pt-3 space-y-8">
        {tab === 'providers' && (
          <>
            {/* Calm Privacy Note */}
            <div className="glass-surface flex items-center gap-3 rounded-[20px] px-4 py-3 text-xs text-[var(--text-body)]">
              <ShieldCheck className="h-4 w-4 text-[var(--accent)] shrink-0" />
              <span>{t('privacyNote')}</span>
            </div>

            {/* Configured Providers — Unified Panel */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-[var(--text)] tabular-nums">
                  {t('connectedModels', { count: settings.providers.length })}
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    startFromPreset(PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1])
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-[#0071e3] px-3.5 py-1.5 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] transition-all cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('customAdd')}
                </button>
              </div>

              {settings.providers.length === 0 ? (
                <div className="glass-panel rounded-[22px] p-10 text-center text-xs text-[var(--text-2)]">
                  {t('noModelsYet')}
                </div>
              ) : (
                <div className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
                  {settings.providers.map((p) => {
                    const isActive =
                      settings.activeProviderId === p.id ||
                      (!settings.activeProviderId &&
                        settings.providers[0]?.id === p.id);
                    const test = testResults[p.id];
                    return (
                      <div key={p.id} className="p-4 transition-colors hover:bg-[var(--surface-hover)]">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                                {p.name}
                              </span>
                              <span className="rounded-full bg-[var(--fill)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-body)]">
                                {p.model}
                              </span>
                              {p.supportsVision && (
                                <span className="rounded-full bg-[#5e5ce6]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--indigo)]">
                                  {t('visionBadge')}
                                </span>
                              )}
                              {isActive && (
                                <span className="rounded-full bg-[#0071e3]/12 px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                                  {t('defaultBadge')}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--text-3)] font-mono truncate">
                              {p.baseUrl}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {!isActive && (
                              <button
                                type="button"
                                onClick={() => void setActiveProvider(p.id)}
                                className="rounded-full bg-[var(--fill)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] transition-colors cursor-pointer"
                              >
                                {t('setDefault')}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={test?.testing}
                              onClick={() => void runConnectionTest(p)}
                              className="inline-flex items-center gap-1 rounded-full bg-[var(--fill)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                            >
                              {test?.testing ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                              ) : (
                                <PlugZap className="h-3.5 w-3.5 text-[var(--accent)]" />
                              )}
                              {t('testConnection')}
                            </button>
                            <button
                              type="button"
                              onClick={() => startEdit(p)}
                              className="rounded-full p-2 text-[var(--text-2)] hover:bg-[var(--fill)] hover:text-[var(--text)] transition-colors cursor-pointer"
                              title="编辑"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteProvider(p.id)}
                              className="rounded-full p-2 text-[var(--text-2)] hover:bg-[#ff3b30]/10 hover:text-[#ff3b30] transition-colors cursor-pointer"
                              title="移除"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {test && !test.testing && (
                          <div
                            className={`mt-2.5 flex items-center gap-2 rounded-2xl px-3 py-2 text-xs tabular-nums ${
                              test.ok
                                ? 'bg-[#30d158]/12 text-[var(--success-text)]'
                                : 'bg-[#ff3b30]/10 text-[var(--danger-text)]'
                            }`}
                          >
                            {test.ok ? (
                              <>
                                <CheckCircle2 className="h-4 w-4 shrink-0" />
                                <span>{t('testSuccess', { ms: test.latencyMs ?? 0 })}</span>
                              </>
                            ) : (
                              <>
                                <XCircle className="h-4 w-4 shrink-0" />
                                <span className="break-all">{test.error}</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* AI Self-Service Local Connection Helper Card */}
            <section className="glass-panel rounded-[22px] p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0071e3]/12 text-[var(--accent)]">
                    <Terminal className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0 space-y-1">
                    <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                      {t('aiSetupHelperTitle')}
                    </h2>
                    <p className="text-xs leading-relaxed text-[var(--text-2)]">
                      {t('aiSetupHelperDesc')}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setShowSetupPrompt((v) => !v)}
                    className="rounded-full bg-[var(--fill)] px-3 py-1.5 text-xs font-medium text-[var(--text-body)] hover:bg-[var(--fill-hover)] transition-colors cursor-pointer"
                  >
                    {showSetupPrompt ? t('aiSetupHideToggle') : t('aiSetupPreviewToggle')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopySetupPrompt()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3] px-3.5 py-1.5 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] transition-all cursor-pointer"
                  >
                    {promptCopied ? (
                      <>
                        <Check className="h-3.5 w-3.5" />
                        <span>{t('aiSetupCopiedBtn')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>{t('aiSetupCopyBtn')}</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {showSetupPrompt && (
                <pre className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-2xl bg-[var(--fill)] p-3.5 font-mono text-[11px] leading-relaxed text-[var(--text-body)] select-all">
                  {localSetupPrompt}
                </pre>
              )}
            </section>

            {/* Quick-Add Presets — Categorized with Monogram Badges & Crisp Cards */}
            <section className="space-y-6">
              {(
                [
                  {
                    id: 'local' as const,
                    title: t('groupLocalTitle'),
                    subtitle: t('groupLocalSubtitle'),
                    cols: 'sm:grid-cols-3',
                  },
                  {
                    id: 'official' as const,
                    title: t('groupOfficialTitle'),
                    subtitle: t('groupOfficialSubtitle'),
                    cols: 'sm:grid-cols-2',
                  },
                  {
                    id: 'gateway' as const,
                    title: t('groupGatewayTitle'),
                    subtitle: t('groupGatewaySubtitle'),
                    cols: 'sm:grid-cols-3',
                  },
                ]
              ).map((group) => {
                const items = PROVIDER_PRESETS.filter((p) => p.category === group.id);
                return (
                  <div key={group.id} className="space-y-2.5">
                    <div className="px-1">
                      <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                        {group.title}
                      </h2>
                      <p className="text-[11px] text-[var(--text-2)]">{group.subtitle}</p>
                    </div>
                    <div className={`grid grid-cols-1 gap-2.5 ${group.cols}`}>
                      {items.map((preset) => (
                        <button
                          key={preset.key}
                          type="button"
                          onClick={() => startFromPreset(preset)}
                          className="glass-surface group flex items-start gap-3 rounded-[18px] p-3.5 text-left transition-all duration-200 hover:-translate-y-0.5 hover:bg-[var(--surface-hover-strong)] hover:shadow-[0_10px_28px_rgba(15,23,42,0.08)] cursor-pointer"
                        >
                          <div
                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl font-mono text-[11px] font-bold tracking-tight ${preset.accentTint}`}
                          >
                            {preset.shortMark}
                          </div>
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                                {preset.label}
                              </span>
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--fill)] text-[var(--accent)] transition-colors group-hover:bg-[#0071e3] group-hover:text-white">
                                <Plus className="h-3.5 w-3.5" />
                              </span>
                            </div>
                            <p className="line-clamp-2 text-[11px] leading-relaxed text-[var(--text-2)]">
                              {preset.description}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                              {preset.supportsVision && (
                                <span className="rounded-full bg-[#5e5ce6]/10 px-2 py-0.5 text-[10px] font-medium text-[var(--indigo)]">
                                  {t('visionBadge')}
                                </span>
                              )}
                              {!preset.requiresApiKey && (
                                <span className="rounded-full bg-[#30d158]/14 px-2 py-0.5 text-[10px] font-medium text-[var(--success-text)]">
                                  {t('noKeyBadge')}
                                </span>
                              )}
                              <span className="truncate font-mono text-[10px] text-[var(--text-3)]">
                                {preset.defaultModel}
                              </span>
                            </div>
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </section>
          </>
        )}

        {tab === 'skills' && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1">
              <div>
                <h2 className="text-[13px] font-semibold text-[var(--text)]">
                  {t('quickCommands')}
                </h2>
                <p className="text-xs text-[var(--text-2)]">
                  {t('skillsSubtitle')}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={skillImportInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleImportSkillsFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => skillImportInputRef.current?.click()}
                  className="glass-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--text-body)] hover:bg-[var(--surface-hover-strong)] cursor-pointer"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {t('importSkillsBtn')}
                </button>
                <button
                  type="button"
                  onClick={handleExportSkills}
                  className="glass-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--text-body)] hover:bg-[var(--surface-hover-strong)] cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t('exportSkillsBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => void resetDefaultSkills()}
                  className="glass-pill inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-[var(--text-body)] hover:bg-[var(--surface-hover-strong)] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('restoreDefaults')}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setEditingSkill({
                      id: uid('skill'),
                      name: '',
                      category: 'Custom',
                      description: '',
                      prompt: '',
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-[#0071e3] px-3.5 py-1.5 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('newSkillBtn')}
                </button>
              </div>
            </div>

            <div className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
              {settings.skills.map((skill) => {
                const vars = extractSkillVariables(skill.prompt);
                return (
                <div
                  key={skill.id}
                  className="flex items-start justify-between gap-4 p-4 hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[13px] font-semibold text-[var(--text)]">
                        {skill.name}
                      </span>
                      {skill.category && (
                        <span className="rounded-full bg-[var(--fill)] px-2 py-0.5 text-[10px] text-[var(--text-2)]">
                          {skill.category}
                        </span>
                      )}
                      {vars.map((v) => (
                        <span
                          key={v.name}
                          className="rounded-full bg-[#0071e3]/12 px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--accent)]"
                        >
                          {`{{${v.name}}}`}
                        </span>
                      ))}
                    </div>
                    <p className="text-xs text-[var(--text-2)]">{skill.description}</p>
                    <p className="line-clamp-2 pt-0.5 text-[11px] leading-relaxed text-[var(--text-3)]">
                      {skill.prompt}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setEditingSkill({ ...skill })}
                      className="rounded-full p-2 text-[var(--text-2)] hover:bg-[var(--fill)] hover:text-[var(--text)] cursor-pointer"
                      title={t('edit')}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteSkill(skill.id)}
                      className="rounded-full p-2 text-[var(--text-2)] hover:bg-[#ff3b30]/10 hover:text-[#ff3b30] cursor-pointer"
                      title={t('delete')}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          </section>
        )}

        {tab === 'workflows' && (
          <div className="space-y-8">
            {/* Section 0: External AI Takeover (AnySail as Browser MCP Server) */}
            <section className="glass-panel rounded-[22px] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0071e3]/14 text-[var(--accent)]">
                    <Radio className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                        {t('remoteControlTitle')}
                      </h2>
                      {settings.remoteControl.enabled && (
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${
                            remoteStatus?.busy
                              ? 'bg-[#5e5ce6]/16 text-[var(--indigo)]'
                              : remoteStatus?.connected
                                ? 'bg-[#30d158]/15 text-[var(--success-text)]'
                                : 'bg-[#ff9f0a]/15 text-[var(--warning-text)]'
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              remoteStatus?.busy
                                ? 'bg-[#5e5ce6] animate-pulse'
                                : remoteStatus?.connected
                                  ? 'bg-[#30d158]'
                                  : 'bg-[#ff9f0a]'
                            }`}
                          />
                          <span>
                            {remoteStatus?.busy
                              ? `${t('remoteBusyBanner')}${remoteStatus.activeCommand ? ` (${remoteStatus.activeCommand})` : ''}`
                              : remoteStatus?.connected
                                ? t('remoteConnectedBadge')
                                : t('remoteDisconnectedBadge')}
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--text-2)]">
                      {t('remoteControlDesc')}
                    </p>
                  </div>
                </div>
                {settings.remoteControl.enabled && (
                  <button
                    type="button"
                    onClick={() => void handleRemoteReconnect()}
                    className="glass-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-hover-strong)] cursor-pointer shrink-0"
                  >
                    <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>{t('remoteReconnectBtn')}</span>
                  </button>
                )}
              </div>

              <div className="space-y-2">
                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-[var(--fill-subtle)] px-4 py-3">
                  <span className="text-xs font-medium text-[var(--text)]">
                    {t('remoteEnableLabel')}
                  </span>
                  <input
                    type="checkbox"
                    checked={settings.remoteControl.enabled}
                    onChange={(e) =>
                      void persist(
                        {
                          ...settings,
                          remoteControl: {
                            ...settings.remoteControl,
                            enabled: e.target.checked,
                          },
                        },
                        t('saved')
                      )
                    }
                    className="h-4 w-4 accent-[#0071e3]"
                  />
                </label>

                <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-[var(--fill-subtle)] px-4 py-2.5">
                  <span className="text-xs text-[var(--text-body)]">
                    {t('remoteAllowDelegateLabel')}
                  </span>
                  <input
                    type="checkbox"
                    checked={settings.remoteControl.allowTaskDelegation}
                    onChange={(e) => {
                      const base = settingsRef.current ?? settings;
                      void persist(
                        {
                          ...base,
                          remoteControl: {
                            ...base.remoteControl,
                            allowTaskDelegation: e.target.checked,
                          },
                        },
                        t('saved')
                      );
                    }}
                    className="h-4 w-4 accent-[#0071e3]"
                  />
                </label>
              </div>

              {/* One-click AI Auto-Setup Prompt */}
              <div className="rounded-2xl bg-[#0071e3]/7 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5 min-w-0 flex-1">
                    <div className="text-xs font-semibold text-[var(--text)]">
                      不懂命令行？把提示词发给本机 AI 自动装好并配对
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-2)]">
                      直接发给 Codex、Claude Code、Cursor、Antigravity 等本机 AI，它会自动启动桥接、写好自己的 MCP 配置并吐出一行配对码。
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowRemotePrompt((v) => !v)}
                      className="rounded-full bg-[var(--fill)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-2)] hover:bg-[var(--fill-hover)] hover:text-[var(--text)] cursor-pointer"
                    >
                      {showRemotePrompt ? '收起' : '预览'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyRemoteSetupPrompt()}
                      className="inline-flex items-center gap-1 rounded-full bg-[#0071e3] px-3 py-1 text-[11px] font-medium text-white hover:bg-[#0062c4] cursor-pointer"
                    >
                      {remotePromptCopied ? (
                        <>
                          <Check className="h-3 w-3" />
                          <span>已复制</span>
                        </>
                      ) : (
                        <>
                          <Sparkles className="h-3 w-3" />
                          <span>复制给本机 AI</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                {showRemotePrompt && (
                  <pre className="max-h-52 overflow-y-auto whitespace-pre-wrap rounded-xl bg-[var(--surface-solid)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-body)]">
                    {remoteMcpSetupPrompt}
                  </pre>
                )}
              </div>

              {/* Quick Single-Line Pair Code Import */}
              <div className="space-y-1.5 rounded-2xl bg-[var(--fill-subtle)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text)]">
                    一键配对（粘贴配对码自动填入并连接）
                  </span>
                  <button
                    type="button"
                    onClick={() => void handlePastePairFromClipboard()}
                    className="rounded-full bg-[var(--fill)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--accent)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  >
                    从剪贴板粘贴配对
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={pairCodeInput}
                    onChange={(e) => {
                      setPairCodeInput(e.target.value);
                      if (pairError) setPairError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && pairCodeInput.trim()) {
                        e.preventDefault();
                        void applyPairCode(pairCodeInput);
                      }
                    }}
                    placeholder="粘贴 anysail-pair://v1/...、bridge.json 或本机 Token"
                    className="min-w-0 flex-1 rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                  <button
                    type="button"
                    disabled={!pairCodeInput.trim()}
                    onClick={() => void applyPairCode(pairCodeInput)}
                    className="rounded-full bg-[#0071e3] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#0062c4] disabled:opacity-45 cursor-pointer shrink-0"
                  >
                    配对并连接
                  </button>
                </div>
                {pairError && (
                  <p className="text-[11px] text-[var(--danger-text)]">{pairError}</p>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-2)]">
                    Chrome 实例名称（多开路由用）
                  </label>
                  <input
                    type="text"
                    value={settings.remoteControl.profileName ?? 'default'}
                    onChange={(e) => {
                      const base = settingsRef.current ?? settings;
                      updateSettingsState({
                        ...base,
                        remoteControl: {
                          ...base.remoteControl,
                          profileName: e.target.value,
                        },
                      });
                    }}
                    onBlur={(e) => {
                      const base = settingsRef.current ?? settings;
                      const value = e.target.value.trim() || 'default';
                      void persist(
                        {
                          ...base,
                          remoteControl: {
                            ...base.remoteControl,
                            profileName: value,
                          },
                        },
                        t('saved')
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    placeholder="例如 daily 或 work"
                    className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-2)]">
                    Bridge Base URL
                  </label>
                  <input
                    type="url"
                    value={settings.remoteControl.baseUrl}
                    onChange={(e) => {
                      const base = settingsRef.current ?? settings;
                      updateSettingsState({
                        ...base,
                        remoteControl: {
                          ...base.remoteControl,
                          baseUrl: e.target.value,
                        },
                      });
                    }}
                    onBlur={(e) => {
                      const base = settingsRef.current ?? settings;
                      const value = e.target.value.trim() || 'http://127.0.0.1:4319/v1';
                      void persist(
                        {
                          ...base,
                          remoteControl: {
                            ...base.remoteControl,
                            baseUrl: value,
                          },
                        },
                        t('saved')
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-2)]">
                    Bridge Token（留空则复用下方 MCP 或本地 CLI Token）
                  </label>
                  <input
                    type="password"
                    value={settings.remoteControl.apiKey}
                    onChange={(e) => {
                      const base = settingsRef.current ?? settings;
                      updateSettingsState({
                        ...base,
                        remoteControl: {
                          ...base.remoteControl,
                          apiKey: e.target.value,
                        },
                      });
                    }}
                    onBlur={(e) => {
                      const base = settingsRef.current ?? settings;
                      const value = e.target.value.trim();
                      void persist(
                        {
                          ...base,
                          remoteControl: {
                            ...base.remoteControl,
                            apiKey: value,
                          },
                        },
                        t('saved')
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder="填写 ~/.anysail/bridge.json 中的 token"
                    className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>
              </div>

              {remoteStatus?.lastError && settings.remoteControl.enabled && (
                <div className="rounded-2xl bg-[#ff9f0a]/12 px-3.5 py-2 text-xs text-[var(--warning-text)]">
                  {remoteStatus.lastError}
                </div>
              )}

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--text-2)]">
                    接入 Codex / Claude Code / Cursor / Antigravity 的 MCP Server 配置
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyRemoteMcpSnippet()}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--fill)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-body)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  >
                    {remoteSnippetCopied ? (
                      <>
                        <Check className="h-3 w-3 text-[#30d158]" />
                        <span>{t('copied')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>{t('copy')}</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-2xl bg-[var(--fill-subtle)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-body)]">
                  {buildMcpServerConfigSnippet()}
                </pre>
              </div>
            </section>

            {/* Section 0.5: Structured Script Extraction Guardrails */}
            <section className="glass-panel rounded-[22px] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#30d158]/14 text-[var(--success-text)]">
                    <Terminal className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                      页面结构化脚本提取（browser_eval_extract）
                    </h2>
                    <p className="text-xs leading-relaxed text-[var(--text-2)]">
                      允许外部 MCP 或批量动作序列在白名单域名内执行只读结构化提取，返回结果自动对密码、Token、银行卡号脱敏并限制大小。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void saveScriptExecutionSettings()}
                  className="rounded-full bg-[#0071e3] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0062c4] cursor-pointer shrink-0"
                >
                  保存白名单
                </button>
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-[var(--fill-subtle)] px-4 py-3">
                <span className="text-xs font-medium text-[var(--text)]">
                  开启页面结构化脚本提取（默认关闭，仅对下方白名单域名放行）
                </span>
                <input
                  type="checkbox"
                  checked={settings.scriptExecution.enabled}
                  onChange={(e) => {
                    const base = settingsRef.current ?? settings;
                    void persist(
                      {
                        ...base,
                        scriptExecution: {
                          ...base.scriptExecution,
                          enabled: e.target.checked,
                        },
                      },
                      t('saved')
                    );
                  }}
                  className="h-4 w-4 accent-[#0071e3]"
                />
              </label>

              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1 sm:col-span-2">
                  <label className="text-[11px] font-medium text-[var(--text-2)]">
                    允许提取的域名白名单（每行一个，自动包含子域名，黑名单域名始终优先拦截）
                  </label>
                  <textarea
                    rows={3}
                    value={scriptDomainsText}
                    onChange={(e) => setScriptDomainsText(e.target.value)}
                    onBlur={() => void saveScriptExecutionSettings()}
                    placeholder={'goofish.com\ntaobao.com\njd.com'}
                    className="w-full rounded-2xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-2)]">
                    单次返回大小上限（KB，4 到 256）
                  </label>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={4}
                    max={256}
                    value={scriptMaxKbText}
                    onChange={(e) => setScriptMaxKbText(e.target.value)}
                    onBlur={() => void saveScriptExecutionSettings()}
                    className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs tabular-nums text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                  <p className="text-[10.5px] text-[var(--text-3)]">
                    默认 64 KB，超出自动安全截断数组并保留结构提示。
                  </p>
                </div>
              </div>
            </section>

            {/* Section 0.6: Action Recorder -> Deterministic browser_run_batch JSON */}
            <section className="glass-panel rounded-[22px] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#ff3b30]/12 text-[#ff3b30]">
                    <Play className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                        操作录制（一键生成 browser_run_batch 脚本）
                      </h2>
                      {recorderState?.active && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-[#ff3b30]/14 px-2 py-0.5 text-[10.5px] font-medium text-[#ff3b30]">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#ff3b30] animate-pulse" />
                          录制中
                        </span>
                      )}
                    </div>
                    <p className="text-xs leading-relaxed text-[var(--text-2)]">
                      在目标网页正常演示一遍点击、输入、滚动与框选商品卡片（自动跳过密码等敏感输入），直接生成可供 MCP 复用的批量动作 JSON，免去手写选择器。
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {recorderState?.active ? (
                    <button
                      type="button"
                      onClick={() => void handleStopRecorder()}
                      className="rounded-full bg-[#ff3b30] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#e03228] cursor-pointer"
                    >
                      停止录制
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void handleStartRecorder()}
                      className="rounded-full bg-[#0071e3] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#0062c4] cursor-pointer"
                    >
                      开始录制当前网页
                    </button>
                  )}
                  {(recorderState?.batchPayload.steps.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleClearRecorder()}
                      className="rounded-full bg-[var(--fill)] px-3 py-1.5 text-xs font-medium text-[var(--text-2)] hover:bg-[var(--fill-hover)] cursor-pointer"
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>

              {(recorderState?.batchPayload.steps.length ?? 0) > 0 && recorderState && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-[var(--text-2)]">
                      已生成 {recorderState.batchPayload.steps.length} 步批量动作序列（可直接作为 browser_run_batch 入参）
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyRecordedBatch()}
                      className="inline-flex items-center gap-1 rounded-full bg-[var(--fill)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-body)] hover:bg-[var(--fill-hover)] cursor-pointer"
                    >
                      {recorderCopied ? (
                        <>
                          <Check className="h-3 w-3 text-[#30d158]" />
                          <span>{t('copied')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>复制 Batch JSON</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="max-h-60 overflow-auto rounded-2xl bg-[var(--fill-subtle)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-body)]">
                    {JSON.stringify(recorderState.batchPayload, null, 2)}
                  </pre>
                </div>
              )}
            </section>

            {/* Section 1: Scheduled Monitors (chrome.alarms) */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Clock className="h-4 w-4 text-[var(--accent)]" />
                    <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                      {t('scheduledTasksTitle')}
                    </h2>
                  </div>
                  <p className="text-xs text-[var(--text-2)]">
                    {t('scheduledTasksDesc')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setEditingSchedule({
                      id: uid('sched'),
                      name: '',
                      prompt: settings.skills[0]?.prompt ?? '',
                      skillId: settings.skills[0]?.id,
                      intervalMinutes: 60,
                      enabled: true,
                      notifyOnComplete: true,
                      createdAt: Date.now(),
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-[#0071e3] px-3.5 py-1.5 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t('newScheduleBtn')}
                </button>
              </div>

              {settings.scheduledTasks.length === 0 ? (
                <div className="glass-panel rounded-[22px] p-8 text-center text-xs text-[var(--text-2)]">
                  {t('noSchedulesYet')}
                </div>
              ) : (
                <div className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
                  {settings.scheduledTasks.map((task) => (
                    <div
                      key={task.id}
                      className="flex flex-wrap items-start justify-between gap-3 p-4 hover:bg-[var(--surface-hover)] transition-colors"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-semibold text-[var(--text)]">
                            {task.name}
                          </span>
                          <span className="rounded-full bg-[var(--fill)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-2)] tabular-nums">
                            每 {task.intervalMinutes >= 60 && task.intervalMinutes % 60 === 0
                              ? `${task.intervalMinutes / 60} 小时`
                              : `${task.intervalMinutes} 分钟`}
                          </span>
                          {task.notifyOnComplete && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#0071e3]/12 px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                              <Bell className="h-2.5 w-2.5" />
                              桌面通知
                            </span>
                          )}
                          {task.lastStatus && (
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                task.lastStatus === 'ok'
                                  ? 'bg-[#30d158]/15 text-[var(--success-text)]'
                                  : task.lastStatus === 'error'
                                    ? 'bg-[#ff3b30]/12 text-[var(--danger-text)]'
                                    : 'bg-[var(--fill)] text-[var(--text-2)]'
                              }`}
                            >
                              {task.lastStatus}
                            </span>
                          )}
                        </div>
                        <p className="line-clamp-2 text-xs text-[var(--text-2)]">
                          {task.prompt}
                        </p>
                        {task.lastRunAt && (
                          <p className="text-[11px] text-[var(--text-3)] tabular-nums">
                            上次执行：{new Date(task.lastRunAt).toLocaleString()}
                            {task.lastSummary ? ` — ${task.lastSummary.slice(0, 90)}` : ''}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="checkbox"
                          checked={task.enabled}
                          onChange={(e) =>
                            void toggleScheduleEnabled(task.id, e.target.checked)
                          }
                          title={task.enabled ? '已启用' : '已暂停'}
                          className="h-4 w-4 accent-[#0071e3] cursor-pointer"
                        />
                        <button
                          type="button"
                          disabled={runningScheduleId === task.id}
                          onClick={() => void runScheduleNow(task.id)}
                          title={t('runNowBtn')}
                          className="inline-flex items-center gap-1 rounded-full bg-[var(--fill)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] disabled:opacity-50 cursor-pointer"
                        >
                          {runningScheduleId === task.id ? (
                            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                          ) : (
                            <Play className="h-3 w-3 text-[var(--accent)]" />
                          )}
                          <span>{t('runNowBtn')}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingSchedule({ ...task })}
                          className="rounded-full p-2 text-[var(--text-2)] hover:bg-[var(--fill)] hover:text-[var(--text)] cursor-pointer"
                          title={t('edit')}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteScheduleTask(task.id)}
                          className="rounded-full p-2 text-[var(--text-2)] hover:bg-[#ff3b30]/10 hover:text-[#ff3b30] cursor-pointer"
                          title={t('delete')}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Section 2: Local MCP Bridge */}
            <section className="glass-panel rounded-[22px] p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#5e5ce6]/14 text-[var(--indigo)]">
                    <Blocks className="h-4.5 w-4.5" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                      {t('mcpBridgeTitle')}
                    </h2>
                    <p className="text-xs leading-relaxed text-[var(--text-2)]">
                      {t('mcpBridgeDesc')}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={mcpLoading}
                  onClick={() => void refreshMcpTools(true)}
                  className="glass-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-hover-strong)] disabled:opacity-50 cursor-pointer shrink-0"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-[var(--accent)] ${mcpLoading ? 'animate-spin' : ''}`}
                  />
                  <span>{t('mcpReloadBtn')}</span>
                </button>
              </div>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl bg-[var(--fill-subtle)] px-4 py-3">
                <span className="text-xs font-medium text-[var(--text)]">
                  {t('mcpEnableLabel')}
                </span>
                <input
                  type="checkbox"
                  checked={settings.mcpBridge.enabled}
                  onChange={(e) =>
                    void persist(
                      {
                        ...settings,
                        mcpBridge: {
                          ...settings.mcpBridge,
                          enabled: e.target.checked,
                        },
                      },
                      t('saved')
                    )
                  }
                  className="h-4 w-4 accent-[#0071e3]"
                />
              </label>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-2)]">
                    Bridge Base URL
                  </label>
                  <input
                    type="url"
                    value={settings.mcpBridge.baseUrl}
                    onChange={(e) => {
                      const base = settingsRef.current ?? settings;
                      updateSettingsState({
                        ...base,
                        mcpBridge: {
                          ...base.mcpBridge,
                          baseUrl: e.target.value,
                        },
                      });
                    }}
                    onBlur={(e) => {
                      const base = settingsRef.current ?? settings;
                      const value = e.target.value.trim() || 'http://127.0.0.1:4319/v1';
                      void persist(
                        {
                          ...base,
                          mcpBridge: {
                            ...base.mcpBridge,
                            baseUrl: value,
                          },
                        },
                        t('saved')
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-[var(--text-2)]">
                    Bridge Token（留空则自动复用本机 CLI Token）
                  </label>
                  <input
                    type="password"
                    value={settings.mcpBridge.apiKey}
                    onChange={(e) => {
                      const base = settingsRef.current ?? settings;
                      updateSettingsState({
                        ...base,
                        mcpBridge: {
                          ...base.mcpBridge,
                          apiKey: e.target.value,
                        },
                      });
                    }}
                    onBlur={(e) => {
                      const base = settingsRef.current ?? settings;
                      const value = e.target.value.trim();
                      void persist(
                        {
                          ...base,
                          mcpBridge: {
                            ...base.mcpBridge,
                            apiKey: value,
                          },
                        },
                        t('saved')
                      );
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    placeholder="自动读取 ~/.anysail/bridge.json"
                    className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>
              </div>

              {mcpDiscovery?.error && (
                <div className="rounded-2xl bg-[#ff3b30]/10 px-3.5 py-2.5 text-xs text-[var(--danger-text)]">
                  {mcpDiscovery.error}
                </div>
              )}

              {mcpDiscovery?.ok && (
                <div className="space-y-2.5">
                  {mcpDiscovery.servers.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {mcpDiscovery.servers.map((srv) => (
                        <span
                          key={srv.name}
                          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium ${
                            srv.status === 'connected'
                              ? 'bg-[#30d158]/15 text-[var(--success-text)]'
                              : srv.status === 'error'
                                ? 'bg-[#ff3b30]/12 text-[var(--danger-text)]'
                                : 'bg-[var(--fill)] text-[var(--text-2)]'
                          }`}
                        >
                          <span>{srv.name}</span>
                          <span className="tabular-nums opacity-80">
                            ({srv.toolCount})
                          </span>
                        </span>
                      ))}
                    </div>
                  )}

                  {mcpDiscovery.tools.length === 0 ? (
                    <div className="rounded-2xl bg-[var(--fill-subtle)] p-4 text-xs text-[var(--text-2)]">
                      {t('mcpNoToolsYet')}
                    </div>
                  ) : (
                    <div className="max-h-56 overflow-y-auto rounded-2xl bg-[var(--fill-subtle)] divide-y divide-[var(--hairline)]">
                      {mcpDiscovery.tools.map((tool) => (
                        <div
                          key={tool.fullName}
                          className="flex items-start justify-between gap-3 px-3.5 py-2.5"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11.5px] font-medium text-[var(--text)]">
                                {tool.server}.{tool.name}
                              </span>
                              <span
                                className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-medium ${
                                  tool.riskLevel === 'high'
                                    ? 'bg-[#ff3b30]/12 text-[var(--danger-text)]'
                                    : 'bg-[#30d158]/15 text-[var(--success-text)]'
                                }`}
                              >
                                {tool.riskLevel === 'high' ? '需确认' : '只读'}
                              </span>
                            </div>
                            <p className="truncate text-[11px] text-[var(--text-2)]">
                              {tool.description}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-1.5 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-[var(--text-2)]">
                    ~/.anysail/mcp.json 示例配置
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopySampleMcpConfig()}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--fill)] px-2.5 py-1 text-[10.5px] font-medium text-[var(--text-body)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  >
                    {mcpSampleCopied ? (
                      <>
                        <Check className="h-3 w-3 text-[#30d158]" />
                        <span>{t('copied')}</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>{t('copy')}</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="overflow-x-auto rounded-2xl bg-[var(--fill-subtle)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-body)]">
                  {SAMPLE_MCP_CONFIG_JSON}
                </pre>
              </div>
            </section>
          </div>
        )}

        {tab === 'safety' && (
          <div className="space-y-6">
            {/* Approval Policy */}
            <section className="glass-panel rounded-[22px] p-5 space-y-3.5">
              <div>
                <h2 className="text-[13px] font-semibold text-[var(--text)]">
                  {t('approvalPolicyTitle')}
                </h2>
                <p className="mt-0.5 text-xs text-[var(--text-2)]">
                  {t('approvalPolicyDesc')}
                </p>
              </div>

              <div className="grid gap-2 sm:grid-cols-3">
                {(
                  [
                    {
                      value: 'high-only',
                      title: t('policyHighOnlyTitle'),
                      desc: t('policyHighOnlyDesc'),
                    },
                    {
                      value: 'medium-and-high',
                      title: t('policyMediumHighTitle'),
                      desc: t('policyMediumHighDesc'),
                    },
                    {
                      value: 'always-ask',
                      title: t('policyStrictTitle'),
                      desc: t('policyStrictDesc'),
                    },
                  ] as Array<{ value: ApprovalMode; title: string; desc: string }>
                ).map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() =>
                      setSettings({
                        ...settings,
                        safety: { ...settings.safety, approvalMode: item.value },
                      })
                    }
                    className={`rounded-2xl p-3.5 text-left transition-all cursor-pointer ${
                      settings.safety.approvalMode === item.value
                        ? 'bg-[#0071e3]/10 ring-1.5 ring-[#0071e3]'
                        : 'bg-[var(--fill-subtle)] hover:bg-[var(--fill)]'
                    }`}
                  >
                    <div className="text-xs font-semibold text-[var(--text)]">
                      {item.title}
                    </div>
                    <div className="mt-1 text-[11px] leading-relaxed text-[var(--text-2)]">
                      {item.desc}
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {/* Automation Toggles — Unified Panel */}
            <section className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
              <label className="flex cursor-pointer items-center justify-between gap-4 px-5 py-4 hover:bg-[var(--surface-hover)] transition-colors">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <Cpu className="h-3.5 w-3.5 text-[var(--indigo)]" />
                    <span className="text-xs font-semibold text-[var(--text)]">
                      {t('cdpModeTitle')}
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        cdpGranted
                          ? 'bg-[#30d158]/15 text-[var(--success-text)]'
                          : 'bg-[var(--fill)] text-[var(--text-2)]'
                      }`}
                    >
                      {cdpGranted ? t('cdpGranted') : t('cdpOnDemand')}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-2)]">
                    {t('cdpModeDesc')}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={settings.safety.useCdpMode}
                  onChange={(e) => void handleToggleCdp(e.target.checked)}
                  className="h-4 w-4 accent-[#0071e3]"
                />
              </label>

              {[
                {
                  key: 'useTabGroup' as const,
                  title: t('toggleTabGroupTitle'),
                  desc: t('toggleTabGroupDesc'),
                },
                {
                  key: 'showPageOverlay' as const,
                  title: t('toggleOverlayTitle'),
                  desc: t('toggleOverlayDesc'),
                },
                {
                  key: 'highlightElements' as const,
                  title: t('toggleHighlightTitle'),
                  desc: t('toggleHighlightDesc'),
                },
                {
                  key: 'includeScreenshot' as const,
                  title: t('toggleScreenshotTitle'),
                  desc: t('toggleScreenshotDesc'),
                },
              ].map((toggle) => (
                <label
                  key={toggle.key}
                  className="flex cursor-pointer items-center justify-between gap-4 px-5 py-3.5 hover:bg-[var(--surface-hover)] transition-colors"
                >
                  <div>
                    <div className="text-xs font-medium text-[var(--text)]">
                      {toggle.title}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--text-2)]">
                      {toggle.desc}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.safety[toggle.key]}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        safety: {
                          ...settings.safety,
                          [toggle.key]: e.target.checked,
                        },
                      })
                    }
                    className="h-4 w-4 accent-[#0071e3]"
                  />
                </label>
              ))}
            </section>

            {/* Limits, Blocklist & System Prompt */}
            <section className="glass-panel rounded-[22px] p-5 space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-[var(--text)]">
                    {t('maxStepsLabel')}
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={MAX_STEPS_MAX}
                      value={maxStepsText}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setMaxStepsText(raw);
                        const parsed = Number.parseInt(raw.trim(), 10);
                        if (
                          !Number.isNaN(parsed) &&
                          (parsed === 0 || (parsed >= 5 && parsed <= MAX_STEPS_MAX))
                        ) {
                          setSettings({
                            ...settings,
                            safety: {
                              ...settings.safety,
                              maxSteps: parsed,
                            },
                          });
                        }
                      }}
                      onBlur={() => {
                        const clamped = clampMaxSteps(maxStepsText, settings.safety.maxSteps);
                        setMaxStepsText(String(clamped));
                        if (clamped !== settings.safety.maxSteps) {
                          setSettings({
                            ...settings,
                            safety: {
                              ...settings.safety,
                              maxSteps: clamped,
                            },
                          });
                        }
                      }}
                      className="w-24 rounded-xl bg-[var(--fill)] px-3 py-2 text-xs tabular-nums text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      {MAX_STEPS_PRESETS.map((preset) => {
                        const active = settings.safety.maxSteps === preset;
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => {
                              setMaxStepsText(String(preset));
                              setSettings({
                                ...settings,
                                safety: {
                                  ...settings.safety,
                                  maxSteps: preset,
                                },
                              });
                            }}
                            className={`rounded-full px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#0071e3] text-white'
                                : 'bg-[var(--fill)] text-[var(--text-2)] hover:bg-[var(--surface-hover-strong)] hover:text-[var(--text)]'
                            }`}
                          >
                            {preset === 0 ? t('maxStepsUnlimited') : preset}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <p className="text-[11px] text-[var(--text-3)]">
                    {t('maxStepsHint')}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-[var(--text)]">
                    {t('blockedDomainsLabel')}
                  </label>
                  <textarea
                    rows={4}
                    value={blockedDomainsText}
                    onChange={(e) => setBlockedDomainsText(e.target.value)}
                    placeholder="1password.com&#10;bank.example.com"
                    className="w-full rounded-2xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-[var(--text)]">
                  {t('extraPromptLabel')}
                </label>
                <textarea
                  rows={3}
                  value={settings.systemPromptExtra}
                  onChange={(e) =>
                    setSettings({ ...settings, systemPromptExtra: e.target.value })
                  }
                  placeholder={t('extraPromptPlaceholder')}
                  className="w-full rounded-2xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void saveSafetySettings()}
                  className="rounded-full bg-[#0071e3] px-5 py-2 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] transition-all cursor-pointer"
                >
                  {t('saveSafetyBtn')}
                </button>
              </div>
            </section>
          </div>
        )}

        {tab === 'language' && (
          <div className="space-y-6">
            {/* Appearance Theme Selector (System / Light / Dark) */}
            <section className="glass-panel rounded-[22px] p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0071e3]/14 text-[var(--accent)]">
                  {themePref === 'dark' ? (
                    <Moon className="h-4.5 w-4.5" />
                  ) : themePref === 'light' ? (
                    <Sun className="h-4.5 w-4.5" />
                  ) : (
                    <Monitor className="h-4.5 w-4.5" />
                  )}
                </div>
                <div className="space-y-0.5">
                  <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                    {t('appearanceTitle')}
                  </h2>
                  <p className="text-xs text-[var(--text-2)]">{t('appearanceDesc')}</p>
                </div>
              </div>

              <div className="inline-flex items-center gap-1 rounded-full bg-[var(--fill)] p-1">
                {(
                  [
                    { value: 'system', label: t('themeSystem'), Icon: Monitor },
                    { value: 'light', label: t('themeLight'), Icon: Sun },
                    { value: 'dark', label: t('themeDark'), Icon: Moon },
                  ] as const
                ).map(({ value, label, Icon }) => {
                  const active = themePref === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => void handleThemeChange(value)}
                      className={`inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                        active
                          ? 'bg-[var(--surface-active)] text-[var(--text)] shadow-[0_1px_4px_rgba(0,0,0,0.14)]'
                          : 'text-[var(--text-2)] hover:text-[var(--text)]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Built-in & Browser Auto Language Selector */}
            <section className="glass-panel rounded-[22px] p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0071e3]/12 text-[var(--accent)]">
                  <Globe className="h-4.5 w-4.5" />
                </div>
                <div className="space-y-0.5">
                  <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                    {t('languageTitle')}
                  </h2>
                  <p className="text-xs text-[var(--text-2)]">{t('languageDesc')}</p>
                </div>
              </div>

              <div className="max-w-md space-y-2">
                <GlassSelect
                  ariaLabel={t('languageTitle')}
                  value={settings.locale}
                  onChange={(val) => void handleLocaleChange(val as LocalePreference)}
                  options={[
                    {
                      value: 'auto',
                      label: t('languageAutoOption', { lang: detectedLangLabel }),
                    },
                    ...BUILTIN_LOCALE_OPTIONS.map((item) => ({
                      value: item.code,
                      label: item.nativeName,
                      subtitle: item.code,
                    })),
                    ...settings.customLanguagePacks.map((pack) => ({
                      value: `custom:${pack.id}`,
                      label: pack.name,
                      subtitle: pack.code,
                      badge: t('aiGeneratedBadge'),
                    })),
                  ]}
                  triggerClassName="rounded-xl bg-[var(--fill)] px-3.5 py-2.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--fill-hover)]"
                />
                <div className="text-[11px] text-[var(--text-3)]">
                  {t('detectedBrowserLang', { lang: `${detectedLangLabel} (${browserTag})` })}
                </div>
              </div>
            </section>

            {/* AI Live Translation Pack Generator */}
            <section className="glass-panel rounded-[22px] p-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#5e5ce6]/12 text-[var(--indigo)]">
                  <Sparkles className="h-4.5 w-4.5" />
                </div>
                <div className="space-y-0.5">
                  <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                    {t('aiTranslateTitle')}
                  </h2>
                  <p className="text-xs leading-relaxed text-[var(--text-2)]">
                    {t('aiTranslateDesc')}
                  </p>
                </div>
              </div>

              <form
                onSubmit={(e) => void handleGenerateLanguagePack(e)}
                className="space-y-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={aiTargetLang}
                    disabled={aiTranslating}
                    onChange={(e) => setAiTargetLang(e.target.value)}
                    placeholder={t('aiTranslateTargetPlaceholder')}
                    className="min-w-[220px] flex-1 rounded-full bg-[var(--fill)] px-4 py-2 text-xs text-[var(--text)] placeholder:text-[var(--text-3)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25 disabled:opacity-60"
                  />
                  <button
                    type="submit"
                    disabled={aiTranslating || !aiTargetLang.trim()}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3] px-4 py-2 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] disabled:opacity-50 transition-all cursor-pointer"
                  >
                    {aiTranslating ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>{t('aiTranslateGenerating')}</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>{t('aiTranslateGenerateBtn')}</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {AI_LANGUAGE_SUGGESTIONS.map((lang) => (
                    <button
                      key={lang}
                      type="button"
                      disabled={aiTranslating}
                      onClick={() => setAiTargetLang(lang)}
                      className="rounded-full bg-[var(--fill)] px-2.5 py-1 text-[11px] text-[var(--text-body)] hover:bg-[var(--fill-hover)] disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {lang}
                    </button>
                  ))}
                </div>

                {aiTranslateError && (
                  <div className="rounded-2xl bg-[#ff3b30]/10 px-3.5 py-2 text-xs text-[var(--danger-text)]">
                    {aiTranslateError}
                  </div>
                )}
              </form>
            </section>

            {/* Saved AI Custom Language Packs */}
            <section className="space-y-2.5">
              <h3 className="px-1 text-[13px] font-semibold text-[var(--text)] tabular-nums">
                {t('customPacksTitle', { count: settings.customLanguagePacks.length })}
              </h3>
              {settings.customLanguagePacks.length === 0 ? (
                <div className="glass-panel rounded-[22px] p-7 text-center text-xs text-[var(--text-2)]">
                  {t('customPacksEmpty')}
                </div>
              ) : (
                <div className="glass-panel overflow-hidden rounded-[22px] divide-y divide-[var(--hairline)]">
                  {settings.customLanguagePacks.map((pack) => {
                    const isActive = settings.locale === `custom:${pack.id}`;
                    return (
                      <div
                        key={pack.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 hover:bg-[var(--surface-hover)] transition-colors"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-[var(--text)]">
                              {pack.name}
                            </span>
                            <span className="rounded-full bg-[var(--fill)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-2)]">
                              {pack.code}
                            </span>
                            <span className="rounded-full bg-[#5e5ce6]/12 px-2 py-0.5 text-[10px] font-medium text-[var(--indigo)]">
                              {t('aiGeneratedBadge')}
                            </span>
                            {isActive && (
                              <span className="rounded-full bg-[#30d158]/15 px-2 py-0.5 text-[10px] font-semibold text-[var(--success-text)]">
                                {t('activeLanguageBadge')}
                              </span>
                            )}
                          </div>
                          {pack.generatedBy && (
                            <div className="text-[11px] text-[var(--text-3)]">
                              {pack.generatedBy}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {!isActive && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleLocaleChange(`custom:${pack.id}`)
                              }
                              className="rounded-full bg-[var(--fill)] px-3 py-1.5 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] cursor-pointer"
                            >
                              {t('applyLanguageBtn')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleExportLanguagePack(pack)}
                            className="rounded-full p-2 text-[var(--text-2)] hover:bg-[var(--fill)] hover:text-[var(--text)] cursor-pointer"
                            title={t('exportJson')}
                          >
                            <Download className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteLanguagePack(pack.id)}
                            className="rounded-full p-2 text-[var(--text-2)] hover:bg-[#ff3b30]/10 hover:text-[#ff3b30] cursor-pointer"
                            title={t('delete')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'logs' && (
          <section className="space-y-3">
            <div className="flex items-center justify-between px-1">
              <div>
                <h2 className="text-[13px] font-semibold text-[var(--text)] tabular-nums">
                  {t('logsTitleWithCount', { count: logs.length })}
                </h2>
                <p className="text-xs text-[var(--text-2)]">
                  {t('logsLocalHint')}
                </p>
              </div>
              {logs.length > 0 && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={exportLogs}
                    className="glass-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-hover-strong)] cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t('exportJson')}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearLogs()}
                    className="glass-pill inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium text-[var(--danger-btn)] hover:bg-[var(--surface-hover-strong)] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('clear')}
                  </button>
                </div>
              )}
            </div>

            {logs.length === 0 ? (
              <div className="glass-panel rounded-[22px] py-12 text-center text-xs text-[var(--text-3)]">
                {t('noLogsYet')}
              </div>
            ) : (
              <div className="glass-panel overflow-hidden rounded-[22px] overflow-x-auto">
                <table className="w-full text-left text-xs tabular-nums">
                  <thead className="bg-[var(--fill-subtle)] text-[11px] text-[var(--text-2)]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">{t('colTime')}</th>
                      <th className="px-3 py-2.5 font-medium">{t('colAction')}</th>
                      <th className="px-3 py-2.5 font-medium">{t('colStatus')}</th>
                      <th className="px-4 py-2.5 font-medium">{t('colDetail')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--hairline)]">
                    {logs.map((entry) => (
                      <tr key={entry.id} className="hover:bg-[var(--surface-hover)]">
                        <td className="px-4 py-2.5 whitespace-nowrap text-[11px] text-[var(--text-3)]">
                          {new Date(entry.timestamp).toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-[11px] font-medium text-[var(--text)]">
                          {entry.action}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              entry.outcome === 'ok' || entry.outcome === 'approved'
                                ? 'bg-[#30d158]/15 text-[var(--success-text)]'
                                : entry.outcome === 'blocked' ||
                                    entry.outcome === 'rejected' ||
                                    entry.outcome === 'error'
                                  ? 'bg-[#ff3b30]/12 text-[var(--danger-text)]'
                                  : 'bg-[var(--fill)] text-[var(--text-2)]'
                            }`}
                          >
                            {entry.outcome}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-[var(--text-body)]">
                          <div>{entry.detail}</div>
                          {entry.url && (
                            <div className="mt-0.5 max-w-md truncate font-mono text-[10px] text-[var(--text-3)]">
                              {entry.url}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>

      {/* Edit / Add Provider Sheet */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--backdrop-scrim)] p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void saveEditingProvider(e)}
            className="glass-popover w-full max-w-lg rounded-[26px] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--text)]">
                {t('configureModelTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="rounded-full p-1.5 text-[var(--text-3)] hover:bg-[var(--fill-hover)] hover:text-[var(--text)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-body)]">
                  {t('fieldName')}
                </label>
                <input
                  required
                  type="text"
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-body)]">
                  {t('fieldProtocol')}
                </label>
                <GlassSelect
                  ariaLabel={t('fieldProtocol')}
                  value={editing.protocol}
                  onChange={(val) =>
                    setEditing({
                      ...editing,
                      protocol: val as ProviderProtocol,
                    })
                  }
                  options={[
                    { value: 'openai-compatible', label: 'OpenAI Compatible' },
                    { value: 'anthropic', label: 'Anthropic Messages' },
                    { value: 'gemini', label: 'Google Gemini' },
                  ]}
                  triggerClassName="rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] hover:bg-[var(--fill-hover)] focus-visible:ring-2 focus-visible:ring-[#0071e3]/25"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-body)]">
                {t('fieldBaseUrl')}
              </label>
              <input
                required
                type="url"
                value={editing.baseUrl}
                onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })}
                placeholder="https://api.openai.com/v1"
                className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-body)]">
                {t('fieldApiKey')}
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={editing.apiKey}
                  onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })}
                  placeholder="sk-..."
                  className="flex-1 rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="rounded-xl bg-[var(--fill)] p-2 text-[var(--text-2)] hover:bg-[var(--fill-hover)] cursor-pointer"
                  title={showKey ? '隐藏' : '显示'}
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[var(--text-body)]">
                {t('fieldModelId')}
              </label>
              <input
                required
                type="text"
                value={editing.model}
                onChange={(e) => setEditing({ ...editing, model: e.target.value })}
                placeholder="gpt-4.1-mini"
                className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 font-mono text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
              />
              {editingSuggestedModels.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {editingSuggestedModels.map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setEditing({ ...editing, model: m })}
                      className={`rounded-full px-2.5 py-0.5 font-mono text-[10.5px] transition-colors cursor-pointer ${
                        editing.model === m
                          ? 'bg-[#0071e3] text-white'
                          : 'bg-[var(--fill)] text-[var(--text-body)] hover:bg-[var(--fill-hover)]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-body)]">
              <input
                type="checkbox"
                checked={editing.supportsVision}
                onChange={(e) =>
                  setEditing({ ...editing, supportsVision: e.target.checked })
                }
                className="h-4 w-4 accent-[#0071e3]"
              />
              {t('fieldSupportsVision')}
            </label>

            <div className="flex items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() => void handleCopySetupPrompt()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#0071e3]/10 px-3 py-1.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[#0071e3]/16 transition-colors cursor-pointer"
              >
                {promptCopied ? (
                  <>
                    <Check className="h-3 w-3" />
                    <span>{t('aiSetupCopiedBtn')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>{t('aiSetupCopyBtn')}</span>
                  </>
                )}
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-full bg-[var(--fill)] px-4 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] cursor-pointer"
                >
                  {t('cancel')}
                </button>
                <button
                  type="submit"
                  className="rounded-full bg-[#0071e3] px-5 py-2 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] cursor-pointer"
                >
                  {t('save')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Edit / Add Skill Sheet */}
      {editingSkill && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--backdrop-scrim)] p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void saveEditingSkill(e)}
            className="glass-popover w-full max-w-lg rounded-[26px] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--text)]">
                {t('editSkillTitle')}
              </h3>
              <button
                type="button"
                onClick={() => setEditingSkill(null)}
                className="rounded-full p-1.5 text-[var(--text-3)] hover:bg-[var(--fill-hover)] hover:text-[var(--text)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-body)]">
                  {t('skillNameLabel')}
                </label>
                <input
                  required
                  type="text"
                  value={editingSkill.name}
                  onChange={(e) =>
                    setEditingSkill({ ...editingSkill, name: e.target.value })
                  }
                  className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-body)]">
                  {t('skillCategoryLabel')}
                </label>
                <input
                  type="text"
                  value={editingSkill.category ?? ''}
                  onChange={(e) =>
                    setEditingSkill({ ...editingSkill, category: e.target.value })
                  }
                  className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-body)]">
                {t('skillDescLabel')}
              </label>
              <input
                type="text"
                value={editingSkill.description}
                onChange={(e) =>
                  setEditingSkill({ ...editingSkill, description: e.target.value })
                }
                className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-body)]">
                {t('skillPromptLabel')}
              </label>
              <textarea
                required
                rows={5}
                value={editingSkill.prompt}
                onChange={(e) =>
                  setEditingSkill({ ...editingSkill, prompt: e.target.value })
                }
                className="w-full rounded-2xl bg-[var(--fill)] px-3 py-2 text-xs leading-relaxed text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
              />
              <p className="text-[11px] text-[var(--text-3)]">
                {t('skillVariablesHint')}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingSkill(null)}
                className="rounded-full bg-[var(--fill)] px-4 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] cursor-pointer"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                className="rounded-full bg-[#0071e3] px-5 py-2 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] cursor-pointer"
              >
                {t('save')}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Edit / Add Scheduled Monitor Sheet */}
      {editingSchedule && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--backdrop-scrim)] p-4 backdrop-blur-sm">
          <form
            onSubmit={(e) => void saveScheduleItem(e)}
            className="glass-popover w-full max-w-lg rounded-[26px] p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--text)]">
                {t('newScheduleBtn')}
              </h3>
              <button
                type="button"
                onClick={() => setEditingSchedule(null)}
                className="rounded-full p-1.5 text-[var(--text-3)] hover:bg-[var(--fill-hover)] hover:text-[var(--text)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-body)]">
                  任务名称
                </label>
                <input
                  required
                  type="text"
                  value={editingSchedule.name}
                  onChange={(e) =>
                    setEditingSchedule({ ...editingSchedule, name: e.target.value })
                  }
                  placeholder="例如：每日竞品 Release 巡检"
                  className="w-full rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-body)]">
                  执行频率
                </label>
                <GlassSelect
                  ariaLabel="执行频率"
                  value={String(editingSchedule.intervalMinutes)}
                  onChange={(val) =>
                    setEditingSchedule({
                      ...editingSchedule,
                      intervalMinutes: Number(val) || 60,
                    })
                  }
                  options={[
                    { value: '15', label: '每 15 分钟' },
                    { value: '30', label: '每 30 分钟' },
                    { value: '60', label: '每 1 小时' },
                    { value: '360', label: '每 6 小时' },
                    { value: '1440', label: '每 24 小时（每日）' },
                  ]}
                  triggerClassName="rounded-xl bg-[var(--fill)] px-3 py-2 text-xs text-[var(--text)] hover:bg-[var(--fill-hover)]"
                />
              </div>
            </div>

            {settings.skills.length > 0 && (
              <div className="space-y-1">
                <label className="text-xs font-medium text-[var(--text-body)]">
                  从已有快捷指令填充（可选）
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {settings.skills.slice(0, 6).map((sk) => (
                    <button
                      key={sk.id}
                      type="button"
                      onClick={() =>
                        setEditingSchedule({
                          ...editingSchedule,
                          name: editingSchedule.name || sk.name,
                          skillId: sk.id,
                          prompt: sk.prompt,
                        })
                      }
                      className="rounded-full bg-[var(--fill)] px-2.5 py-1 text-[11px] text-[var(--text-body)] hover:bg-[var(--fill-hover)] cursor-pointer"
                    >
                      {sk.name}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-medium text-[var(--text-body)]">
                巡检指令内容
              </label>
              <textarea
                required
                rows={4}
                value={editingSchedule.prompt}
                onChange={(e) =>
                  setEditingSchedule({ ...editingSchedule, prompt: e.target.value })
                }
                placeholder="例如：打开 https://github.com/wxt-dev/wxt/releases 检查是否有新版本并总结更新要点。"
                className="w-full rounded-2xl bg-[var(--fill)] px-3 py-2 text-xs leading-relaxed text-[var(--text)] outline-none focus:bg-[var(--input-focus)] focus:ring-2 focus:ring-[#0071e3]/25"
              />
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-body)]">
              <input
                type="checkbox"
                checked={editingSchedule.notifyOnComplete}
                onChange={(e) =>
                  setEditingSchedule({
                    ...editingSchedule,
                    notifyOnComplete: e.target.checked,
                  })
                }
                className="h-4 w-4 accent-[#0071e3]"
              />
              巡检完成后弹出 Chrome 桌面通知
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingSchedule(null)}
                className="rounded-full bg-[var(--fill)] px-4 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--fill-hover)] cursor-pointer"
              >
                {t('cancel')}
              </button>
              <button
                type="submit"
                className="rounded-full bg-[#0071e3] px-5 py-2 text-xs font-medium text-white shadow-[var(--sh-cta)] hover:bg-[#0062c4] cursor-pointer"
              >
                {t('save')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
