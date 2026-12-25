import type { ScheduledTask } from '@/shared/types';

export const SCHEDULE_ALARM_PREFIX = 'anysail_schedule_';

export function alarmNameForTask(taskId: string): string {
  return `${SCHEDULE_ALARM_PREFIX}${taskId}`;
}

export function parseAlarmTaskId(alarmName: string): string | null {
  if (!alarmName.startsWith(SCHEDULE_ALARM_PREFIX)) return null;
  const id = alarmName.slice(SCHEDULE_ALARM_PREFIX.length).trim();
  return id || null;
}

export function clampIntervalMinutes(raw: number): number {
  if (!Number.isFinite(raw)) return 60;
  return Math.min(10080, Math.max(5, Math.round(raw)));
}

/**
 * Synchronizes Chrome MV3 `chrome.alarms` with the persisted `ScheduledTask[]` list.
 * Removes stale alarms and creates/updates alarms for every enabled task.
 */
export async function syncScheduledAlarms(tasks: ScheduledTask[]): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.alarms) return;

  const existing = await chrome.alarms.getAll();
  const enabledMap = new Map<string, ScheduledTask>();
  for (const task of tasks) {
    if (task.enabled) {
      enabledMap.set(alarmNameForTask(task.id), task);
    }
  }

  for (const alarm of existing) {
    if (
      alarm.name.startsWith(SCHEDULE_ALARM_PREFIX) &&
      !enabledMap.has(alarm.name)
    ) {
      await chrome.alarms.clear(alarm.name);
    }
  }

  const existingByName = new Map(existing.map((a) => [a.name, a]));
  for (const [alarmName, task] of enabledMap.entries()) {
    const period = clampIntervalMinutes(task.intervalMinutes);
    const prev = existingByName.get(alarmName);
    if (!prev || prev.periodInMinutes !== period) {
      await chrome.alarms.create(alarmName, {
        delayInMinutes: period,
        periodInMinutes: period,
      });
    }
  }
}
