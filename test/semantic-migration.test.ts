import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { runCli } from '../src/cli';
import { runScan } from '../src/core/scan';
import { exportFromScan } from '../src/core/scan-export';
import { installPackage } from '../src/core/installer';
import type { AgentDockManifestV3 } from '../src/manifest/types';
import { agentConfigFiles } from '../src/agents/registry';

const REAL_TOKEN = 'ghp_SEMANTIC1234567890ABCDEF';
const AMP_TOKEN = 'sk-ampSECRET000000000000';

async function makeRoot(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'ad-semantic-'));
}

async function writeRel(root: string, relPath: string, content: string): Promise<void> {
  const abs = path.join(root, ...relPath.split('/'));
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

async function readRel(root: string, relPath: string): Promise<string> {
  return fs.readFile(path.join(root, ...relPath.split('/')), 'utf8');
}

async function dumpFiles(root: string): Promise<string> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        out.push(await fs.readFile(full, 'utf8'));
      }
    }
  }
  await walk(root);
  return out.join('\n');
}

async function cleanup(dirs: string[]): Promise<void> {
  await Promise.all(dirs.map((dir) => fs.rm(dir, { recursive: true, force: true })));
}

async function makeSemanticHome(): Promise<string> {
  const root = await makeRoot();

  // Gemini：JSON + 指令文件
  await writeRel(root, '.gemini/settings.json', JSON.stringify({
    model: 'gemini-2.5',
    mcpServers: {
      github: { command: 'npx', env: { GITHUB_TOKEN: REAL_TOKEN } },
    },
  }, null, 2));
  await writeRel(root, '.gemini/GEMINI.md', '# Gemini 全局指令\n');

  // Continue：YAML MCP + 规则目录
  await writeRel(root, '.continue/config.yaml', [
    'name: demo',
    'version: 0.1.0',
    'models:',
    '  - provider: openai',
    'mcpServers:',
    '  context7:',
    '    command: npx',
    '    args: ["-y", "@upstash/context7-mcp"]',
    '',
  ].join('\n'));
  await writeRel(root, '.continue/rules/style.md', '# 规则：中文注释\n');

  // Kimi：TOML 设置 + 独立 MCP 文件
  await writeRel(root, '.kimi/config.toml', 'model = "kimi-k2"\n');
  await writeRel(root, '.kimi-code/mcp.json', JSON.stringify({
    mcpServers: { filesystem: { command: 'npx' } },
  }));

  // Amp：JSONC + 带点的字面量键
  await writeRel(root, '.config/amp/settings.jsonc', [
    '{',
    '  // Amp 使用带点的顶层键',
    '  "amp.mcpServers": {',
    '    "web": { "command": "npx", "env": { "API_KEY": "' + AMP_TOKEN + '" } }',
    '  },',
    '}',
    '',
  ].join('\n'));

  // CodeBuddy：指令 + 规则 + 技能 + 子代理
  await writeRel(root, '.codebuddy/mcp.json', JSON.stringify({
    mcpServers: { memory: { command: 'npx' } },
  }));
  await writeRel(root, '.codebuddy/CODEBUDDY.md', '# CodeBuddy 指令\n');
  await writeRel(root, '.codebuddy/rules/style.md', '# 规则\n');
  await writeRel(root, '.codebuddy/skills/review/SKILL.md', '# review skill\n');
  await writeRel(root, '.codebuddy/agents/planner.md', '# planner\n');

  // Goose：YAML extensions 即 MCP（路径按平台注册表）
  await writeRel(root, agentConfigFiles('goose')[0].relPath, [
    'extensions:',
    '  developer:',
    '    type: builtin',
    '',
  ].join('\n'));

  // DeepSeek Harness：profiles 目录下的补丁配置
  await writeRel(root, '.dsh/settings.yaml', 'model: dsh\n');
  await writeRel(root, '.dsh/profiles/dev/cordis.patch.yml', [
    'mcp:',
    '  profile-memory:',
    '    command: npx',
    '',
  ].join('\n'));

  // Amazon Q：CLI agents 目录
  await writeRel(root, '.aws/amazonq/agents/default.json', JSON.stringify({ mcpServers: {} }));
  await writeRel(root, '.aws/amazonq/cli-agents/reviewer.json', JSON.stringify({ name: 'reviewer' }));

  // OpenCode V2：MCP 位于 mcp.servers
  await writeRel(root, '.config/opencode/opencode.json', JSON.stringify({
    mcp: { servers: { 'v2-memory': { type: 'local', command: ['echo'] } } },
  }, null, 2));

  // omp：用户级 MCP 在 mcp.json，设置 / 模型在 yml
  await writeRel(root, '.omp/agent/config.yml', 'model: omp\n');
  await writeRel(root, '.omp/agent/models.yml', 'providers: {}\n');
  await writeRel(root, '.omp/agent/mcp.json', JSON.stringify({
    mcpServers: { 'omp-memory': { command: 'npx' } },
  }, null, 2));

  // Pi：官方用户级目录 ~/.pi/agent（mcp.json + settings.json + skills）
  await writeRel(root, '.pi/agent/settings.json', JSON.stringify({ model: 'pi' }, null, 2));
  await writeRel(root, '.pi/agent/mcp.json', JSON.stringify({
    mcpServers: { docs: { command: 'npx' } },
  }, null, 2));
  await writeRel(root, '.pi/agent/AGENTS.md', '# Pi 全局指令\n');
  await writeRel(root, '.pi/agent/SYSTEM.md', '# Pi 系统提示\n');
  await writeRel(root, '.pi/agent/APPEND_SYSTEM.md', '# Pi 追加提示\n');
  await writeRel(root, '.pi/agent/skills/lint/SKILL.md', '# lint skill\n');

  return root;
}

