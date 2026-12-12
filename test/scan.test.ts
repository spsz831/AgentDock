import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import { pathExists } from '../src/utils/fs';
import type { AgentDockManifestV3 } from '../src/manifest/types';
import type { ScanReportData } from '../src/core/scan';
import type { CommandJsonReport } from '../src/types/command-report';
import YAML from 'yaml';

const REAL_TOKEN = 'ghp_ABCDEFGHIJ1234567890';

async function createFakeHome(): Promise<string> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-scan-home-'));
  const claudeDir = path.join(home, '.claude');
  await fs.mkdir(path.join(claudeDir, 'skills', 'my-skill'), { recursive: true });
  await fs.mkdir(path.join(claudeDir, 'agents'), { recursive: true });
  await fs.mkdir(path.join(claudeDir, 'plugins'), { recursive: true });
  await fs.mkdir(path.join(claudeDir, 'hooks', 'cache'), { recursive: true });

  await fs.writeFile(
    path.join(claudeDir, 'settings.json'),
    JSON.stringify({
      model: 'claude-opus-4',
      env: { GITHUB_TOKEN: REAL_TOKEN },
      permissions: { allow: ['Read'] },
    }),
    'utf8',
  );
  await fs.writeFile(
    path.join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        github: { type: 'stdio', env: { GITHUB_TOKEN: 'ghp_OTHERTOKENXYZ' } },
      },
    }),
    'utf8',
  );
  await fs.writeFile(path.join(claudeDir, 'skills', 'my-skill', 'SKILL.md'), '# my skill', 'utf8');
  await fs.writeFile(path.join(claudeDir, 'agents', 'planner.md'), '# planner', 'utf8');
  await fs.writeFile(path.join(claudeDir, 'plugins', 'installed_plugins.json'), '{}', 'utf8');
  await fs.writeFile(path.join(claudeDir, 'hooks', 'pre.ps1'), 'Write-Host hi', 'utf8');
  await fs.writeFile(path.join(claudeDir, 'hooks', 'cache', 'junk.txt'), 'should be skipped', 'utf8');
  await fs.writeFile(path.join(claudeDir, 'CLAUDE.md'), '# project memory', 'utf8');

  return home;
}

async function readAllFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    const entries = await fs.readdir(d, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(await fs.readFile(full, 'utf8'));
    }
  }
  await walk(dir);
  return out;
}

describe('cli scan command (Claude MVP)', () => {
  it('produces a v3 manifest with all artifact categories and isolated secrets', async () => {
    const home = await createFakeHome();
    const outDir = path.join(home, 'out');

    const result = await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir]);

    expect(result.exitCode).toBe(0);

    const manifest = YAML.parse(
      await fs.readFile(path.join(outDir, 'agentdock.scan.yml'), 'utf8'),
    ) as AgentDockManifestV3;
    expect(manifest.version).toBe(3);
    const claude = manifest.agents.claude;
    expect(claude).toBeDefined();
    expect(claude?.mcp.length).toBe(1);
    expect(claude?.skills.length).toBe(1);
    expect(claude?.agents.length).toBe(1);
    expect(claude?.plugins.length).toBe(1);
    expect(claude?.hooks.length).toBe(1);
    expect(claude?.memory.length).toBe(1);
    expect(claude?.settings.length).toBe(1);

    // Secret isolated, not left in clear text
    expect(manifest.secrets.some((s) => s.key === 'AGENTDOCK_CLAUDE_GITHUB_TOKEN')).toBe(true);
    expect(manifest.secrets[0]?.sample).toContain('****');

    // Run-state cache skipped (not collected as a hook)
    expect(claude?.hooks.some((h) => h.path.includes('cache'))).toBe(false);
  });

  it('never writes the real token value to disk', async () => {
    const home = await createFakeHome();
    const outDir = path.join(home, 'out');

    await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir]);

    const files = await readAllFiles(outDir);
    const concatenated = files.join('\n');
    expect(concatenated).not.toContain(REAL_TOKEN);
    expect(concatenated).not.toContain('ghp_OTHERTOKENXYZ');

    // .env.example only carries placeholder keys
    const envExample = await fs.readFile(path.join(outDir, '.env.example'), 'utf8');
    expect(envExample).toContain('AGENTDOCK_CLAUDE_GITHUB_TOKEN=');
  });

  it('returns a versioned json report in --json mode', async () => {
    const home = await createFakeHome();
    const outDir = path.join(home, 'out');

    const result = await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir, '--json']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toEqual([]);
    const payload = JSON.parse(result.stdout[0] ?? '{}') as CommandJsonReport<ScanReportData>;
    expect(payload.schemaVersion).toBe(1);
    expect(Number.isNaN(Date.parse(payload.generatedAt))).toBe(false);
    expect(payload.command).toBe('scan');
    expect(payload.success).toBe(true);
    expect(payload.data.agent).toBe('claude');
    expect(payload.data.secretsCount).toBeGreaterThan(0);
    expect(payload.errors).toEqual([]);
  });

  it('scans a Codex environment and populates the codex domain', async () => {
    const home = await createFakeHome();
    const codexDir = path.join(home, '.codex');
    await fs.mkdir(codexDir, { recursive: true });
    await fs.writeFile(
      path.join(codexDir, 'config.toml'),
      'model = "gpt-5"\n\n[mcp_servers.github]\ncommand = "npx"\nenv = { GITHUB_TOKEN = "ghp_REALTOKEN1234567890" }\n',
      'utf8',
    );
    const outDir = path.join(home, 'out');

    const result = await runCli(['scan', '--agent', 'codex', '--root', home, '--out', outDir]);

    expect(result.exitCode).toBe(0);
    const manifest = YAML.parse(
      await fs.readFile(path.join(outDir, 'agentdock.scan.yml'), 'utf8'),
    ) as AgentDockManifestV3;
    expect(manifest.version).toBe(3);
    expect(manifest.agents.codex).toBeDefined();
    expect(manifest.agents.codex?.settings).toHaveLength(1);
    expect(manifest.agents.codex?.settings[0].ref).toBe('config.toml');
    expect(manifest.secrets.some((s) => s.key === 'AGENTDOCK_CODEX_GITHUB_TOKEN')).toBe(true);
  });
});

