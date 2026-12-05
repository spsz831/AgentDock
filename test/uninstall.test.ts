import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { runCli } from '../src/cli';

async function createUninstallFixture() {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-uninstall-'));
  const packageRoot = path.join(tempRoot, 'package');
  await fs.mkdir(path.join(packageRoot, 'payload', 'sources', 'workspace'), { recursive: true });
  await fs.mkdir(path.join(packageRoot, 'payload', 'sources', 'settings'), { recursive: true });
  await fs.mkdir(path.join(packageRoot, 'payload', 'sources', 'claude-json'), { recursive: true });
  await fs.mkdir(path.join(packageRoot, 'meta'), { recursive: true });

  await fs.writeFile(path.join(packageRoot, 'payload', 'sources', 'workspace', 'note.txt'), 'hello', 'utf8');
  await fs.writeFile(path.join(packageRoot, 'payload', 'sources', 'settings', 'settings.json'), '{"ok":true}', 'utf8');
  await fs.writeFile(
    path.join(packageRoot, 'payload', 'sources', 'claude-json', '.claude.json'),
    JSON.stringify({ mcpServers: { github: { type: 'stdio' } } }),
    'utf8',
  );
  await fs.writeFile(
    path.join(packageRoot, 'manifest.resolved.json'),
    JSON.stringify({ project: { name: 'pkg-demo' }, install: { overwrite: false } }, null, 2),
    'utf8',
  );
  await fs.writeFile(
    path.join(packageRoot, 'meta', 'install-plan.json'),
    JSON.stringify({
      targetPath: './restored',
      overwrite: false,
      sources: [
        { id: 'workspace', kind: 'directory', from: 'payload/sources/workspace', to: 'workspace' },
        { id: 'settings', kind: 'file', from: 'payload/sources/settings/settings.json', to: 'settings.json' },
        { id: 'claude-json', kind: 'file', from: 'payload/sources/claude-json/.claude.json', to: '.claude.json', merge: true },
      ],
      templates: [],
    }, null, 2),
    'utf8',
  );

  return { tempRoot, packageRoot };
}

