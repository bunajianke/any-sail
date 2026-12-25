import type { TaskSkill } from '@/shared/types';

export interface SkillVariableSlot {
  name: string;
  defaultValue: string;
}

export interface SkillExportBundle {
  format: 'anysail-skills-v1';
  exportedAt: string;
  skills: Array<Omit<TaskSkill, 'builtin'>>;
}

const SLOT_RE = /\{\{\s*([^{}=|]+?)(?:\s*=\s*([^{}]*?))?\s*\}\}/g;

/**
 * Extracts unique `{{variable}}` and `{{variable=default}}` slots from a skill prompt
 * in order of first appearance.
 */
export function extractSkillVariables(prompt: string): SkillVariableSlot[] {
  const seen = new Map<string, SkillVariableSlot>();
  SLOT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SLOT_RE.exec(prompt)) !== null) {
    const name = match[1]?.trim();
    if (!name) continue;
    const defaultValue = (match[2] ?? '').trim();
    if (!seen.has(name)) {
      seen.set(name, { name, defaultValue });
    } else if (defaultValue && !seen.get(name)!.defaultValue) {
      seen.set(name, { name, defaultValue });
    }
  }
  return Array.from(seen.values());
}

/**
 * Renders a parameterized skill prompt by substituting user-provided values
 * (falling back to slot defaults when empty).
 */
export function renderSkillPrompt(
  prompt: string,
  values: Record<string, string>
): string {
  SLOT_RE.lastIndex = 0;
  return prompt.replace(SLOT_RE, (_full, rawName: string, rawDefault?: string) => {
    const name = rawName.trim();
    const provided = values[name]?.trim();
    if (provided) return provided;
    const fallback = (rawDefault ?? '').trim();
    if (fallback) return fallback;
    return `{{${name}}}`;
  });
}

export function buildSkillExportBundle(skills: TaskSkill[]): SkillExportBundle {
  return {
    format: 'anysail-skills-v1',
    exportedAt: new Date().toISOString(),
    skills: skills.map(({ builtin: _builtin, ...rest }) => ({ ...rest })),
  };
}

/**
 * Parses an imported JSON bundle (either `SkillExportBundle` or a raw `TaskSkill[]`)
 * and merges into existing skills while deduplicating by name/id.
 */
export function parseAndMergeSkillBundle(
  rawJson: string,
  existing: TaskSkill[]
): { merged: TaskSkill[]; addedCount: number; updatedCount: number } {
  const parsed = JSON.parse(rawJson) as unknown;
  let rawList: unknown[];
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (
    parsed &&
    typeof parsed === 'object' &&
    Array.isArray((parsed as { skills?: unknown }).skills)
  ) {
    rawList = (parsed as { skills: unknown[] }).skills;
  } else {
    throw new Error('无效的快捷指令包格式（需要包含 skills 数组）');
  }

  const normalized: TaskSkill[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const prompt = typeof rec.prompt === 'string' ? rec.prompt.trim() : '';
    if (!name || !prompt) continue;
    const description =
      typeof rec.description === 'string' ? rec.description.trim() : '';
    const category =
      typeof rec.category === 'string' && rec.category.trim()
        ? rec.category.trim()
        : 'Imported';
    const id =
      typeof rec.id === 'string' && rec.id.trim()
        ? rec.id.trim()
        : `skill_imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    normalized.push({
      id,
      name: name.slice(0, 48),
      description: description.slice(0, 120),
      category: category.slice(0, 24),
      prompt,
      builtin: false,
    });
  }

  if (normalized.length === 0) {
    throw new Error('导入文件中未包含有效的快捷指令条目');
  }

  const byKey = new Map<string, number>();
  const merged = existing.map((s, idx) => {
    byKey.set(s.id, idx);
    byKey.set(`name:${s.name.toLowerCase()}`, idx);
    return { ...s };
  });

  let addedCount = 0;
  let updatedCount = 0;

  for (const incoming of normalized) {
    const existingIdx =
      byKey.get(incoming.id) ?? byKey.get(`name:${incoming.name.toLowerCase()}`);
    if (existingIdx !== undefined) {
      merged[existingIdx] = {
        ...merged[existingIdx],
        name: incoming.name,
        description: incoming.description || merged[existingIdx].description,
        category: incoming.category || merged[existingIdx].category,
        prompt: incoming.prompt,
      };
      updatedCount += 1;
    } else {
      merged.unshift(incoming);
      addedCount += 1;
    }
  }

  return { merged, addedCount, updatedCount };
}
