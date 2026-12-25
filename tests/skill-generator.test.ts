import { describe, expect, it } from 'vitest';
import {
  buildFallbackSkillDraft,
  parseGeneratedSkillJson,
} from '@/core/agent/skill-generator';

describe('Skill generator from completed run', () => {
  it('builds a clean fallback skill draft from goal and tool trace', () => {
    const draft = buildFallbackSkillDraft({
      goal: '对比三个 GitHub 项目的活跃度并输出对比表',
      traceSteps: [
        {
          id: 's1',
          type: 'tool',
          toolName: 'open_tab',
          content: '打开仓库页',
          timestamp: 1,
        },
        {
          id: 's2',
          type: 'tool',
          toolName: 'close_tab',
          content: '关闭多余标签',
          timestamp: 2,
        },
      ],
    });

    expect(draft.name).toBe('对比三个 GitHub');
    expect(draft.prompt).toContain('open_tab');
    expect(draft.prompt).toContain('close_tab');
  });

  it('parses fenced JSON skill output and strips middle dots', () => {
    const fallback = buildFallbackSkillDraft({
      goal: '默认目标',
      traceSteps: [],
    });
    const raw = `\`\`\`json
{
  "name": "开源框架 · 横评",
  "category": "调研",
  "description": "多标签对比仓库活跃度与文档",
  "prompt": "1. 依次打开目标仓库\\n2. 提取 Stars 与最新 Release\\n3. 输出可点击对比表并关闭多余标签"
}
\`\`\``;
    const parsed = parseGeneratedSkillJson(raw, fallback);
    expect(parsed.name).toBe('开源框架，横评');
    expect(parsed.category).toBe('调研');
    expect(parsed.description).toBe('多标签对比仓库活跃度与文档');
    expect(parsed.prompt).toContain('输出可点击对比表');
  });
});