describe('cli uninstall — 语义化整文件合并', () => {
  async function writeRel(root: string, relPath: string, content: string): Promise<void> {
    const abs = path.join(root, ...relPath.split('/'));
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }

  async function setup(): Promise<{ root: string; home: string; pkg: string; target: string }> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-uninstall-semantic-'));
    const home = path.join(root, 'home');
    const pkg = path.join(root, 'pkg');
    const target = path.join(root, 'target');
    await fs.mkdir(home, { recursive: true });
    await fs.mkdir(target, { recursive: true });

    await writeRel(home, '.gemini/settings.json', JSON.stringify({
      model: 'gemini-2.5',
      mcpServers: { github: { command: 'npx' } },
    }, null, 2));
    await writeRel(home, '.continue/config.yaml', [
      'name: demo',
      'version: 0.1.0',
      'models:',
      '  - provider: openai',
      'mcpServers:',
      '  context7:',
      '    command: npx',
      '',
    ].join('\n'));

    // 目标机已有的用户配置：必须保留
    await writeRel(target, '.gemini/settings.json', JSON.stringify({
      theme: 'dark',
      mcpServers: { local: { command: 'node' } },
    }, null, 2));
    await writeRel(target, '.continue/config.yaml', [
      'userKey: keep-me',
      'mcpServers:',
      '  mine:',
      '    command: node',
      '',
    ].join('\n'));

    await runCli(['scan', '--agent', 'all', '--root', home, '--out', path.join(root, 'scan'), '--json']);
    const exported = await runCli(['export', '--from-scan', path.join(root, 'scan', 'agentdock.scan.yml'), '--out', pkg, '--json']);
    expect(exported.exitCode).toBe(0);
    return { root, home, pkg, target };
  }

  it('YAML / JSON 整文件合并卸载后保留用户键，只移除包内容', async () => {
    const { root, pkg, target } = await setup();
    try {
      expect((await runCli(['install', pkg, target, '--json'])).exitCode).toBe(0);
      expect((await runCli(['uninstall', pkg, target, '--json'])).exitCode).toBe(0);

      const gemini = JSON.parse(await fs.readFile(path.join(target, '.gemini/settings.json'), 'utf8')) as {
        theme?: string;
        model?: string;
        mcpServers: Record<string, unknown>;
      };
      expect(gemini.theme).toBe('dark');
      expect(gemini.mcpServers.local).toBeTruthy();
      expect(gemini.model).toBeUndefined();
      expect(gemini.mcpServers.github).toBeUndefined();

      const cont = YAML.parse(await fs.readFile(path.join(target, '.continue/config.yaml'), 'utf8')) as {
        userKey?: string;
        name?: string;
        models?: unknown;
        mcpServers: Record<string, unknown>;
      };
      expect(cont.userKey).toBe('keep-me');
      expect(cont.mcpServers.mine).toBeTruthy();
      expect(cont.name).toBeUndefined();
      expect(cont.models).toBeUndefined();
      expect(cont.mcpServers.context7).toBeUndefined();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('完全由包创建的配置在卸载后清空内容，但保留文件路径', async () => {
    const { root, home, pkg } = await setup();
    const freshTarget = path.join(root, 'fresh-target');
    await fs.mkdir(freshTarget, { recursive: true });
    try {
      expect((await runCli(['install', pkg, freshTarget, '--json'])).exitCode).toBe(0);
      expect(await fs.readFile(path.join(freshTarget, '.gemini/settings.json'), 'utf8')).toContain('gemini-2.5');

      expect((await runCli(['uninstall', pkg, freshTarget, '--json'])).exitCode).toBe(0);

      // 文件路径保留，但包写入的模型 / MCP 全部移除。
      const gemini = JSON.parse(await fs.readFile(path.join(freshTarget, '.gemini/settings.json'), 'utf8')) as Record<string, unknown>;
      expect(gemini).toEqual({});
      const cont = YAML.parse(await fs.readFile(path.join(freshTarget, '.continue/config.yaml'), 'utf8'));
      expect(cont ?? {}).toEqual({});
      // 语义扫描会把 .gemini/GEMINI.md 作为 memory 迁移；本例 home 没有该文件，确认未凭空创建。
      await expect(fs.access(path.join(home, '.gemini/GEMINI.md'))).rejects.toBeTruthy();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('cli uninstall command', () => {
  it('removes installed files and reverses merges after a real install', async () => {
    const { tempRoot, packageRoot } = await createUninstallFixture();
    const targetRoot = path.join(tempRoot, 'target');
    await runCli(['install', packageRoot, targetRoot]);

    const result = await runCli(['uninstall', packageRoot, targetRoot]);

    expect(result.exitCode).toBe(0);
    await expect(fs.access(path.join(targetRoot, 'settings.json'))).rejects.toBeTruthy();
    await expect(fs.access(path.join(targetRoot, 'workspace'))).rejects.toBeTruthy();
    // The package's mcpServer must be gone, even though the .claude.json file remains.
    const claude = JSON.parse(await fs.readFile(path.join(targetRoot, '.claude.json'), 'utf8')) as {
      mcpServers?: Record<string, unknown>;
    };
    expect(claude.mcpServers?.github).toBeUndefined();
  });

  it('does not delete anything under --dry-run', async () => {
    const { tempRoot, packageRoot } = await createUninstallFixture();
    const targetRoot = path.join(tempRoot, 'target');
    await runCli(['install', packageRoot, targetRoot]);

    const result = await runCli(['uninstall', packageRoot, targetRoot, '--dry-run']);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.some((l) => l.includes('REMOVE') && l.includes('settings.json'))).toBe(true);
    // Nothing was actually removed.
    await expect(fs.access(path.join(targetRoot, 'settings.json'))).resolves.toBeUndefined();
  });

  it('skips a modified file without --force, removes it with --force', async () => {
    const { tempRoot, packageRoot } = await createUninstallFixture();
    const targetRoot = path.join(tempRoot, 'target');
    await runCli(['install', packageRoot, targetRoot]);
    await fs.writeFile(path.join(targetRoot, 'settings.json'), '{"changed":true}', 'utf8');

    const skip = await runCli(['uninstall', packageRoot, targetRoot]);
    expect(skip.exitCode).toBe(0);
    expect(skip.stdout.some((l) => l.includes('SKIP(modified)') && l.includes('settings.json'))).toBe(true);
    await expect(fs.readFile(path.join(targetRoot, 'settings.json'), 'utf8')).resolves.toContain('changed');

    const force = await runCli(['uninstall', packageRoot, targetRoot, '--force']);
    expect(force.stdout.some((l) => l.includes('REMOVE') && l.includes('settings.json'))).toBe(true);
    await expect(fs.access(path.join(targetRoot, 'settings.json'))).rejects.toBeTruthy();
  });

  it('keeps the user\'s own mcpServers while removing the package\'s', async () => {
    const { tempRoot, packageRoot } = await createUninstallFixture();
    const targetRoot = path.join(tempRoot, 'target');
    await fs.mkdir(targetRoot, { recursive: true });
    await fs.writeFile(
      path.join(targetRoot, '.claude.json'),
      JSON.stringify({ mcpServers: { userServer: { type: 'stdio' } } }),
      'utf8',
    );

    await runCli(['install', packageRoot, targetRoot]);
    const result = await runCli(['uninstall', packageRoot, targetRoot]);

    expect(result.exitCode).toBe(0);
    const claude = JSON.parse(await fs.readFile(path.join(targetRoot, '.claude.json'), 'utf8')) as {
      mcpServers: Record<string, unknown>;
    };
    expect(claude.mcpServers.github).toBeUndefined();
    expect(claude.mcpServers.userServer).toBeDefined();
  });

  it('reports skip-missing and stays clean when the target is empty', async () => {
    const { tempRoot, packageRoot } = await createUninstallFixture();
    const targetRoot = path.join(tempRoot, 'empty-target');

    const result = await runCli(['uninstall', packageRoot, targetRoot]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.some((l) => l.includes('SKIP(missing)'))).toBe(true);
  });
});
