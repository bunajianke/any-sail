import type { RecordedEvent, RecorderStateSnapshot } from '@/core/recorder/generator';
import type {
  ActivityLogEntry,
  AgentRunState,
  AgentStepItem,
  PageSnapshot,
  ProviderProfile,
  RemoteControlStatus,
  SessionSummary,
} from './types';

export type BackgroundRequest =
  | { type: 'AGENT_START'; goal: string; providerId?: string; newSession?: boolean }
  | { type: 'AGENT_RESUME'; providerId?: string; hint?: string }
  | { type: 'AGENT_STOP'; reason?: string }
  | { type: 'AGENT_CLEAR' }
  | { type: 'AGENT_GET_STATE' }
  | { type: 'AGENT_APPROVAL_DECISION'; approvalId: string; approved: boolean }
  | { type: 'AGENT_USER_REPLY'; questionId: string; reply: string }
  | { type: 'SESSION_LIST' }
  | { type: 'SESSION_LOAD'; sessionId: string }
  | { type: 'SESSION_DELETE'; sessionId: string }
  | { type: 'SESSION_NEW' }
  | {
      type: 'SKILL_GENERATE';
      goal: string;
      traceSteps: AgentStepItem[];
      finalAnswer?: string;
      providerId?: string;
    }
  | {
      type: 'I18N_GENERATE_PACK';
      targetLanguage: string;
      providerId?: string;
    }
  | { type: 'PROVIDER_TEST'; provider: ProviderProfile }
  | { type: 'PROVIDER_LIST_MODELS'; provider: ProviderProfile }
  | { type: 'MCP_LIST_TOOLS' }
  | { type: 'MCP_RELOAD' }
  | { type: 'REMOTE_GET_STATUS' }
  | { type: 'REMOTE_RECONNECT' }
  | { type: 'RECORDER_START'; tabId?: number }
  | { type: 'RECORDER_STOP' }
  | { type: 'RECORDER_GET_STATE' }
  | { type: 'RECORDER_CLEAR' }
  | { type: 'SCHEDULE_SYNC' }
  | { type: 'SCHEDULE_RUN_NOW'; taskId: string }
  | { type: 'ACTIVITY_GET_LOGS' }
  | { type: 'ACTIVITY_CLEAR_LOGS' };

export type BackgroundEvent =
  | { type: 'AGENT_STATE_UPDATE'; state: AgentRunState }
  | { type: 'ACTIVITY_LOGS_UPDATE'; logs: ActivityLogEntry[] }
  | { type: 'SESSIONS_UPDATE'; sessions: SessionSummary[] }
  | { type: 'REMOTE_STATUS_UPDATE'; status: RemoteControlStatus }
  | { type: 'RECORDER_STATE_UPDATE'; recorder: RecorderStateSnapshot };

export type VirtualCursorEffect = 'move' | 'click' | 'type' | 'scroll_up' | 'scroll_down';

export type ContentScriptAction =
  | { type: 'CS_PING' }
  | { type: 'CS_GET_SNAPSHOT'; highlight: boolean }
  | { type: 'CS_SET_OVERLAY'; active: boolean; statusText?: string }
  | { type: 'CS_SET_RECORDER'; active: boolean }
  | { type: 'CS_CLEAR_HIGHLIGHTS' }
  | {
      type: 'CS_CURSOR_MOVE';
      x: number;
      y: number;
      effect?: VirtualCursorEffect;
      label?: string;
      suppressInterruptMs?: number;
    }
  | { type: 'CS_PREPARE_ELEMENT'; elementId: number; focus?: boolean; clearValue?: boolean }
  | { type: 'CS_PREPARE_SCROLL'; direction: 'up' | 'down' | 'top' | 'bottom'; elementId?: number }
  | { type: 'CS_CLICK'; elementId: number }
  | { type: 'CS_TYPE'; elementId: number; text: string; clearFirst?: boolean; pressEnter?: boolean }
  | { type: 'CS_SELECT'; elementId: number; value: string }
  | {
      type: 'CS_SCROLL';
      direction: 'up' | 'down' | 'top' | 'bottom';
      amount?: number;
      elementId?: number;
    }
  | { type: 'CS_PRESS_KEY'; key: string };

export type ContentScriptResponse =
  | {
      ok: true;
      snapshot?: PageSnapshot;
      message?: string;
      point?: { x: number; y: number };
      targetLabel?: string;
    }
  | { ok: false; error: string };

export type ContentToBackgroundMessage =
  | {
      type: 'CS_USER_INTERRUPT';
      reason: string;
    }
  | {
      type: 'CS_RECORDER_EVENT';
      event: RecordedEvent;
    }
  | {
      type: 'CS_RECORDER_STOP_REQUEST';
    };
