import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import { pathExists } from '../src/utils/fs';

const TOKEN = 'ghp_abcdefghijABCDEFGHIJ0123456789abcdxyz0';

async function write(root: string, rel: string, content: string): Promise<void> {
  const abs = path.join(root, rel);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

async function makeHome(prefix: string): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await write(root, '.claude.json', JSON.stringify({
    mcpServers: {
      github: { command: 'npx', args: ['-y', 'srv'], env: { GITHUB_TOKEN: TOKEN } },
    },
    numStartups: 12,
    projects: { '/work/demo': { allowedTools: [] } },
  }, null, 2));
  await write(root, path.join('.claude', 'settings.json'), JSON.stringify({
    model: 'model-a',
    modelPicker: 'picker-a',
    env: { ANTHROPIC_AUTH_TOKEN: TOKEN },
    theme: 'dark',
    hooks: {},
  }, null, 2));
  return root;
}

function lastJson(result: { stdout: string[] }): any {
  return JSON.parse(result.stdout[result.stdout.length - 1]);
}

async function snapshotId(root: string): Promise<string> {
  const list = await runCli(['snapshot', 'list', '--root', root, '--json']);
  expect(list.exitCode).toBe(0);
  return lastJson(list).data.snapshots[0].id;
}

describe('cli snapshot', () => {
  it('默认明文采集关键配置文件并写入索引', async () => {
    const root = await makeHome('ad-snap-');

    process.env.AGENTDOCK_LANG = 'zh-CN';
    const res = await runCli(['snapshot', '--root', root]);
    delete process.env.AGENTDOCK_LANG;
    expect(res.exitCode).toBe(0);
    expect(res.stdout.join('\n')).toContain('快照包含可直接读取的真实密钥');
    expect(res.stdout.join('\n')).toContain('--redact');

    const id = await snapshotId(root);
    const metaPath = path.join(root, '.agentdock', 'snapshots', id, 'snapshot.json');
    expect(await pathExists(metaPath)).toBe(true);
    const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
    expect(meta.files.map((file: { relPath: string }) => file.relPath).sort())
      .toEqual(['.claude.json', '.claude/settings.json']);
    expect(meta.counts.mcpCount).toBe(1);
    expect(meta.redacted).toBe(false);

    const stored = await fs.readFile(path.join(root, '.agentdock', 'snapshots', id, 'files', '.claude.json'), 'utf8');
    expect(stored).toContain(TOKEN);
  });

  it('--redact 保存时对令牌打码', async () => {
    const root = await makeHome('ad-snap-redact-');

    const res = await runCli(['snapshot', '--root', root, '--redact']);
    expect(res.exitCode).toBe(0);

    const id = await snapshotId(root);
    const stored = await fs.readFile(path.join(root, '.agentdock', 'snapshots', id, 'files', '.claude.json'), 'utf8');
    expect(stored).not.toContain(TOKEN);
    expect(stored).toContain('REDACTED');
  });

  it('没有配置文件时快照失败', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ad-snap-empty-'));

    const res = await runCli(['snapshot', '--root', root]);
    expect(res.exitCode).toBe(1);
    expect(res.stderr.join(' ')).toContain('SNAPSHOT_EMPTY');
  });
});

describe('cli diff --since-last', () => {
  it('输出新增/删除/修改三类差异并打码敏感值', async () => {
    const root = await makeHome('ad-diff-');
    await runCli(['snapshot', '--root', root]);

    const claudeJson = JSON.parse(await fs.readFile(path.join(root, '.claude.json'), 'utf8'));
    delete claudeJson.numStartups;
    claudeJson.theme = 'light';
    await write(root, '.claude.json', JSON.stringify(claudeJson, null, 2));

    const settings = JSON.parse(await fs.readFile(path.join(root, `.claude`, 'settings.json'), 'utf8'));
    settings.model = 'model-b';
    settings.env.ANTHROPIC_AUTH_TOKEN = `${TOKEN}-rotated`;
    await write(root, path.join('.claude', 'settings.json'), JSON.stringify(settings, null, 2));

    const res = await runCli(['diff', '--since-last', '--root', root, '--json', '--exit-code']);
    expect(res.exitCode).toBe(1);
    const data = lastJson(res).data;

    const removed = data.changes.find((item: any) => item.path === '.claude.json#numStartups');
    expect(removed.change).toBe('removed');
    const added = data.changes.find((item: any) => item.path === '.claude.json#theme');
    expect(added.change).toBe('added');
    const modified = data.changes.find((item: any) => item.path === '.claude/settings.json#model');
    expect(modified.change).toBe('modified');

    const tokenChange = data.changes.find((item: any) => item.path === '.claude/settings.json#env.ANTHROPIC_AUTH_TOKEN');
    expect(tokenChange.after).not.toContain(TOKEN);
    expect(tokenChange.after).toContain('****');
  });

  it('没有快照时以错误退出', async () => {
    const root = await makeHome('ad-diff-none-');
    const res = await runCli(['diff', '--since-last', '--root', root, '--json']);
    expect(res.exitCode).toBe(1);
    expect(lastJson(res).errors[0].code).toBe('SNAPSHOT_NOT_FOUND');
  });
});

