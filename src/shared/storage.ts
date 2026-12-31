import { DEFAULT_SAFETY_SETTINGS, DEFAULT_SKILLS } from './presets';
import type {
  ActivityLogEntry,
  ChatSessionRecord,
  ExtensionSettings,
  ProviderProfile,
  SessionSummary,
} from './types';

const SETTINGS_KEY = 'anysail_settings_v1';
const ACTIVITY_LOGS_KEY = 'anysail_activity_logs_v1';
const SESSIONS_KEY = 'anysail_sessions_v1';
const ACTIVE_SESSION_KEY = 'anysail_active_session_id_v1';
const MAX_ACTIVITY_LOGS = 500;
const MAX_SESSIONS = 30;

export function getDefaultSettings(): ExtensionSettings {
  return {
    providers: [],
    activeProviderId: null,
    safety: { ...DEFAULT_SAFETY_SETTINGS },
    systemPromptExtra: '',
    skills: DEFAULT_SKILLS.map((s) => ({ ...s })),
    locale: 'auto',
    customLanguagePacks: [],
    theme: 'system',
    mcpBridge: {
      enabled: false,
      baseUrl: 'http://127.0.0.1:4319/v1',
      apiKey: '',
    },
    remoteControl: {
      enabled: false,
      baseUrl: 'http://127.0.0.1:4319/v1',
      apiKey: '',
      allowTaskDelegation: true,
      profileName: 'default',
    },
    scriptExecution: {
      enabled: false,
      allowedDomains: [],
      maxResultBytes: 65536,
    },
    scheduledTasks: [],
  };
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const result = await chrome.storage.local.get(SETTINGS_KEY);
  const raw = result[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
  if (!raw) {
    return getDefaultSettings();
  }
  return {
    providers: Array.isArray(raw.providers) ? raw.providers : [],
    activeProviderId: raw.activeProviderId ?? null,
    safety: {
      ...DEFAULT_SAFETY_SETTINGS,
      ...(raw.safety ?? {}),
      blockedDomains: Array.isArray(raw.safety?.blockedDomains)
        ? raw.safety.blockedDomains
        : DEFAULT_SAFETY_SETTINGS.blockedDomains,
    },
    systemPromptExtra: typeof raw.systemPromptExtra === 'string' ? raw.systemPromptExtra : '',
    skills:
      Array.isArray(raw.skills) && raw.skills.length > 0
        ? raw.skills
        : DEFAULT_SKILLS.map((s) => ({ ...s })),
    locale: typeof raw.locale === 'string' ? raw.locale : 'auto',
    customLanguagePacks: Array.isArray(raw.customLanguagePacks)
      ? raw.customLanguagePacks
      : [],
    theme:
      raw.theme === 'light' || raw.theme === 'dark' || raw.theme === 'system'
        ? raw.theme
        : 'system',
    mcpBridge: {
      enabled: Boolean(raw.mcpBridge?.enabled),
      baseUrl:
        typeof raw.mcpBridge?.baseUrl === 'string' && raw.mcpBridge.baseUrl.trim()
          ? raw.mcpBridge.baseUrl.trim()
          : 'http://127.0.0.1:4319/v1',
      apiKey: typeof raw.mcpBridge?.apiKey === 'string' ? raw.mcpBridge.apiKey : '',
    },
    remoteControl: {
      enabled: Boolean(raw.remoteControl?.enabled),
      baseUrl:
        typeof raw.remoteControl?.baseUrl === 'string' && raw.remoteControl.baseUrl.trim()
          ? raw.remoteControl.baseUrl.trim()
          : 'http://127.0.0.1:4319/v1',
      apiKey:
        typeof raw.remoteControl?.apiKey === 'string' ? raw.remoteControl.apiKey : '',
      allowTaskDelegation: raw.remoteControl?.allowTaskDelegation !== false,
      profileName:
        typeof raw.remoteControl?.profileName === 'string' &&
        raw.remoteControl.profileName.trim()
          ? raw.remoteControl.profileName.trim()
          : 'default',
    },
    scriptExecution: {
      enabled: Boolean(raw.scriptExecution?.enabled),
      allowedDomains: Array.isArray(raw.scriptExecution?.allowedDomains)
        ? raw.scriptExecution.allowedDomains
            .map((d) => String(d ?? '').trim().toLowerCase())
            .filter(Boolean)
        : [],
      maxResultBytes:
        typeof raw.scriptExecution?.maxResultBytes === 'number' &&
        Number.isFinite(raw.scriptExecution.maxResultBytes)
          ? Math.min(262144, Math.max(4096, Math.round(raw.scriptExecution.maxResultBytes)))
          : 65536,
    },
    scheduledTasks: Array.isArray(raw.scheduledTasks) ? raw.scheduledTasks : [],
  };
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function getActiveProvider(
  explicitProviderId?: string
): Promise<ProviderProfile | null> {
  const settings = await loadSettings();
  if (settings.providers.length === 0) return null;
  const targetId = explicitProviderId ?? settings.activeProviderId;
  return (
    settings.providers.find((p) => p.id === targetId) ??
    settings.providers[0] ??
    null
  );
}

export async function loadActivityLogs(): Promise<ActivityLogEntry[]> {
  const result = await chrome.storage.local.get(ACTIVITY_LOGS_KEY);
  const logs = result[ACTIVITY_LOGS_KEY];
  return Array.isArray(logs) ? (logs as ActivityLogEntry[]) : [];
}

export async function appendActivityLog(entry: ActivityLogEntry): Promise<ActivityLogEntry[]> {
  const current = await loadActivityLogs();
  const next = [entry, ...current].slice(0, MAX_ACTIVITY_LOGS);
  await chrome.storage.local.set({ [ACTIVITY_LOGS_KEY]: next });
  return next;
}

export async function clearActivityLogs(): Promise<void> {
  await chrome.storage.local.set({ [ACTIVITY_LOGS_KEY]: [] });
}

// --- Persistent Sessions ---

function sanitizeSessionForStorage(record: ChatSessionRecord): ChatSessionRecord {
  return {
    ...record,
    state: {
      ...record.state,
      streamingText: undefined,
      pendingApproval: null,
      pendingQuestion: null,
      status:
        record.state.status === 'running' ||
        record.state.status === 'waiting_approval' ||
        record.state.status === 'waiting_user'
          ? 'stopped'
          : record.state.status,
    },
    // Strip heavy base64 images so chrome.storage.local stays fast and compact
    messages: record.messages.slice(-40).map((m) => ({
      ...m,
      imageDataUrl: undefined,
      content: m.content.length > 6000 ? `${m.content.slice(0, 6000)}…[truncated]` : m.content,
    })),
  };
}

export async function loadAllSessions(): Promise<ChatSessionRecord[]> {
  const result = await chrome.storage.local.get(SESSIONS_KEY);
  const sessions = result[SESSIONS_KEY];
  return Array.isArray(sessions) ? (sessions as ChatSessionRecord[]) : [];
}

export function toSessionSummaries(sessions: ChatSessionRecord[]): SessionSummary[] {
  return sessions.map((s) => ({
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    stepCount: s.state.steps.length,
    providerName: s.providerName,
    model: s.model,
  }));
}

export async function saveSessionRecord(
  record: ChatSessionRecord
): Promise<SessionSummary[]> {
  const all = await loadAllSessions();
  const sanitized = sanitizeSessionForStorage(record);
  const filtered = all.filter((s) => s.id !== sanitized.id);
  const next = [sanitized, ...filtered]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSIONS);
  await chrome.storage.local.set({
    [SESSIONS_KEY]: next,
    [ACTIVE_SESSION_KEY]: sanitized.id,
  });
  return toSessionSummaries(next);
}

export async function loadSessionById(id: string): Promise<ChatSessionRecord | null> {
  const all = await loadAllSessions();
  return all.find((s) => s.id === id) ?? null;
}

export async function getLastActiveSession(): Promise<ChatSessionRecord | null> {
  const res = await chrome.storage.local.get([ACTIVE_SESSION_KEY, SESSIONS_KEY]);
  const sessions = Array.isArray(res[SESSIONS_KEY])
    ? (res[SESSIONS_KEY] as ChatSessionRecord[])
    : [];
  const activeId = res[ACTIVE_SESSION_KEY] as string | undefined;
  if (activeId) {
    const found = sessions.find((s) => s.id === activeId);
    if (found) return found;
  }
  return sessions[0] ?? null;
}

export async function setActiveSessionId(id: string | null): Promise<void> {
  if (id === null) {
    await chrome.storage.local.remove(ACTIVE_SESSION_KEY);
  } else {
    await chrome.storage.local.set({ [ACTIVE_SESSION_KEY]: id });
  }
}

export async function deleteSessionById(id: string): Promise<SessionSummary[]> {
  const all = await loadAllSessions();
  const next = all.filter((s) => s.id !== id);
  await chrome.storage.local.set({ [SESSIONS_KEY]: next });
  return toSessionSummaries(next);
}
