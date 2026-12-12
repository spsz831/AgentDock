import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { computeReportScore, gradeForScore, runReport } from '../src/core/report';
import { renderReportHtml } from '../src/core/report-html';
import { runReportCommand } from '../src/commands/report';
import type { DoctorCheck, ReportData } from '../src/manifest/types';
import { setLangForTest } from '../src/i18n';

const tmpRoots: string[] = [];

async function makeTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-report-'));
  tmpRoots.push(dir);
  return dir;
}

async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

async function makeClaudeHome(): Promise<string> {
  const home = await makeTmp();
  await writeFile(
    path.join(home, '.claude', 'settings.json'),
    JSON.stringify({ env: { GITHUB_TOKEN: 'ghp_REALVALUE1234567890', theme: 'dark' } }),
  );
  await writeFile(
    path.join(home, '.claude.json'),
    JSON.stringify({
      cwd: '/home/demo/project',
      mcpServers: {
        github: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github@1.2.3'],
          url: 'https://api.github.com',
          env: { GITHUB_TOKEN: 'xoxb-REALOTHER99887766' },
        },
      },
    }),
  );
  await writeFile(path.join(home, '.claude', 'skills', 'my-skill', 'SKILL.md'), '# my skill\n');
  await writeFile(path.join(home, '.claude', 'CLAUDE.md'), '# memory\n');
  return home;
}