describe('cli restore', () => {
  it('默认 dry-run，--apply 恢复并支持 --undo 回滚', async () => {
    const root = await makeHome('ad-restore-');
    await runCli(['snapshot', '--root', root]);
    const id = await snapshotId(root);

    const settingsPath = path.join(root, '.claude', 'settings.json');
    const originalSettings = await fs.readFile(settingsPath, 'utf8');
    process.env.AGENTDOCK_LANG = 'zh-CN';
    const unchangedPreview = await runCli(['restore', '--snapshot', id, '--root', root]);
    delete process.env.AGENTDOCK_LANG;
    expect(unchangedPreview.stdout.join('\n')).toContain('这只是预览，没有修改文件');
    expect(unchangedPreview.stdout.join('\n')).toContain('无需恢复');

    await write(root, path.join('.claude', 'settings.json'), JSON.stringify({ broken: true }));
    await fs.rm(path.join(root, '.claude.json'));

    const dryRun = await runCli(['restore', '--snapshot', id, '--root', root, '--json']);
    expect(dryRun.exitCode).toBe(0);
    expect(lastJson(dryRun).data.applied).toBe(false);
    expect(await fs.readFile(settingsPath, 'utf8')).toBe(JSON.stringify({ broken: true }));

    const applied = await runCli(['restore', '--snapshot', id, '--root', root, '--apply', '--json']);
    expect(applied.exitCode).toBe(0);
    const result = lastJson(applied).data;
    expect(result.applied).toBe(true);
    expect(result.backupSnapshotId).toBeTruthy();
    expect(await fs.readFile(settingsPath, 'utf8')).toBe(originalSettings);
    expect(await pathExists(path.join(root, '.claude.json'))).toBe(true);

    const undo = await runCli(['restore', '--undo', '--root', root, '--apply', '--json']);
    expect(undo.exitCode).toBe(0);
    expect(lastJson(undo).data.undo).toBe(true);
    expect(await fs.readFile(settingsPath, 'utf8')).toBe(JSON.stringify({ broken: true }));

    const secondUndo = await runCli(['restore', '--undo', '--root', root, '--json']);
    expect(secondUndo.exitCode).toBe(1);
    expect(lastJson(secondUndo).errors[0].code).toBe('RESTORE_NO_UNDO');
  });
});

describe('cli snapshot --if-changed', () => {
  it('无变化时跳过，有变化时创建新快照', async () => {
    const root = await makeHome('ad-ifchanged-');
    await runCli(['snapshot', '--root', root]);
    const first = await snapshotId(root);

    const skipped = await runCli(['snapshot', '--if-changed', '--root', root, '--json']);
    expect(skipped.exitCode).toBe(0);
    const skippedData = lastJson(skipped).data;
    expect(skippedData.created).toBe(false);
    expect(skippedData.snapshotId).toBe(first);

    let list = await runCli(['snapshot', 'list', '--root', root, '--json']);
    expect(lastJson(list).data.snapshots).toHaveLength(1);

    const settings = JSON.parse(await fs.readFile(path.join(root, '.claude', 'settings.json'), 'utf8'));
    settings.model = 'model-b';
    await write(root, path.join('.claude', 'settings.json'), JSON.stringify(settings, null, 2));

    const created = await runCli(['snapshot', '--if-changed', '--root', root, '--json']);
    expect(lastJson(created).data.created).toBe(true);

    list = await runCli(['snapshot', 'list', '--root', root, '--json']);
    expect(lastJson(list).data.snapshots).toHaveLength(2);
  });
});

