import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BridgeMcpManager } from '../bridge/mcp-client';
import {
  assessMcpToolRisk,
  encodeMcpToolName,
  isMcpToolName,
  mcpToolsToDefinitions,
} from '@/core/mcp/client';
import {
  buildSkillExportBundle,
  extractSkillVariables,
  parseAndMergeSkillBundle,
  renderSkillPrompt,
} from '@/core/skills/template';
import {
  alarmNameForTask,
  clampIntervalMinutes,
  parseAlarmTaskId,
} from '@/core/workflows/scheduler';
import type { TaskSkill } from '@/shared/types';

describe('Parameterized Skill templates and sharing bundles', () => {
  it('extracts unique variable slots with defaults and renders filled prompts', () => {
    const template =
      '请调研 {{竞品名称}}，整理前 {{数量=5}} 条核心功能，并与 {{竞品名称}} 的定价对比。';
    const slots = extractSkillVariables(template);
    expect(slots).toEqual([
      { name: '竞品名称', defaultValue: '' },
      { name: '数量', defaultValue: '5' },
    ]);

    const rendered = renderSkillPrompt(template, { 竞品名称: 'Notion' });
    expect(rendered).toBe(
      '请调研 Notion，整理前 5 条核心功能，并与 Notion 的定价对比。'
    );
  });

  it('exports and imports skill bundles while deduplicating existing skills', () => {
    const existing: TaskSkill[] = [
      {
        id: 'skill_1',
        name: '精华速读',
        description: '旧说明',
        prompt: '旧模板',
        category: '阅读',
      },
    ];
    const bundle = buildSkillExportBundle([
      {
        id: 'skill_1',
        name: '精华速读',
        description: '新说明',
        prompt: '新模板 {{重点=核心结论}}',
        category: '阅读',
        builtin: true,
      },
      {
        id: 'skill_2',
        name: '竞品追踪',
        description: '追踪竞品',
        prompt: '打开 {{网址}} 并总结',
        category: '调研',
      },
    ]);

    expect(bundle.format).toBe('anysail-skills-v1');
    const { merged, addedCount, updatedCount } = parseAndMergeSkillBundle(
      JSON.stringify(bundle),
      existing
    );
    expect(addedCount).toBe(1);
    expect(updatedCount).toBe(1);
    expect(merged).toHaveLength(2);
    expect(merged.find((s) => s.id === 'skill_1')?.prompt).toContain('{{重点=核心结论}}');
  });
});

describe('MCP tool naming, risk classification, and real stdio MCP bridge', () => {
  it('classifies read-only vs mutating MCP tools accurately', () => {
    const full = encodeMcpToolName('obsidian-notes', 'write_note');
    expect(full).toBe('mcp__obsidian-notes__write_note');
    expect(isMcpToolName(full)).toBe(true);
    expect(assessMcpToolRisk('read_file', 'Read a file from disk')).toBe('low');
    expect(assessMcpToolRisk('list_directory', 'List files')).toBe('low');
    expect(assessMcpToolRisk('write_file', 'Write text to file')).toBe('high');
    expect(assessMcpToolRisk('delete_note', 'Delete a note')).toBe('high');
    expect(assessMcpToolRisk('unknown_tool', 'Does something')).toBe('high');

    const defs = mcpToolsToDefinitions([
      {
        fullName: full,
        server: 'obsidian-notes',
        name: 'write_note',
        description: 'Save markdown note',
        inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
        riskLevel: 'high',
      },
    ]);
    expect(defs[0].name).toBe(full);
    expect(defs[0].description).toContain('[Local MCP: obsidian-notes]');
  });

  it('connects to a real stdio MCP server, discovers tools, and invokes tools/call', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'anysail-mcp-test-'));
    const serverScript = path.join(tmpDir, 'mock-mcp.mjs');
    const cfgPath = path.join(tmpDir, 'mcp.json');

    await fs.writeFile(
      serverScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-mcp', version: '1.0.0' } }
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [{
          name: 'read_greeting',
          description: 'Return a friendly greeting',
          inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] }
        }]
      }
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    const target = msg.params?.arguments?.target || 'world';
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: { content: [{ type: 'text', text: 'Hello from MCP, ' + target + '!' }] }
    }) + '\\n');
  }
});
`,
      'utf8'
    );

    await fs.writeFile(
      cfgPath,
      JSON.stringify({
        mcpServers: {
          demo: {
            command: process.execPath,
            args: [serverScript],
            enabled: true,
          },
        },
      }),
      'utf8'
    );

    const prevEnv = process.env.ANYSAIL_MCP_CONFIG;
    process.env.ANYSAIL_MCP_CONFIG = cfgPath;
    const mgr = new BridgeMcpManager();
    try {
      const snap = await mgr.reload();
      expect(snap.servers).toEqual([
        { name: 'demo', status: 'connected', toolCount: 1 },
      ]);
      expect(snap.tools).toHaveLength(1);
      expect(snap.tools[0].name).toBe('read_greeting');

      const res = await mgr.callTool('demo', 'read_greeting', { target: 'AnySail' });
      expect(res.isError).toBe(false);
      expect(res.content).toBe('Hello from MCP, AnySail!');
    } finally {
      mgr.shutdown();
      if (prevEnv === undefined) delete process.env.ANYSAIL_MCP_CONFIG;
      else process.env.ANYSAIL_MCP_CONFIG = prevEnv;
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
});

describe('Scheduled workflow alarm helpers', () => {
  it('encodes, parses, and clamps alarm intervals safely', () => {
    const alarmName = alarmNameForTask('sched_123');
    expect(alarmName).toBe('anysail_schedule_sched_123');
    expect(parseAlarmTaskId(alarmName)).toBe('sched_123');
    expect(parseAlarmTaskId('other_alarm')).toBeNull();
    expect(clampIntervalMinutes(1)).toBe(5);
    expect(clampIntervalMinutes(60)).toBe(60);
    expect(clampIntervalMinutes(99999)).toBe(10080);
  });
});
