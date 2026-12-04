import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import { pathExists } from '../src/utils/fs';

const REAL_TOKEN = 'ghp_abcdefghijABCDEFGHIJ0123456789abcdxyz0';
const SKILL_REL = path.join('.claude', 'skills', 'demo', 'SKILL.md');

async function write(root: string, rel: string, content: string): Promise<void> {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

async function makeHome(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await write(root, '.claude.json', JSON.stringify({
    mcpServers: {
      github: { command: 'npx', args: ['-y', 'srv'], env: { GITHUB_TOKEN: REAL_TOKEN } },
    },
  }));
  await write(root, path.join('.claude', 'settings.json'), JSON.stringify({ model: 'test-model' }));
  await write(root, SKILL_REL, '# demo skill v1');
  await write(root, path.join('.claude', 'agents', 'planner.md'), '# planner');
  await write(root, path.join('.claude', 'CLAUDE.md'), '# memory');
  await write(root, path.join('.codex', 'config.toml'), 'model = "test"\n');
  await write(root, path.join('.codex', 'AGENTS.md'), '# codex memory');
  return root;
}

async function tempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

afterEach(() => {
  delete process.env.AGENTDOCK_SYNC_PASSPHRASE;
});

describe('cli sync command', () => {
  it('push/pull 默认 dry-run 不落盘，--apply 完整往返且密钥保持占位符', async () => {
    const src = await makeHome('ad-sync-src-');
    const dest = await tempDir('ad-sync-dest-');
    const target = path.join(await tempDir('ad-sync-target-'), 'bundle');

    const dryPush = await runCli(['sync', 'push', target, '--root', src]);
    expect(dryPush.exitCode).toBe(0);
    expect(await pathExists(target)).toBe(false);

    const push = await runCli(['sync', 'push', target, '--root', src, '--apply']);
    expect(push.exitCode).toBe(0);
    expect(await pathExists(path.join(target, 'manifest.resolved.json'))).toBe(true);

    const dryPull = await runCli(['sync', 'pull', target, '--root', dest]);
    expect(dryPull.exitCode).toBe(0);
    expect(await pathExists(path.join(dest, '.claude.json'))).toBe(false);

    const pull = await runCli(['sync', 'pull', target, '--root', dest, '--apply']);
    expect(pull.exitCode).toBe(0);
    expect(await fs.readFile(path.join(dest, SKILL_REL), 'utf8')).toBe('# demo skill v1');

    const claudeJson = JSON.parse(await fs.readFile(path.join(dest, '.claude.json'), 'utf8')) as {
      mcpServers: Record<string, { env: Record<string, string> }>;
    };
    const token = claudeJson.mcpServers.github.env.GITHUB_TOKEN;
    expect(token).not.toBe(REAL_TOKEN);
    expect(token.startsWith('{{')).toBe(true);

    // 运行态与快照目录绝不进入 bundle
    const names = await fs.readdir(target);
    expect(names).not.toContain('auth.json');
  });

  it('push 冲突默认跳过，--overwrite 才更新目标', async () => {
    const src = await makeHome('ad-sync-src-');
    const target = path.join(await tempDir('ad-sync-target-'), 'bundle');

    await runCli(['sync', 'push', target, '--root', src, '--apply']);
    await write(src, SKILL_REL, '# demo skill v2');

    const conflictPush = await runCli(['sync', 'push', target, '--root', src, '--apply']);
    expect(conflictPush.exitCode).toBe(0);
    expect(conflictPush.stdout.join('\n')).toContain('CONFLICT');
    const payloadSkill = path.join(target, 'payload', 'sources', SKILL_REL);
    expect(await fs.readFile(payloadSkill, 'utf8')).toBe('# demo skill v1');

    const overwritePush = await runCli(['sync', 'push', target, '--root', src, '--apply', '--overwrite']);
    expect(overwritePush.exitCode).toBe(0);
    expect(await fs.readFile(payloadSkill, 'utf8')).toBe('# demo skill v2');
  });

  it('pull 冲突保留本地修改，--overwrite 覆盖后可 undo 回滚', async () => {
    const src = await makeHome('ad-sync-src-');
    const dest = await tempDir('ad-sync-dest-');
    const target = path.join(await tempDir('ad-sync-target-'), 'bundle');

    await runCli(['sync', 'push', target, '--root', src, '--apply']);
    await runCli(['sync', 'pull', target, '--root', dest, '--apply']);

    await write(dest, SKILL_REL, 'local-edit');
    await write(src, SKILL_REL, 'remote-v2');
    await runCli(['sync', 'push', target, '--root', src, '--apply', '--overwrite']);

    const keepLocal = await runCli(['sync', 'pull', target, '--root', dest, '--apply']);
    expect(keepLocal.exitCode).toBe(0);
    expect(await fs.readFile(path.join(dest, SKILL_REL), 'utf8')).toBe('local-edit');

    const overwritePull = await runCli(['sync', 'pull', target, '--root', dest, '--apply', '--overwrite']);
    expect(overwritePull.exitCode).toBe(0);
    expect(await fs.readFile(path.join(dest, SKILL_REL), 'utf8')).toBe('remote-v2');

    const undo = await runCli(['sync', '--undo', '--root', dest]);
    expect(undo.exitCode).toBe(0);
    expect(await fs.readFile(path.join(dest, SKILL_REL), 'utf8')).toBe('local-edit');
  });

  it('undo 跳过同步后被用户修改的文件', async () => {
    const src = await makeHome('ad-sync-src-');
    const dest = await tempDir('ad-sync-dest-');
    const target = path.join(await tempDir('ad-sync-target-'), 'bundle');

    await runCli(['sync', 'push', target, '--root', src, '--apply']);
    await runCli(['sync', 'pull', target, '--root', dest, '--apply']);

    await write(dest, SKILL_REL, 'user-edit-after-sync');
    const undo = await runCli(['sync', '--undo', '--root', dest]);
    expect(undo.exitCode).toBe(0);
    expect(undo.stdout.join('\n')).toContain('MODIFIED');
    expect(await fs.readFile(path.join(dest, SKILL_REL), 'utf8')).toBe('user-edit-after-sync');
  });

  it('selective 按类别 include/exclude，且支持 sync.yaml 配置', async () => {
    const src = await makeHome('ad-sync-src-');
    const target = path.join(await tempDir('ad-sync-target-'), 'bundle');

    const selective = await runCli([
      'sync', 'push', target, '--root', src,
      '--mode', 'selective', '--include', 'claude', '--exclude', 'agents', '--apply',
    ]);
    expect(selective.exitCode).toBe(0);
    expect(await pathExists(path.join(target, 'payload', 'sources', SKILL_REL))).toBe(true);
    expect(await pathExists(path.join(target, 'payload', 'sources', '.claude', 'agents', 'planner.md'))).toBe(false);
    expect(await pathExists(path.join(target, 'payload', 'sources', '.codex', 'config.toml'))).toBe(false);

    const configDir = await tempDir('ad-sync-config-');
    const configPath = path.join(configDir, 'sync.yaml');
    await fs.writeFile(configPath, 'mode: selective\ninclude:\n  - claude:skills\n', 'utf8');
    const target2 = path.join(configDir, 'bundle2');
    const viaConfig = await runCli(['sync', 'push', target2, '--root', src, '--config', configPath, '--apply']);
    expect(viaConfig.exitCode).toBe(0);
    expect(await pathExists(path.join(target2, 'payload', 'sources', SKILL_REL))).toBe(true);
    expect(await pathExists(path.join(target2, 'payload', 'sources', '.claude.json'))).toBe(false);
    expect(await pathExists(path.join(target2, 'payload', 'sources', '.agentdock-mcp.json'))).toBe(false);

    const emptySelective = await runCli(['sync', 'push', target2, '--root', src, '--mode', 'selective', '--apply']);
    expect(emptySelective.exitCode).toBe(1);
  });

  it('--with-env 加密往返；口令错误或未提供时报错', async () => {
    const src = await makeHome('ad-sync-src-');
    const dest = await tempDir('ad-sync-dest-');
    const target = path.join(await tempDir('ad-sync-target-'), 'bundle');
    const envContent = `GITHUB_TOKEN=${REAL_TOKEN}\nOTHER=1\n`;
    await write(src, '.env', envContent);

    process.env.AGENTDOCK_SYNC_PASSPHRASE = 'correct-horse';
    const push = await runCli(['sync', 'push', target, '--root', src, '--with-env', '--apply']);
    expect(push.exitCode).toBe(0);
    const encPath = path.join(target, '.env.agentdock.enc');
    const enc = await fs.readFile(encPath);
    expect(enc.includes(REAL_TOKEN)).toBe(false);

    const pull = await runCli(['sync', 'pull', target, '--root', dest, '--with-env', '--apply']);
    expect(pull.exitCode).toBe(0);
    expect(await fs.readFile(path.join(dest, '.env'), 'utf8')).toBe(envContent);

    process.env.AGENTDOCK_SYNC_PASSPHRASE = 'wrong';
    const dest2 = await tempDir('ad-sync-dest2-');
    const badPull = await runCli(['sync', 'pull', target, '--root', dest2, '--with-env', '--apply']);
    expect(badPull.exitCode).toBe(1);
    expect(badPull.stderr.join('\n')).toContain('解密失败');
    expect(await pathExists(path.join(dest2, '.env'))).toBe(false);
    // 解密在安装前完成：口令错误时不应留下半安装的环境
    expect(await pathExists(path.join(dest2, '.claude.json'))).toBe(false);

    delete process.env.AGENTDOCK_SYNC_PASSPHRASE;
    const noPass = await runCli(['sync', 'push', target, '--root', src, '--with-env', '--apply']);
    expect(noPass.exitCode).toBe(1);
    expect(noPass.stderr.join('\n')).toContain('AGENTDOCK_SYNC_PASSPHRASE');
  });

  it('zip 目标 push/pull 往返', async () => {
    const src = await makeHome('ad-sync-src-');
    const dest = await tempDir('ad-sync-dest-');
    const zipPath = path.join(await tempDir('ad-sync-zip-'), 'bundle.zip');

    const push = await runCli(['sync', 'push', zipPath, '--root', src, '--apply']);
    expect(push.exitCode).toBe(0);
    expect(await pathExists(zipPath)).toBe(true);

    const pull = await runCli(['sync', 'pull', zipPath, '--root', dest, '--apply']);
    expect(pull.exitCode).toBe(0);
    expect(await fs.readFile(path.join(dest, SKILL_REL), 'utf8')).toBe('# demo skill v1');
  });

  it('status 报告 localOnly/remoteOnly 并支持 --json', async () => {
    const src = await makeHome('ad-sync-src-');
    const target = path.join(await tempDir('ad-sync-target-'), 'bundle');
    await runCli(['sync', 'push', target, '--root', src, '--apply']);

    await write(src, path.join('.claude', 'skills', 'demo2', 'SKILL.md'), '# second skill');
    const status = await runCli(['sync', 'status', target, '--root', src, '--json']);
    expect(status.exitCode).toBe(0);
    const envelope = JSON.parse(status.stdout[0]) as {
      success: boolean;
      data: { localOnly: string[]; remoteOnly: string[] };
    };
    expect(envelope.success).toBe(true);
    expect(envelope.data.localOnly.some((id) => id.includes('demo2'))).toBe(true);
    expect(envelope.data.remoteOnly).toHaveLength(0);
  });

  it('缺少参数时返回用法错误', async () => {
    const result = await runCli(['sync']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.join('\n')).toContain('sync');
  });

  it('sync --help 打印用法并退出 0', async () => {
    const result = await runCli(['sync', '--help']);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toHaveLength(0);
    expect(result.stdout.join('\n')).toContain('sync');
  });
});