describe('cli snapshot push/pull', () => {
  it('明文快照默认拒绝导出，脱敏后可分享并导入另一台机器', async () => {
    const source = await makeHome('ad-push-src-');
    await runCli(['snapshot', '--root', source]);
    const shared = await fs.mkdtemp(path.join(os.tmpdir(), 'ad-shared-'));

    const refused = await runCli(['snapshot', 'push', shared, '--root', source]);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.join(' ')).toContain('SNAPSHOT_NOT_REDACTED');

    const redacted = await runCli(['snapshot', '--redact', '--root', source, '--json']);
    const id = lastJson(redacted).data.id;

    const pushed = await runCli(['snapshot', 'push', shared, '--root', source, '--json']);
    expect(pushed.exitCode).toBe(0);
    expect(lastJson(pushed).data.redacted).toBe(true);
    expect(await pathExists(path.join(shared, '.agentdock-snapshots', id, 'snapshot.json'))).toBe(true);

    const target = await makeHome('ad-push-dst-');
    const pulled = await runCli(['snapshot', 'pull', shared, '--root', target, '--json']);
    expect(pulled.exitCode).toBe(0);
    expect(lastJson(pulled).data.imported).toEqual([id]);

    const list = await runCli(['snapshot', 'list', '--root', target, '--json']);
    expect(lastJson(list).data.snapshots.map((item: { id: string }) => item.id)).toContain(id);
  });
});

