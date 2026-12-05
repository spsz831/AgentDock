import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import {
  AGENT_ADAPTERS,
  agentConfigFiles,
  agentVerification,
  detectInstalledAgents,
  isAgentInstalled,
  normalizeAgentId,
  resolveAgentAdapter,
} from '../src/agents/registry';
import { pathExists } from '../src/utils/fs';

const TOKEN = 'ghp_registryTEST012345678901234567890abc';

async function writeRel(root: string, relPath: string, content: string): Promise<void> {
  const abs = path.join(root, ...relPath.split('/'));
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

async function readRel(root: string, relPath: string): Promise<string> {
  return fs.readFile(path.join(root, ...relPath.split('/')), 'utf8');
}

async function makeRoot(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function lastJson(result: { stdout: string[] }): any {
  return JSON.parse(result.stdout[result.stdout.length - 1]);
}

/** 取适配器声明的相对路径（按注册表实际平台路径，保证跨平台一致）。 */
function declaredPaths(agentId: string): string[] {
  return agentConfigFiles(agentId).map((file) => file.relPath);
}

describe('agent registry', () => {
  it('覆盖全部内置工具，支持别名与未知工具报错', () => {
    expect(AGENT_ADAPTERS.length).toBeGreaterThanOrEqual(37);
    expect(normalizeAgentId('cursor')).toBe('grok-build');
    expect(normalizeAgentId('oh-my-pi')).toBe('omp');
    expect(normalizeAgentId('roo')).toBe('roo-code');
    expect(normalizeAgentId('qwen-code')).toBe('qwen');
    expect(normalizeAgentId('continue-dev')).toBe('continue');
    expect(normalizeAgentId('codebuddy')).toBe('codebuddy');
    expect(normalizeAgentId('kimi-code')).toBe('kimi');
    expect(normalizeAgentId('junie-cli')).toBe('junie');
    expect(normalizeAgentId('tongyi-lingma')).toBe('qoder');
    expect(normalizeAgentId('ALL')).toBe('all');
    expect(resolveAgentAdapter('github-copilot')?.id).toBe('copilot');
    expect(() => normalizeAgentId('not-a-tool')).toThrow(/UNKNOWN_AGENT/);
  });

  it('agentdock agents 列出全部工具并检测本机配置', async () => {
    const root = await makeRoot('ad-agents-');
    const geminiPath = declaredPaths('gemini')[0];
    const ompPath = declaredPaths('omp')[0];
    await writeRel(root, geminiPath, JSON.stringify({ mcpServers: { demo: { command: 'npx' } } }));
    await writeRel(root, ompPath, 'model: omp-model\n');

    const res = await runCli(['agents', '--root', root, '--json']);
    expect(res.exitCode).toBe(0);
    const data = lastJson(res).data;
    expect(data.supported).toBe(AGENT_ADAPTERS.length);
    expect(data.installed).toBe(2);

    const installed = data.agents.filter((agent: any) => agent.installed).map((agent: any) => agent.id);
    expect(installed.sort()).toEqual(['gemini', 'omp']);
    const gemini = data.agents.find((agent: any) => agent.id === 'gemini');
    expect(gemini.configFiles).toContain(geminiPath);
  });

  it('只有语义目录（如 CodeBuddy skills/）时也视为已安装', async () => {
    const root = await makeRoot('ad-agents-semantic-');
    await writeRel(root, '.codebuddy/skills/review/SKILL.md', '# review\n');

    expect(await isAgentInstalled(root, 'codebuddy')).toBe(true);
    expect(await detectInstalledAgents(root)).toContain('codebuddy');

    const res = await runCli(['agents', '--root', root, '--json']);
    expect(res.exitCode).toBe(0);
    const codebuddy = lastJson(res).data.agents.find((agent: any) => agent.id === 'codebuddy');
    expect(codebuddy.installed).toBe(true);
    expect(codebuddy.configFiles).toContain('.codebuddy/skills');
  });

  it('路径可信度分级：已实测 / 文档确认 / 实验性', async () => {
    const confirmed = ['claude', 'codex', 'gemini', 'grok-build', 'trae', 'copilot', 'continue', 'codebuddy', 'pi'];
    for (const id of confirmed) {
      const adapter = resolveAgentAdapter(id);
      expect(adapter, id).toBeTruthy();
      expect(agentVerification(adapter!), id).toBe('confirmed');
    }
    expect(resolveAgentAdapter('pi')?.docs).toContain('docs.pi.dev');
    expect(declaredPaths('omp')).toContain('.omp/agent/mcp.json');
    expect(declaredPaths('omp')).toContain('.omp/agent/models.yml');
    for (const adapter of AGENT_ADAPTERS) {
      expect(adapter.docs, `${adapter.id} 缺少官方文档来源`).toBeTruthy();
    }
    expect(agentVerification(resolveAgentAdapter('void')!)).toBe('experimental');
    expect(agentVerification(resolveAgentAdapter('aider')!)).toBe('documented');

    const root = await makeRoot('ad-agents-verification-');
    const res = await runCli(['agents', '--root', root, '--json']);
    const pi = lastJson(res).data.agents.find((agent: any) => agent.id === 'pi');
    expect(pi.verification).toBe('confirmed');
    expect(pi.docs).toContain('docs.pi.dev');

    const agents = lastJson(res).data.agents;
    expect(agents.find((agent: any) => agent.id === 'claude').capabilities)
      .toMatchObject({ mcp: true, instructions: true, skills: true, agents: true });
    expect(agents.find((agent: any) => agent.id === 'codebuddy').capabilities)
      .toMatchObject({ rules: true, skills: true, agents: true });
    expect(agents.find((agent: any) => agent.id === 'gemini').capabilities)
      .toMatchObject({ mcp: true, instructions: true, configs: true });
    await fs.rm(root, { recursive: true, force: true });
  });

  it('共用 ~/.gemini 的工具按文件归属，不重复声明', () => {
    const declared = AGENT_ADAPTERS.flatMap((adapter) => (
      adapter.configFiles().map((file) => ({ owner: adapter.id, relPath: file.relPath }))
    ));
    const owners = new Map<string, string[]>();
    for (const item of declared) {
      const list = owners.get(item.relPath) ?? [];
      list.push(item.owner);
      owners.set(item.relPath, list);
    }
    const conflicts = [...owners.entries()].filter(([, list]) => new Set(list).size > 1);
    expect(conflicts, `重复归属：${JSON.stringify(conflicts)}`).toEqual([]);

    expect(declaredPaths('gemini')).not.toContain('.gemini/config/mcp_config.json');
    expect(declaredPaths('antigravity')).not.toContain('.gemini/settings.json');
  });
});

describe('snapshot 支持任意工具', () => {
  it('--agent gemini 只采集 Gemini CLI 的配置文件并统计 MCP', async () => {
    const root = await makeRoot('ad-snap-gemini-');
    const [settingsPath, memoryPath] = declaredPaths('gemini');
    await writeRel(root, settingsPath, JSON.stringify({
      model: 'gemini-2.5',
      mcpServers: { demo: { command: 'npx', args: ['-y', 'srv'], env: { API_KEY: TOKEN } } },
    }, null, 2));
    await writeRel(root, memoryPath, '# Gemini memory\n');

    const created = await runCli(['snapshot', '--agent', 'gemini', '--root', root, '--json']);
    expect(created.exitCode).toBe(0);
    const meta = lastJson(created).data;
    expect(meta.agent).toBe('gemini');
    expect(meta.files.map((file: any) => file.relPath).sort()).toEqual([settingsPath, memoryPath].sort());
    expect(meta.counts.mcpCount).toBe(1);

    const stored = await readRel(
      path.join(root, '.agentdock', 'snapshots', meta.id, 'files'),
      settingsPath,
    );
    expect(stored).toContain(TOKEN);
  });

  it('--redact 对 JSON / YAML 中的令牌统一打码', async () => {
    const root = await makeRoot('ad-snap-redact-tools-');
    const geminiSettings = declaredPaths('gemini')[0];
    const ompConfig = declaredPaths('omp')[0];
    await writeRel(root, geminiSettings, JSON.stringify({ env: { API_KEY: TOKEN } }, null, 2));
    await writeRel(root, ompConfig, `model: omp\napi_key: ${TOKEN}\n`);

    const created = await runCli(['snapshot', '--root', root, '--redact', '--json']);
    expect(created.exitCode).toBe(0);
    const meta = lastJson(created).data;
    const base = path.join(root, '.agentdock', 'snapshots', meta.id, 'files');

    expect(await readRel(base, geminiSettings)).not.toContain(TOKEN);
    expect(await readRel(base, geminiSettings)).toContain('REDACTED');
    expect(await readRel(base, ompConfig)).not.toContain(TOKEN);
    expect(await readRel(base, ompConfig)).toContain('REDACTED');
  });

  it('别名 cursor 映射到 grok-build 并采集旧目录配置', async () => {
    const root = await makeRoot('ad-snap-cursor-');
    const cursorMcp = declaredPaths('grok-build')[0];
    expect(cursorMcp).toBe('.cursor/mcp.json');
    await writeRel(root, cursorMcp, JSON.stringify({ mcpServers: { local: { command: 'node' } } }));

    const created = await runCli(['snapshot', '--agent', 'cursor', '--root', root, '--json']);
    expect(created.exitCode).toBe(0);
    const meta = lastJson(created).data;
    expect(meta.agent).toBe('grok-build');
    expect(meta.files.map((file: any) => file.relPath)).toContain(cursorMcp);
  });

  it('第一档工具（Roo Code / Qwen / Continue / Claude Desktop）可采集并比对', async () => {
    const root = await makeRoot('ad-snap-tier1-');
    const rooMcp = declaredPaths('roo-code')[0];
    const qwenSettings = declaredPaths('qwen')[0];
    const continueConfig = declaredPaths('continue')[0];
    const desktopConfig = declaredPaths('claude-desktop')[0];

    await writeRel(root, rooMcp, JSON.stringify({ mcpServers: { demo: { command: 'node' } } }));
    await writeRel(root, qwenSettings, JSON.stringify({ model: 'qwen3', mcpServers: {} }));
    await writeRel(root, continueConfig, 'model: continue-a\nmcpServers: {}\n');
    await writeRel(root, desktopConfig, JSON.stringify({ mcpServers: { local: { command: 'node' } } }));

    const created = await runCli(['snapshot', '--agent', 'all', '--root', root, '--json']);
    expect(created.exitCode).toBe(0);
    const files = lastJson(created).data.files.map((file: any) => file.relPath);
    expect(files).toEqual(expect.arrayContaining([rooMcp, qwenSettings, continueConfig, desktopConfig]));

    await writeRel(root, continueConfig, 'model: continue-b\nmcpServers: {}\n');
    const diff = await runCli(['diff', '--since-last', '--agent', 'all', '--root', root, '--json']);
    expect(diff.exitCode).toBe(0);
    expect(lastJson(diff).data.changes.some((change: any) => (
      change.path === `${continueConfig}#model` && change.change === 'modified'
    ))).toBe(true);
  });

  it('第二档工具（CodeBuddy / Kimi / Amp / Warp）可采集并比对 TOML 与 JSONC', async () => {
    const root = await makeRoot('ad-snap-tier2-');
    const codebuddySettings = '.codebuddy/settings.json';
    const kimiConfig = '.kimi/config.toml';
    const ampSettings = '.config/amp/settings.jsonc';
    const warpMcp = '.warp/mcp.json';

    await writeRel(root, codebuddySettings, JSON.stringify({ mcpServers: { demo: { command: 'node' } } }));
    await writeRel(root, kimiConfig, 'model = "kimi-a"\n[mcp]\n');
    await writeRel(root, ampSettings, '{\n  // Amp 使用带点的顶层键\n  "amp.mcpServers": {},\n}\n');
    await writeRel(root, warpMcp, JSON.stringify({ mcpServers: {} }));

    const created = await runCli(['snapshot', '--agent', 'all', '--root', root, '--json']);
    expect(created.exitCode).toBe(0);
    const files = lastJson(created).data.files.map((file: any) => file.relPath);
    expect(files).toEqual(expect.arrayContaining([codebuddySettings, kimiConfig, ampSettings, warpMcp]));

    await writeRel(root, kimiConfig, 'model = "kimi-b"\n[mcp]\n');
    const diff = await runCli(['diff', '--since-last', '--agent', 'all', '--root', root, '--json']);
    expect(diff.exitCode).toBe(0);
    expect(lastJson(diff).data.changes.some((change: any) => (
      change.path === `${kimiConfig}#model` && change.change === 'modified'
    ))).toBe(true);
  });

  it('--agent all 跨工具采集，diff 能解析 JSONC 注释与 YAML', async () => {
    const root = await makeRoot('ad-snap-multi-');
    const claudeSettings = '.claude/settings.json';
    const geminiSettings = declaredPaths('gemini')[0];
    const opencodeJsonc = '.config/opencode/opencode.jsonc';
    const ompConfig = declaredPaths('omp')[0];

    await writeRel(root, claudeSettings, JSON.stringify({ model: 'model-a', theme: 'dark' }));
    await writeRel(root, geminiSettings, JSON.stringify({ model: 'gemini-2.5', mcpServers: {} }));
    await writeRel(root, opencodeJsonc, '{\n  // 注释不应影响解析\n  "model": "open-a",\n  "mcp": {},\n}\n');
    await writeRel(root, ompConfig, 'model: omp-a\nmcp: {}\n');

    const created = await runCli(['snapshot', '--root', root, '--json']);
    expect(created.exitCode).toBe(0);
    const meta = lastJson(created).data;
    expect(meta.agent).toBe('all');
    expect(meta.files.map((file: any) => file.relPath).sort()).toEqual(
      [claudeSettings, geminiSettings, opencodeJsonc, ompConfig].sort(),
    );

    await writeRel(root, opencodeJsonc, '{\n  "model": "open-b",\n  "mcp": {},\n}\n');
    const diff = await runCli(['diff', '--since-last', '--root', root, '--json']);
    expect(diff.exitCode).toBe(0);
    const changes = lastJson(diff).data.changes;
    expect(changes.some((change: any) => (
      change.path === `${opencodeJsonc}#model` && change.change === 'modified'
    ))).toBe(true);
  });
});

describe('restore / doctor 覆盖新工具', () => {
  it('restore 能还原 YAML 工具配置（按原始字节）', async () => {
    const root = await makeRoot('ad-restore-omp-');
    const ompConfig = declaredPaths('omp')[0];
    const original = 'model: omp-a\nmcp:\n  demo:\n    command: node\n';
    await writeRel(root, ompConfig, original);

    const created = await runCli(['snapshot', '--agent', 'omp', '--root', root, '--json']);
    const id = lastJson(created).data.id;

    await writeRel(root, ompConfig, 'model: broken\n');
    const applied = await runCli(['restore', '--snapshot', id, '--root', root, '--apply', '--json']);
    expect(applied.exitCode).toBe(0);
    expect(await readRel(root, ompConfig)).toBe(original);
  });

  it('doctor --agent gemini 的配置基线检查在关键项消失时失败', async () => {
    const root = await makeRoot('ad-doctor-gemini-');
    const geminiSettings = declaredPaths('gemini')[0];
    await writeRel(root, geminiSettings, JSON.stringify({
      model: 'gemini-2.5',
      mcpServers: { demo: { command: 'node' } },
      selectedAuthType: 'oauth',
      theme: 'dark',
      telemetry: false,
    }, null, 2));

    await runCli(['snapshot', '--agent', 'gemini', '--root', root, '--json']);
    await writeRel(root, geminiSettings, JSON.stringify({ theme: 'light' }, null, 2));

    const res = await runCli(['doctor', '--agent', 'gemini', '--root', root, '--json']);
    const checks = lastJson(res).data.checks;
    const baseline = checks.find((check: any) => check.id === 'config-baseline:gemini');
    expect(baseline?.status).toBe('fail');
    expect(baseline?.findings.some((finding: any) => finding.message.includes('关键配置项消失'))).toBe(true);

    const valid = checks.find((check: any) => check.id === 'config-valid:gemini');
    expect(valid?.status).toBe('pass');
  });

  it('doctor --agent all 自动纳入已安装的其他工具', async () => {
    const root = await makeRoot('ad-doctor-all-');
    await writeRel(root, '.claude/settings.json', JSON.stringify({ model: 'm' }));
    const ompConfig = declaredPaths('omp')[0];
    await writeRel(root, ompConfig, 'model: omp-a\n');

    const res = await runCli(['doctor', '--agent', 'all', '--root', root, '--json']);
    expect(lastJson(res).data.agent).toBe('all');
    const ids = lastJson(res).data.checks.map((check: any) => check.id);
    expect(ids).toContain('config-baseline');
    expect(ids).toContain('config-baseline:omp');
  });

  it('未知工具在 snapshot / doctor 中给出稳定错误', async () => {
    const root = await makeRoot('ad-unknown-');
    const snapshot = await runCli(['snapshot', '--agent', 'nope', '--root', root, '--json']);
    expect(snapshot.exitCode).toBe(1);
    expect(lastJson(snapshot).errors[0].message).toContain('UNKNOWN_AGENT');

    const doctor = await runCli(['doctor', '--agent', 'nope', '--root', root, '--json']);
    expect(doctor.exitCode).toBe(2);
    expect(lastJson(doctor).errors[0].message).toContain('UNKNOWN_AGENT');
  });

  it('快照目录始终限制在临时 root 内', async () => {
    const root = await makeRoot('ad-containment-');
    const geminiSettings = declaredPaths('gemini')[0];
    await writeRel(root, geminiSettings, JSON.stringify({ model: 'gemini' }));

    const created = await runCli(['snapshot', '--agent', 'gemini', '--root', root, '--json']);
    const id = lastJson(created).data.id;
    expect(await pathExists(path.join(root, '.agentdock', 'snapshots', id, 'snapshot.json'))).toBe(true);
  });
});
