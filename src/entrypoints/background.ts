import { generateLanguagePackWithAI } from '@/core/agent/i18n-generator';
import { AgentRunner } from '@/core/agent/runner';
import { generateSkillFromTurn } from '@/core/agent/skill-generator';
import { listProviderModels, testProviderConnection } from '@/core/llm';
import { fetchBridgeMcpTools, reloadBridgeMcp } from '@/core/mcp/client';
import {
  compileRecordedEventsToBatch,
  type RecordedEvent,
  type RecorderStateSnapshot,
} from '@/core/recorder/generator';
import { RemoteControlClient } from '@/core/remote/client';
import { sendContentAction } from '@/core/browser/controller';
import { parseAlarmTaskId, syncScheduledAlarms } from '@/core/workflows/scheduler';
import type {
  BackgroundEvent,
  BackgroundRequest,
  ContentToBackgroundMessage,
} from '@/shared/messages';
import {
  clearActivityLogs,
  getActiveProvider,
  loadActivityLogs,
  loadSettings,
  saveSettings,
} from '@/shared/storage';

export default defineBackground(() => {
  const runner = new AgentRunner();
  const remoteClient = new RemoteControlClient(runner);

  // Action Recorder state -> compiles user interactions into deterministic browser_run_batch JSON
  let recorderActive = false;
  let recorderTabId: number | null = null;
  let recorderEvents: RecordedEvent[] = [];

  function getRecorderSnapshot(): RecorderStateSnapshot {
    return {
      active: recorderActive,
      tabId: recorderTabId,
      events: [...recorderEvents],
      batchPayload: compileRecordedEventsToBatch(recorderEvents),
    };
  }

  function emitRecorderState() {
    const evt: BackgroundEvent = {
      type: 'RECORDER_STATE_UPDATE',
      recorder: getRecorderSnapshot(),
    };
    chrome.runtime.sendMessage(evt).catch(() => {});
  }

  async function stopRecorder() {
    const prevTab = recorderTabId;
    recorderActive = false;
    recorderTabId = null;
    if (prevTab !== null) {
      await sendContentAction(prevTab, { type: 'CS_SET_RECORDER', active: false }).catch(() => {});
    }
    emitRecorderState();
  }

  async function enableSidePanelOnActionClick() {
    try {
      if (chrome.sidePanel?.setPanelBehavior) {
        await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
      }
    } catch {
      // Older Chromium fallback
    }
  }

  void enableSidePanelOnActionClick();
  void runner.ensureHydrated();
  void loadSettings().then((s) => syncScheduledAlarms(s.scheduledTasks));
  void remoteClient.syncFromSettings();

  chrome.runtime.onInstalled.addListener(() => {
    void enableSidePanelOnActionClick();
    void loadSettings().then((s) => syncScheduledAlarms(s.scheduledTasks));
    void remoteClient.syncFromSettings();
  });
  chrome.runtime.onStartup.addListener(() => {
    void enableSidePanelOnActionClick();
    void loadSettings().then((s) => syncScheduledAlarms(s.scheduledTasks));
    void remoteClient.syncFromSettings();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.anysail_settings_v1) {
      void loadSettings().then((s) => syncScheduledAlarms(s.scheduledTasks));
      void remoteClient.syncFromSettings();
    }
  });

  async function runScheduledTaskById(taskId: string): Promise<{ ok: boolean; error?: string }> {
    const settings = await loadSettings();
    const task = settings.scheduledTasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: '未找到对应的定时巡检任务' };

    const updateTaskRecord = async (
      status: 'ok' | 'error' | 'skipped',
      summary: string
    ) => {
      const latest = await loadSettings();
      const updated = latest.scheduledTasks.map((t) =>
        t.id === taskId
          ? {
              ...t,
              lastRunAt: Date.now(),
              lastStatus: status,
              lastSummary: summary.slice(0, 260),
            }
          : t
      );
      await saveSettings({ ...latest, scheduledTasks: updated });
    };

    if (runner.isBusy()) {
      await updateTaskRecord('skipped', '已有任务正在运行，本次定时巡检已跳过');
      return { ok: false, error: '当前已有任务在运行，已跳过本次巡检' };
    }

    try {
      await runner.start(task.prompt, undefined, true, (finalState) => {
        const lastAssistant = [...finalState.steps]
          .reverse()
          .find((s) => s.type === 'assistant')?.content;
        const ok = finalState.status === 'completed';
        const summary =
          lastAssistant?.trim() ||
          finalState.error ||
          (ok ? '定时巡检已完成' : `任务状态：${finalState.status}`);
        void updateTaskRecord(ok ? 'ok' : 'error', summary);

        if (task.notifyOnComplete && chrome.notifications?.create) {
          chrome.notifications.create(`anysail_sched_${task.id}_${Date.now()}`, {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
            title: `AnySail 巡检${ok ? '完成' : '异常'}：${task.name}`,
            message: summary.replace(/[#*`]/g, '').slice(0, 180),
          });
        }
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await updateTaskRecord('error', msg);
      return { ok: false, error: msg };
    }
  }

  chrome.alarms?.onAlarm.addListener((alarm) => {
    const taskId = parseAlarmTaskId(alarm.name);
    if (!taskId) return;
    void loadSettings().then((s) => {
      const task = s.scheduledTasks.find((t) => t.id === taskId);
      if (task?.enabled) {
        void runScheduledTaskById(taskId);
      }
    });
  });

  chrome.notifications?.onClicked.addListener((notificationId) => {
    if (!notificationId.startsWith('anysail_sched_')) return;
    chrome.notifications.clear(notificationId);
    void chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then((tabs) => {
        const winId = tabs[0]?.windowId;
        if (winId !== undefined && chrome.sidePanel?.open) {
          return chrome.sidePanel.open({ windowId: winId }).catch(() => {});
        }
      });
  });

  // Keep MV3 service worker responsive while Side Panel is open
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'anysail-sidepanel') return;
    port.onMessage.addListener((msg: { type?: string }) => {
      if (msg?.type === 'PING') {
        try {
          port.postMessage({ type: 'PONG' });
        } catch {
          // Port closed
        }
      }
    });
  });

  // Auto-release control if user drags controlled tab out of AnySail tab group
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.groupId !== undefined) {
      runner.handleTabGroupChanged(tabId, changeInfo.groupId);
    }
    if (recorderActive && recorderTabId === tabId) {
      if (changeInfo.status === 'complete' && tab.url && /^https?:\/\//i.test(tab.url)) {
        const last = recorderEvents[recorderEvents.length - 1];
        if (!last || last.kind !== 'navigate' || last.url !== tab.url) {
          recorderEvents.push({
            kind: 'navigate',
            url: tab.url,
            timestamp: Date.now(),
          });
          emitRecorderState();
        }
        void sendContentAction(tabId, { type: 'CS_SET_RECORDER', active: true }).catch(() => {});
      }
    }
  });

  chrome.runtime.onMessage.addListener(
    (
      message: BackgroundRequest | ContentToBackgroundMessage,
      _sender,
      sendResponse
    ) => {
      if (!message || typeof message !== 'object' || !('type' in message)) {
        return;
      }

      if (message.type === 'CS_USER_INTERRUPT') {
        runner.stop(message.reason);
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'CS_RECORDER_EVENT') {
        if (recorderActive) {
          recorderEvents.push(message.event);
          emitRecorderState();
        }
        sendResponse({ ok: true });
        return;
      }

      if (message.type === 'CS_RECORDER_STOP_REQUEST') {
        void stopRecorder();
        sendResponse({ ok: true });
        return;
      }

      (async () => {
        try {
          switch (message.type) {
            case 'AGENT_GET_STATE':
              await runner.ensureHydrated();
              sendResponse({ ok: true, state: runner.getState() });
              return;

            case 'AGENT_START':
              await runner.start(
                message.goal,
                message.providerId,
                Boolean(message.newSession)
              );
              sendResponse({ ok: true, state: runner.getState() });
              return;

            case 'AGENT_RESUME':
              await runner.resume(message.providerId, message.hint);
              sendResponse({ ok: true, state: runner.getState() });
              return;

            case 'AGENT_STOP':
              runner.stop(message.reason);
              sendResponse({ ok: true, state: runner.getState() });
              return;

            case 'AGENT_CLEAR':
            case 'SESSION_NEW': {
              const state = await runner.newSession();
              sendResponse({ ok: true, state });
              return;
            }

            case 'SESSION_LIST': {
              const sessions = await runner.listSessions();
              sendResponse({ ok: true, sessions });
              return;
            }

            case 'SESSION_LOAD': {
              const state = await runner.loadSession(message.sessionId);
              sendResponse({ ok: true, state });
              return;
            }

            case 'SESSION_DELETE': {
              const sessions = await runner.deleteSession(message.sessionId);
              sendResponse({ ok: true, sessions, state: runner.getState() });
              return;
            }

            case 'SKILL_GENERATE': {
              const provider = await getActiveProvider(message.providerId);
              const draft = await generateSkillFromTurn(provider, {
                goal: message.goal,
                traceSteps: message.traceSteps,
                finalAnswer: message.finalAnswer,
              });
              sendResponse({ ok: true, draft });
              return;
            }

            case 'I18N_GENERATE_PACK': {
              const provider = await getActiveProvider(message.providerId);
              if (!provider) {
                sendResponse({
                  ok: false,
                  error: '请先配置并连接一个 AI 模型后再生成语言翻译包。',
                });
                return;
              }
              const pack = await generateLanguagePackWithAI(
                provider,
                message.targetLanguage
              );
              sendResponse({ ok: true, pack });
              return;
            }

            case 'AGENT_APPROVAL_DECISION': {
              const resolved = runner.resolveApproval(
                message.approvalId,
                message.approved
              );
              sendResponse({ ok: resolved, state: runner.getState() });
              return;
            }

            case 'AGENT_USER_REPLY': {
              const resolved = runner.resolveUserReply(
                message.questionId,
                message.reply
              );
              sendResponse({ ok: resolved, state: runner.getState() });
              return;
            }

            case 'PROVIDER_TEST': {
              const result = await testProviderConnection(message.provider);
              sendResponse(result);
              return;
            }

            case 'PROVIDER_LIST_MODELS': {
              const result = await listProviderModels(message.provider);
              sendResponse(result);
              return;
            }

            case 'MCP_LIST_TOOLS': {
              const settings = await loadSettings();
              const result = await fetchBridgeMcpTools(settings);
              sendResponse(result);
              return;
            }

            case 'MCP_RELOAD': {
              const settings = await loadSettings();
              const result = await reloadBridgeMcp(settings);
              sendResponse(result);
              return;
            }

            case 'REMOTE_GET_STATUS': {
              sendResponse({ ok: true, status: remoteClient.getStatus() });
              return;
            }

            case 'REMOTE_RECONNECT': {
              await remoteClient.syncFromSettings();
              sendResponse({ ok: true, status: remoteClient.getStatus() });
              return;
            }

            case 'RECORDER_GET_STATE': {
              sendResponse({ ok: true, recorder: getRecorderSnapshot() });
              return;
            }

            case 'RECORDER_CLEAR': {
              recorderEvents = [];
              emitRecorderState();
              sendResponse({ ok: true, recorder: getRecorderSnapshot() });
              return;
            }

            case 'RECORDER_STOP': {
              await stopRecorder();
              sendResponse({ ok: true, recorder: getRecorderSnapshot() });
              return;
            }

            case 'RECORDER_START': {
              let targetTab: chrome.tabs.Tab | null = null;
              if (message.tabId !== undefined) {
                targetTab = await chrome.tabs.get(message.tabId).catch(() => null);
              }
              if (!targetTab) {
                const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
                targetTab =
                  tabs.find(
                    (t) =>
                      t.active &&
                      t.url &&
                      /^https?:\/\//i.test(t.url)
                  ) ??
                  tabs.find((t) => t.url && /^https?:\/\//i.test(t.url)) ??
                  null;
              }
              if (!targetTab || targetTab.id === undefined || !targetTab.url) {
                sendResponse({
                  ok: false,
                  error: '请先打开一个普通网页（http/https），再点击开始录制。',
                });
                return;
              }
              recorderActive = true;
              recorderTabId = targetTab.id;
              recorderEvents = [
                {
                  kind: 'navigate',
                  url: targetTab.url,
                  timestamp: Date.now(),
                },
              ];
              await chrome.tabs.update(targetTab.id, { active: true }).catch(() => {});
              await sendContentAction(targetTab.id, {
                type: 'CS_SET_RECORDER',
                active: true,
              });
              emitRecorderState();
              sendResponse({ ok: true, recorder: getRecorderSnapshot() });
              return;
            }

            case 'SCHEDULE_SYNC': {
              const settings = await loadSettings();
              await syncScheduledAlarms(settings.scheduledTasks);
              sendResponse({ ok: true });
              return;
            }

            case 'SCHEDULE_RUN_NOW': {
              const result = await runScheduledTaskById(message.taskId);
              sendResponse(result);
              return;
            }

            case 'ACTIVITY_GET_LOGS': {
              const logs = await loadActivityLogs();
              sendResponse({ ok: true, logs });
              return;
            }

            case 'ACTIVITY_CLEAR_LOGS': {
              await clearActivityLogs();
              sendResponse({ ok: true, logs: [] });
              return;
            }
          }
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();

      return true;
    }
  );
});