describe('cli history', () => {
  it('只与相同工具范围的上一份快照比较，避免 all 与单工具快照产生虚假大差异', async () => {
    const root = await makeHome('ad-history-scope-');
    await write(root, '.codex/config.toml', 'model = "gpt-test"\n');
    await runCli(['snapshot', '--agent', 'all', '--root', root]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await runCli(['snapshot', '--agent', 'codex', '--root', root]);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await write(root, '.claude.json', JSON.stringify({ ...JSON.parse(await fs.readFile(path.join(root, '.claude.json'), 'utf8')), theme: 'light' }));
    await runCli(['snapshot', '--agent', 'all', '--root', root]);

    const res = await runCli(['history', '--root', root, '--json']);
    const entries = lastJson(res).data.entries;
    expect(entries).toHaveLength(3);
    expect(entries[0].agent).toBe('all');
    expect(entries[0].changes).toEqual({ added: 1, removed: 0, modified: 0 });
    expect(entries[1].agent).toBe('codex');
    expect(entries[1].baseline).toBe(true);
    expect(entries[2].baseline).toBe(true);
  });

  it('按时间线输出每次快照相对上一份的变更摘要', async () => {
    const root = await makeHome('ad-history-');
    await runCli(['snapshot', '--root', root]);

    const claudeJson = JSON.parse(await fs.readFile(path.join(root, '.claude.json'), 'utf8'));
    delete claudeJson.numStartups;
    claudeJson.theme = 'light';
    await write(root, '.claude.json', JSON.stringify(claudeJson, null, 2));

    const settings = JSON.parse(await fs.readFile(path.join(root, '.claude', 'settings.json'), 'utf8'));
    settings.model = 'model-b';
    await write(root, path.join('.claude', 'settings.json'), JSON.stringify(settings, null, 2));

    await runCli(['snapshot', '--root', root]);

    const res = await runCli(['history', '--root', root, '--json']);
    expect(res.exitCode).toBe(0);
    const entries = lastJson(res).data.entries;
    expect(entries).toHaveLength(2);
    expect(entries[0].baseline).toBe(false);
    expect(entries[0].changes).toEqual({ added: 1, removed: 1, modified: 1 });
    expect(entries[0].highlights).toContain('.claude/settings.json#model');
    expect(entries[1].baseline).toBe(true);
  });

  it('无快照时输出空时间线', async () => {
    const root = await makeHome('ad-history-none-');
    process.env.AGENTDOCK_LANG = 'en';
    try {
      const json = await runCli(['history', '--root', root, '--json']);
      expect(lastJson(json).data.entries).toEqual([]);

      const human = await runCli(['history', '--root', root]);
      expect(human.stdout.join('\n')).toContain('No snapshots yet');
    } finally {
      delete process.env.AGENTDOCK_LANG;
    }
  });
});

describe('cli recover', () => {
  it('按完整度评分推荐并恢复最完整的快照', async () => {
    const root = await makeHome('ad-recover-');
    await runCli(['snapshot', '--root', root]);
    const goodId = await snapshotId(root);

    // 制造一份更残缺的配置并快照：键、env、MCP 都变少
    await write(root, '.claude.json', JSON.stringify({ theme: 'light' }, null, 2));
    await write(root, path.join('.claude', 'settings.json'), JSON.stringify({ theme: 'light' }, null, 2));
    await runCli(['snapshot', '--root', root]);

    const listed = await runCli(['recover', '--root', root, '--json']);
    const data = lastJson(listed).data;
    expect(data.candidates).toHaveLength(2);
    expect(data.recommended).toBe(goodId);
    expect(data.candidates[0].score).toBeGreaterThan(data.candidates[1].score);

    const settingsPath = path.join(root, '.claude', 'settings.json');
    const applied = await runCli(['recover', '--apply', '--root', root, '--json']);
    expect(applied.exitCode).toBe(0);
    expect(lastJson(applied).data.restored.applied).toBe(true);
    const restored = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    expect(restored.model).toBe('model-a');
    expect(restored.env.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN);

    const undo = await runCli(['recover', '--undo', '--apply', '--root', root, '--json']);
    expect(undo.exitCode).toBe(0);
    const afterUndo = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    expect(afterUndo.theme).toBe('light');
  });

  it('没有快照时返回空候选', async () => {
    const root = await makeHome('ad-recover-none-');
    const res = await runCli(['recover', '--root', root, '--json']);
    expect(res.exitCode).toBe(0);
    expect(lastJson(res).data.candidates).toEqual([]);
  });
});

describe('doctor team-baseline', () => {
  it('与指定团队基线比对：一致通过、漂移告警、关键项缺失失败', async () => {
    const root = await makeHome('ad-team-');
    await runCli(['snapshot', '--root', root, '--agent', 'claude']);
    const id = await snapshotId(root);

    const checkOf = (result: { stdout: string[] }) =>
      lastJson(result).data.checks.find((item: any) => item.id === 'team-baseline');

    const ok = await runCli(['doctor', '--agent', 'claude', '--root', root, '--baseline', id, '--json']);
    expect(checkOf(ok).status).toBe('pass');

    const settingsPath = path.join(root, '.claude', 'settings.json');
    const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    settings.model = 'model-b';
    await write(root, path.join('.claude', 'settings.json'), JSON.stringify(settings, null, 2));

    const drift = await runCli(['doctor', '--agent', 'claude', '--root', root, '--baseline', id, '--json']);
    expect(checkOf(drift).status).toBe('warn');

    delete settings.model;
    await write(root, path.join('.claude', 'settings.json'), JSON.stringify(settings, null, 2));
    const broken = await runCli(['doctor', '--agent', 'claude', '--root', root, '--baseline', id, '--json']);
    expect(checkOf(broken).status).toBe('fail');
  });
});

describe('doctor config-baseline', () => {
  it('顶层键大面积减少时判为失败', async () => {
    const root = await makeHome('ad-baseline-');
    await runCli(['snapshot', '--root', root, '--agent', 'claude']);
    await write(root, path.join('.claude', 'settings.json'), JSON.stringify({ theme: 'light' }));

    const res = await runCli(['doctor', '--agent', 'claude', '--root', root, '--json']);
    const data = lastJson(res).data;
    const check = data.checks.find((item: any) => item.id === 'config-baseline');
    expect(check.status).toBe('fail');
    expect(check.findings.some((finding: any) => finding.message.includes('关键配置项消失'))).toBe(true);
  });

  it('无快照时保持通过并提示建立基线', async () => {
    const root = await makeHome('ad-baseline-none-');

    const res = await runCli(['doctor', '--agent', 'claude', '--root', root, '--json']);
    const data = lastJson(res).data;
    const check = data.checks.find((item: any) => item.id === 'config-baseline');
    expect(check.status).toBe('pass');
    expect(check.detail).toContain('agentdock snapshot');
  });
});