describe('skill discovery and cached scans', () => {
  it.each([
    ['claude', '.claude/skills'],
    ['codex', '.codex/skills'],
    ['workbuddy', '.workbuddy/skills'],
  ])('discovers valid directories and links for %s and invalidates the cache', async (agent, relDir) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-skills-'));
    const skillsDir = path.join(home, relDir);
    const target = path.join(home, 'linked-target');
    const shared = path.join(home, '.agents', 'skills', 'shared');
    await Promise.all([
      fs.mkdir(path.join(skillsDir, 'ordinary'), { recursive: true }),
      fs.mkdir(target, { recursive: true }),
      fs.mkdir(shared, { recursive: true }),
    ]);
    await fs.writeFile(path.join(shared, 'SKILL.md'), '# shared');
    await fs.symlink(target, path.join(skillsDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const out = path.join(home, 'out');
    const scan = async (): Promise<string[]> => {
      const result = await runCli(['scan', '--agent', agent, '--root', home, '--out', out]);
      expect(result.exitCode).toBe(0);
      const manifest = YAML.parse(await fs.readFile(path.join(out, 'agentdock.scan.yml'), 'utf8')) as AgentDockManifestV3;
      return (manifest.agents[agent]?.skills ?? []).map((entry) => entry.path).sort();
    };
    expect(await scan()).toEqual([]);
    await fs.writeFile(path.join(skillsDir, 'ordinary', 'SKILL.md'), '# ordinary');
    await fs.writeFile(path.join(target, 'SKILL.md'), '# linked');
    expect(await scan()).toEqual([path.join(skillsDir, 'linked'), path.join(skillsDir, 'ordinary')].sort());
    await fs.rm(path.join(target, 'SKILL.md'));
    expect(await scan()).toEqual([path.join(skillsDir, 'ordinary')]);
  });
});

describe('incremental scan index', () => {
  const indexPath = (home: string): string => path.join(home, '.agentdock', 'scan-index.json');

  it('persists an index and re-scans when the config changes', async () => {
    const home = await createFakeHome();
    const outDir = path.join(home, 'out');

    await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir]);
    expect(await pathExists(indexPath(home)), '首次扫描应落盘索引').toBe(true);

    const first = YAML.parse(
      await fs.readFile(path.join(outDir, 'agentdock.scan.yml'), 'utf8'),
    ) as AgentDockManifestV3;
    expect(first.agents.claude?.skills.length).toBe(1);

    // 新增一个技能目录：指纹必须失效，重新扫描才能看到 2 个技能。
    await fs.mkdir(path.join(home, '.claude', 'skills', 'second-skill'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.claude', 'skills', 'second-skill', 'SKILL.md'),
      '# second skill',
      'utf8',
    );

    await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir]);
    const second = YAML.parse(
      await fs.readFile(path.join(outDir, 'agentdock.scan.yml'), 'utf8'),
    ) as AgentDockManifestV3;
    expect(second.agents.claude?.skills.length, '配置变化后应重新扫描').toBe(2);
  });

  it('--no-cache bypasses the index without writing it', async () => {
    const home = await createFakeHome();
    const outDir = path.join(home, 'out');

    await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir, '--no-cache']);
    expect(await pathExists(indexPath(home)), '--no-cache 不应写索引').toBe(false);

    await fs.mkdir(path.join(home, '.claude', 'skills', 'second-skill'), { recursive: true });
    await fs.writeFile(
      path.join(home, '.claude', 'skills', 'second-skill', 'SKILL.md'),
      '# second skill',
      'utf8',
    );

    const result = await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir, '--no-cache']);
    expect(result.exitCode).toBe(0);
    const manifest = YAML.parse(
      await fs.readFile(path.join(outDir, 'agentdock.scan.yml'), 'utf8'),
    ) as AgentDockManifestV3;
    expect(manifest.agents.claude?.skills.length).toBe(2);
    expect(await pathExists(indexPath(home))).toBe(false);
  });

  it('silently degrades when the index file is corrupt', async () => {
    const home = await createFakeHome();
    const outDir = path.join(home, 'out');

    await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir]);
    await fs.writeFile(indexPath(home), 'not-json{', 'utf8');

    const result = await runCli(['scan', '--agent', 'claude', '--root', home, '--out', outDir]);
    expect(result.exitCode).toBe(0);
    const manifest = YAML.parse(
      await fs.readFile(path.join(outDir, 'agentdock.scan.yml'), 'utf8'),
    ) as AgentDockManifestV3;
    expect(manifest.agents.claude?.skills.length).toBe(1);

    // 损坏的索引被重建为合法 JSON。
    const rebuilt = JSON.parse(await fs.readFile(indexPath(home), 'utf8')) as { version: number };
    expect(rebuilt.version).toBe(2);
  });
});