afterEach(async () => {
  delete process.env.AGENTDOCK_LANG;
  setLangForTest();
  while (tmpRoots.length) {
    const dir = tmpRoots.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('report', () => {
  it('live: builds score, inventory and writes HTML + JSON', async () => {
    const home = await makeClaudeHome();
    const out = path.join(home, 'report-out');

    const report = await runReport({ agent: 'claude', root: home, out });

    expect(report.mode).toBe('live');
    expect(report.profile).toBe('default');
    // MCP 1 + Skill 1 + Memory 1 + Settings 1
    expect(report.inventory.totalEntries).toBe(4);
    expect(report.inventory.secretsCount).toBeGreaterThan(0);
    expect(report.score).toBe(100);
    expect(report.grade).toBe('A');
    expect(report.checks.some((check) => check.id === 'xinchuang-platform')).toBe(false);

    expect(report.htmlPath).toBe(path.join(out, 'agentdock-report.html'));
    expect(report.jsonPath).toBe(path.join(out, 'agentdock-report.json'));

    const html = await fs.readFile(report.htmlPath!, 'utf8');
    expect(html).toContain('AgentDock Report');
    expect(html).toContain('环境健康度');
    expect(html).toContain('环境清单');
    expect(html).toContain('修复建议');
    expect(html).toContain('下一步');
    expect(html).toContain('agentdock scan --agent all');
    expect(html).toContain('agentdock pack --from-scan');
    expect(html).toContain('可安全分享');
    expect(html).toContain('已脱敏');

    const json = JSON.parse(await fs.readFile(report.jsonPath!, 'utf8')) as typeof report;
    expect(json.profile).toBe('default');
    expect(json.score).toBe(100);
    expect(json.inventory.totalEntries).toBe(4);
  });

  it('live all: discovers shared skills separately from tool inventory', async () => {
    const home = await makeClaudeHome();
    const shared = path.join(home, '.agents', 'skills');
    await writeFile(path.join(shared, 'valid', 'SKILL.md'), '# skill');
    await writeFile(path.join(shared, 'another', 'SKILL.md'), '# another skill');
    await fs.mkdir(path.join(shared, 'missing'));
    await fs.mkdir(path.join(shared, 'invalid', 'SKILL.md'), { recursive: true });
    await writeFile(path.join(shared, 'file.txt'), 'not a skill');
    const out = path.join(home, 'report-out');
    const report = await runReport({ agent: 'all', root: home, out, noCache: true });

    expect(report.sharedSkills).toMatchObject({ path: '<root>/.agents/skills', recognized: 2, unrecognized: 3 });
    expect(JSON.stringify(report.sharedSkills)).not.toContain(home);
    expect(JSON.stringify(report.sharedSkills)).toContain('其他工具可能遗漏');
    expect(report.inventory.totalEntries).toBe(4);
    const json = JSON.parse(await fs.readFile(report.jsonPath!, 'utf8')) as ReportData;
    expect(json.sharedSkills).toEqual(report.sharedSkills);
    const html = await fs.readFile(report.htmlPath!, 'utf8');
    expect(html).toContain('共享 Skills 目录');
    expect(html).toContain('仅依据文件发现');
    expect(html).toContain('未验证工具运行时是否加载');
    expect(html).toContain('不加入工具条目总数');
    expect(html).toContain('其他工具可能遗漏');
    expect(html).not.toContain(shared);
    const single = await runReport({ agent: 'claude', root: home, noCache: true });
    expect(single.sharedSkills).toEqual(report.sharedSkills);
  });

  it('live all: missing shared skills directory is an empty discovery', async () => {
    const home = await makeTmp();
    const report = await runReport({ agent: 'all', root: home, noCache: true });
    expect(report.sharedSkills).toMatchObject({ path: '<root>/.agents/skills', recognized: 0, unrecognized: 0 });
  });

  it('live: unpinned npx -y lowers the score and surfaces the supply-chain check', async () => {
    const home = await makeTmp();
    await writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark' }));
    await writeFile(
      path.join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] } },
      }),
    );
    const out = path.join(home, 'report-out');

    const report = await runReport({ agent: 'claude', root: home, out });

    expect(report.checks.find((check) => check.id === 'supply-chain')?.status).toBe('warn');
    expect(report.score).toBe(92);
    expect(report.grade).toBe('A');
    expect(report.healthy).toBe(true);

    const html = await fs.readFile(report.htmlPath!, 'utf8');
    expect(html).toContain('供应链风险');
  });

  it('xinchuang: adds heuristic checks labeled 需人工确认 (never claims adapted)', async () => {
    const home = await makeClaudeHome();
    const out = path.join(home, 'report-out');

    const report = await runReport({ agent: 'claude', root: home, out, profile: 'xinchuang' });

    expect(report.profile).toBe('xinchuang');
    expect(report.summary).toContain('需人工确认');
    expect(report.checks.find((check) => check.id === 'xinchuang-platform')?.status).toBe('warn');
    expect(report.checks.find((check) => check.id === 'xinchuang-paths')?.status).toBe('warn');
    expect(report.checks.find((check) => check.id === 'xinchuang-runtime')?.status).toBe('warn');
    expect(report.checks.find((check) => check.id === 'xinchuang-endpoints')?.status).toBe('warn');
    // 100 - 4 warns * 8
    expect(report.score).toBe(68);
    expect(report.grade).toBe('C');

    const html = await fs.readFile(report.htmlPath!, 'utf8');
    expect(html).toContain('不构成“已适配”结论');
  });

  it('scan: reads inventory + secrets from the scan manifest', async () => {
    const dir = await makeTmp();
    const claudeJson = path.join(dir, '.claude.json');
    await writeFile(claudeJson, '{}');
    await writeFile(path.join(dir, '.claude', 'skills', 'my-skill', 'SKILL.md'), '# skill\n');
    await writeFile(path.join(dir, '.env.example'), 'AGENTDOCK_CLAUDE_GITHUB_TOKEN=\n');

    const manifestPath = path.join(dir, 'agentdock.scan.yml');
    const yamlPath = (target: string): string => target.replace(/\\/g, '/');
    await writeFile(
      manifestPath,
      [
        'version: 3',
        'project:',
        '  name: demo',
        'agents:',
        '  claude:',
        '    mcp:',
        '      - id: c-mcp-1',
        '        kind: mcp',
        `        path: ${yamlPath(claudeJson)}`,
        '        ref: .claude.json#mcpServers.github',
        '    skills:',
        '      - id: c-skill-1',
        '        kind: skill',
        `        path: ${yamlPath(path.join(dir, '.claude', 'skills', 'my-skill'))}`,
        '        ref: skills/my-skill',
        '    agents: []',
        '    plugins: []',
        '    hooks: []',
        '    memory: []',
        '    settings: []',
        'secrets:',
        '  - key: AGENTDOCK_CLAUDE_GITHUB_TOKEN',
        '    source: .claude.json#mcpServers.github.env.GITHUB_TOKEN',
        'outputs:',
        '  type: directory',
        `  path: ${yamlPath(dir)}`,
      ].join('\n'),
    );

    const report = await runReport({ agent: 'claude', fromScan: manifestPath, out: dir });

    expect(report.mode).toBe('scan');
    expect(report.inventory.totalEntries).toBe(2);
    expect(report.inventory.secretsCount).toBe(1);
    expect(report.healthy).toBe(true);
    expect(report.score).toBe(100);
    expect(report.checks.find((check) => check.id === 'ref-integrity')?.status).toBe('pass');
  });

  it('command: Chinese output summarizes passing checks and keeps actionable warnings', async () => {
    const home = await makeTmp();
    await writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify({}));
    await writeFile(path.join(home, '.claude.json'), JSON.stringify({
      mcpServers: { github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] } },
    }));
    setLangForTest('zh-CN');
    // 不指定 --out 时会写入 cwd/agentdock-report；测试里显式落到临时目录，避免污染仓库。
    const result = await runReportCommand({ agent: 'claude', root: home, out: path.join(home, 'report-out') });
    const output = result.stdout.join('\n');
    expect(output).toContain('AgentDock 体检（本机）');
    expect(output).toContain('检查通过');
    expect(output).toContain('[提醒]');
    expect(output).toContain('处理建议：');
    expect(output).not.toContain('[通过]');
  });

  it('command: --json wraps the report in the standard JSON envelope', async () => {
    const home = await makeClaudeHome();
    const out = path.join(home, 'report-out');

    const result = await runReportCommand({ agent: 'claude', root: home, out, json: true });

    expect(result.exitCode).toBe(0);
    const envelope = JSON.parse(result.stdout[0]) as {
      command: string;
      success: boolean;
      data: { score: number; grade: string; inventory: { totalEntries: number } };
    };
    expect(envelope.command).toBe('report');
    expect(envelope.success).toBe(true);
    expect(envelope.data.score).toBe(100);
    expect(envelope.data.grade).toBe('A');
    expect(envelope.data.inventory.totalEntries).toBe(4);
  });

  it('score: fail/warn penalties are clamped to 0..100', () => {
    const mk = (status: DoctorCheck['status']): DoctorCheck => ({
      id: status,
      label: status,
      status,
      detail: '',
      findings: [],
    });
    expect(computeReportScore([])).toBe(100);
    expect(computeReportScore([mk('pass'), mk('warn')])).toBe(92);
    expect(computeReportScore([mk('fail'), mk('warn')])).toBe(72);
    expect(computeReportScore(Array.from({ length: 10 }, () => mk('fail')))).toBe(0);
    expect(gradeForScore(100)).toBe('A');
    expect(gradeForScore(90)).toBe('A');
    expect(gradeForScore(89)).toBe('B');
    expect(gradeForScore(75)).toBe('B');
    expect(gradeForScore(74)).toBe('C');
    expect(gradeForScore(60)).toBe('C');
    expect(gradeForScore(59)).toBe('D');
  });

  it('inventory rows use each adapter display name', () => {
    const report = {
      mode: 'live',
      target: '',
      healthy: true,
      checks: [],
      summary: '',
      profile: 'default',
      score: 100,
      grade: 'A',
      inventory: {
        agents: [
          { agent: 'pi', mcp: 1, skills: 0, agents: 0, plugins: 0, hooks: 0, memory: 0, settings: 0, total: 1 },
        ],
        totalEntries: 1,
        secretsCount: 0,
      },
    } as unknown as ReportData;

    const html = renderReportHtml(report);
    expect(html).toContain('<strong>Pi</strong>');
    expect(html).not.toContain('<strong>Codex</strong>');
  });
});