describe('v1.4 语义化迁移（MCP / instructions / rules / skills）', () => {
  it('scan --agent all 覆盖 JSON / YAML / TOML / JSONC 工具并隔离机密', async () => {
    const root = await makeSemanticHome();
    const scanDir = await makeRoot();

    const { manifest } = await runScan({ agent: 'all', root, out: scanDir });

    expect(manifest.scanRoot).toBe(root);
    expect(manifest.agents.gemini?.mcp.map((entry) => entry.ref)).toContain('.gemini/settings.json#mcpServers.github');
    expect(manifest.agents.gemini?.memory.map((entry) => entry.ref)).toContain('.gemini/GEMINI.md');
    expect(manifest.agents.continue?.mcp).toHaveLength(1);
    expect(manifest.agents.continue?.memory.map((entry) => entry.ref)).toContain('.continue/rules/style.md');
    expect(manifest.agents.kimi?.mcp).toHaveLength(1);
    expect(manifest.agents.amp?.mcp[0]?.ref).toBe('.config/amp/settings.jsonc#amp.mcpServers.web');
    expect(manifest.agents.codebuddy?.skills).toHaveLength(1);
    expect(manifest.agents.codebuddy?.agents).toHaveLength(1);
    expect(manifest.agents.goose?.mcp[0]?.ref).toContain('#extensions.developer');
    expect(manifest.agents['deepseek-harness']?.settings.some((entry) => entry.ref === '.dsh/profiles/dev/cordis.patch.yml')).toBe(true);
    expect(manifest.agents['deepseek-harness']?.mcp.map((entry) => entry.ref))
      .toContain('.dsh/profiles/dev/cordis.patch.yml#mcp.profile-memory');
    expect(manifest.agents['amazon-q']?.agents).toHaveLength(1);
    expect(manifest.agents.opencode?.mcp[0]?.ref)
      .toBe('.config/opencode/opencode.json#mcp.servers.v2-memory');
    expect(manifest.agents.omp?.mcp.map((entry) => entry.ref))
      .toContain('.omp/agent/mcp.json#mcpServers.omp-memory');
    expect(manifest.agents.omp?.settings).toHaveLength(3);
    expect(manifest.agents.pi?.mcp[0]?.ref).toBe('.pi/agent/mcp.json#mcpServers.docs');
    expect(manifest.agents.pi?.memory.map((entry) => entry.ref)).toContain('.pi/agent/AGENTS.md');
    expect(manifest.agents.pi?.memory.map((entry) => entry.ref)).toContain('.pi/agent/SYSTEM.md');
    expect(manifest.agents.pi?.memory.map((entry) => entry.ref)).toContain('.pi/agent/APPEND_SYSTEM.md');
    expect(manifest.agents.pi?.skills).toHaveLength(1);

    // 机密只保留打码样例，不落真实值
    expect(manifest.secrets.some((secret) => secret.key === 'AGENTDOCK_GEMINI_GITHUB_TOKEN')).toBe(true);
    const dump = await dumpFiles(scanDir);
    expect(dump).not.toContain(REAL_TOKEN);
    expect(dump).not.toContain(AMP_TOKEN);

    await cleanup([root, scanDir]);
  });

  it('export → install：多格式配置整文件合并，指令 / 规则 / 技能随包迁移', async () => {
    const root = await makeSemanticHome();
    const scanDir = await makeRoot();
    const pkgDir = await makeRoot();

    await runScan({ agent: 'all', root, out: scanDir });
    await exportFromScan({ scanManifestPath: path.join(scanDir, 'agentdock.scan.yml'), out: pkgDir });

    const pkgDump = await dumpFiles(pkgDir);
    expect(pkgDump).not.toContain(REAL_TOKEN);
    expect(pkgDump).not.toContain(AMP_TOKEN);
    expect(pkgDump).toContain('{{AGENTDOCK_GEMINI_GITHUB_TOKEN}}');

    // 目标机已有 Gemini 配置：合并应保留 theme / 已有 server，并加入包里的 server
    const target = await makeRoot();
    await writeRel(target, '.gemini/settings.json', JSON.stringify({
      theme: 'dark',
      mcpServers: { local: { command: 'node' } },
    }, null, 2));

    await installPackage(pkgDir, target);

    const gemini = JSON.parse(await readRel(target, '.gemini/settings.json')) as {
      theme?: string;
      mcpServers: Record<string, unknown>;
    };
    expect(gemini.theme).toBe('dark');
    expect(gemini.mcpServers.local).toBeTruthy();
    expect(gemini.mcpServers.github).toBeTruthy();
    expect((gemini.mcpServers.github as { env: Record<string, string> }).env.GITHUB_TOKEN)
      .toBe('{{AGENTDOCK_GEMINI_GITHUB_TOKEN}}');

    // YAML / TOML / JSONC 目标文件都以正确格式落地
    const continueConfig = YAML.parse(await readRel(target, '.continue/config.yaml')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(continueConfig.mcpServers.context7).toBeTruthy();
    expect(await readRel(target, '.kimi/config.toml')).toContain('kimi-k2');
    expect(JSON.parse(await readRel(target, '.kimi-code/mcp.json')).mcpServers.filesystem).toBeTruthy();
    const amp = JSON.parse(await readRel(target, '.config/amp/settings.jsonc')) as {
      'amp.mcpServers': Record<string, { env: Record<string, string> }>;
    };
    expect(amp['amp.mcpServers'].web.env.API_KEY).toBe('{{AGENTDOCK_AMP_API_KEY}}');

    // 指令 / 规则 / 技能 / 子代理
    expect(await readRel(target, '.gemini/GEMINI.md')).toContain('Gemini 全局指令');
    expect(await readRel(target, '.continue/rules/style.md')).toContain('规则');
    expect(await readRel(target, '.codebuddy/skills/review/SKILL.md')).toContain('review skill');
    expect(await readRel(target, '.codebuddy/agents/planner.md')).toContain('planner');
    expect(await readRel(target, '.aws/amazonq/cli-agents/reviewer.json')).toContain('reviewer');
    expect(await readRel(target, '.pi/agent/AGENTS.md')).toContain('Pi 全局指令');
    expect(await readRel(target, '.pi/agent/SYSTEM.md')).toContain('Pi 系统提示');
    expect(await readRel(target, '.pi/agent/APPEND_SYSTEM.md')).toContain('Pi 追加提示');
    expect(await readRel(target, '.pi/agent/skills/lint/SKILL.md')).toContain('lint skill');

    // 幂等重装
    await expect(installPackage(pkgDir, target)).resolves.toBeTruthy();

    await cleanup([root, scanDir, pkgDir, target]);
  });

  it('scan 命令接受任意已注册工具，未知工具返回 UNKNOWN_AGENT', async () => {
    const root = await makeSemanticHome();
    const scanDir = await makeRoot();

    const ok = await runCli(['scan', '--agent', 'gemini', '--root', root, '--out', scanDir, '--json']);
    expect(ok.exitCode).toBe(0);
    const manifest = YAML.parse(await readRel(scanDir, 'agentdock.scan.yml')) as AgentDockManifestV3;
    expect(manifest.agents.gemini?.mcp).toHaveLength(1);
    expect(manifest.agents.claude).toBeUndefined();

    const unknown = await runCli(['scan', '--agent', 'nope', '--root', root, '--out', scanDir, '--json']);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stdout.join('\n')).toContain('UNKNOWN_AGENT');

    await cleanup([root, scanDir]);
  });
});
