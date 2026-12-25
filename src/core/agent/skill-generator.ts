import { callLLM } from '@/core/llm';
import type { AgentStepItem, ProviderProfile, TaskSkill } from '@/shared/types';

export interface SkillDraftInput {
  goal: string;
  traceSteps: AgentStepItem[];
  finalAnswer?: string;
}

export interface GeneratedSkillDraft {
  name: string;
  category: string;
  description: string;
  prompt: string;
}

function summarizeTraceForPrompt(steps: AgentStepItem[]): string {
  const lines: string[] = [];
  for (const s of steps) {
    if (s.type === 'tool') {
      const argsStr =
        s.toolArgs && Object.keys(s.toolArgs).length > 0
          ? ` ${JSON.stringify(s.toolArgs)}`
          : '';
      const resultStr = s.toolResult ? ` -> ${s.toolResult.slice(0, 120)}` : '';
      lines.push(`- ${s.toolName}${argsStr}${resultStr}`);
    }
  }
  return lines.slice(0, 30).join('\n') || '(仅页面阅读与总结)';
}

function extractFirstJson(raw: string): string | null {
  const trimmed = raw.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const text = fence ? fence[1].trim() : trimmed;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  return text.slice(start, end + 1);
}

export function buildFallbackSkillDraft(input: SkillDraftInput): GeneratedSkillDraft {
  const cleanGoal = input.goal.trim();
  const shortName = cleanGoal.replace(/[\r\n]+/g, ' ').slice(0, 12).trim() || '自定义指令';
  const usedTools = Array.from(
    new Set(input.traceSteps.filter((s) => s.type === 'tool' && s.toolName).map((s) => s.toolName!))
  );
  const toolHint =
    usedTools.length > 0
      ? `\n\n执行参考步骤（可按页面实际情况调整）：\n依次利用 ${usedTools.join('、')} 完成信息收集、筛选与整理，并在结束时输出结构化总结和可点击链接。`
      : '';

  return {
    name: shortName,
    category: '自定义',
    description: `复用本次任务流程：${cleanGoal.slice(0, 40)}`,
    prompt: `${cleanGoal}${toolHint}`,
  };
}

export function parseGeneratedSkillJson(
  raw: string,
  fallback: GeneratedSkillDraft
): GeneratedSkillDraft {
  const jsonStr = extractFirstJson(raw);
  if (!jsonStr) return fallback;

  try {
    const parsed = JSON.parse(jsonStr) as Partial<GeneratedSkillDraft>;
    const cleanText = (val: unknown, defaultVal: string) =>
      typeof val === 'string' && val.trim()
        ? val.trim().replace(/\s*·\s*/g, '，')
        : defaultVal;

    return {
      name: cleanText(parsed.name, fallback.name).slice(0, 24),
      category: cleanText(parsed.category, fallback.category).slice(0, 10),
      description: cleanText(parsed.description, fallback.description).slice(0, 80),
      prompt: cleanText(parsed.prompt, fallback.prompt),
    };
  } catch {
    return fallback;
  }
}

export async function generateSkillFromTurn(
  provider: ProviderProfile | null,
  input: SkillDraftInput
): Promise<GeneratedSkillDraft> {
  const fallback = buildFallbackSkillDraft(input);
  if (!provider) return fallback;

  const traceSummary = summarizeTraceForPrompt(input.traceSteps);
  const finalSnippet = (input.finalAnswer ?? '').slice(0, 600);

  const systemPrompt = `You are a workflow designer for the AnySail Chrome browser agent.
Your task is to distill a completed browser session into a clean, reusable Task Skill template.

Rules:
1. Write in Simplified Chinese (unless the user's goal was purely in English).
2. Avoid using the middle dot "·" in titles or descriptions; use natural Chinese phrasing.
3. Generalize one-off specifics (such as specific URLs, repository lists, product names, keywords, or topics) into template variable slots using \`{{变量名}}\` or \`{{变量名=默认值}}\` (for example \`{{目标网址}}\`, \`{{关键词}}\`, \`{{对比项目}}\`), while preserving the effective step-by-step workflow, verification habits, tab cleanup, and output format (such as Markdown tables and clickable links).
4. Keep slot names concise and intuitive (2 to 6 characters). If the workflow works purely on the current active tab without extra inputs, do not invent unnecessary slots.
5. Return ONLY a valid JSON object with exact keys:
{
  "name": "简短名称（4到8个字）",
  "category": "分类（如：调研、阅读、效率、购物、提取、沟通、自定义）",
  "description": "一句话说明适用场景（不超过28字）",
  "prompt": "清晰可复用的多步骤执行指令"
}`;

  const userPrompt = `原始任务目标：
${input.goal}

实际执行的浏览器操作轨迹：
${traceSummary}

最终输出摘要：
${finalSnippet || '(无)'}

请将本次操作提炼为一个可直接复用的快捷指令（仅返回 JSON）。`;

  try {
    const res = await callLLM(provider, {
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.2,
      maxTokens: 1024,
    });
    return parseGeneratedSkillJson(res.content, fallback);
  } catch {
    return fallback;
  }
}

export function createTaskSkillFromDraft(draft: GeneratedSkillDraft): TaskSkill {
  return {
    id: `skill_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: draft.name.trim() || '自定义指令',
    category: draft.category.trim() || '自定义',
    description: draft.description.trim() || '从历史操作总结生成的快捷指令',
    prompt: draft.prompt.trim(),
  };
}
