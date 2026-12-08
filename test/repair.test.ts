import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runRepairCommand, type RepairInteraction } from '../src/commands/repair';
import { stdin, stdout } from 'node:process';

const roots: string[] = [];

function quietInteraction(isInteractive: boolean, answer = true): RepairInteraction {
  return { isInteractive, ask: async () => answer };
}

async function makeRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-repair-'));
  roots.push(root);
  return root;
}

async function writeFile(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf8');
}

const unpinned = JSON.stringify({
  mcpServers: { demo: { command: 'npx', args: ['-y', '@demo/mcp-a'] } },
}, null, 2);

function fetchVersion() {
  return vi.fn(async () => new Response(JSON.stringify({ version: '1.2.3' }), { status: 200 })) as unknown as typeof fetch;
}

beforeEach(() => vi.stubGlobal('fetch', fetchVersion()));
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

describe('repair command', () => {
  it('默认预览并保留原配置', async () => {
    const root = await makeRoot();
    const config = path.join(root, '.claude.json');
    await writeFile(config, unpinned);

    const result = await runRepairCommand({ root, agent: 'claude' }, quietInteraction(false));

    expect(result.exitCode).toBe(1);
    expect(result.stdout.join('\n')).toContain('@demo/mcp-a → @demo/mcp-a@1.2.3');
    expect(result.stdout.join('\n')).toContain('需处理（等待确认）：');
    expect(result.stdout.join('\n')).not.toContain('MCP 使用 npx');
    expect(result.stdout.join('\n')).toContain('目前没有修改任何文件');
    expect(await fs.readFile(config, 'utf8')).toBe(unpinned);
  });

  it('TTY 用户确认后应用并先创建快照', async () => {
    const root = await makeRoot();
    const config = path.join(root, '.claude.json');
    await writeFile(config, unpinned);
    const ask = vi.fn(async () => true);

    const originalWrite = stdout.write.bind(stdout);
    const write = vi.spyOn(stdout, 'write').mockImplementation((chunk: any, ...args: any[]) => {
      if (typeof chunk === 'string' && chunk.includes('要现在自动处理')) return true;
      return originalWrite(chunk, ...args);
    });
    const result = await runRepairCommand({ root, agent: 'claude' }, { isInteractive: true, ask });
    write.mockRestore();

    expect(result.exitCode).toBe(1);
    expect(await fs.readFile(config, 'utf8')).toContain('@demo/mcp-a@1.2.3');
    expect(result.stdout.join('\n')).toContain('已处理：');
    expect(result.stdout.join('\n')).toContain('自动处理成功');
    expect(result.stdout.join('\n')).not.toContain('MCP 使用 npx');
    expect(result.stdout.join('\n')).toContain('已完成自动处理');
    expect(ask).toHaveBeenCalledOnce();
  });

  it('TTY 用户拒绝时不写入且不创建快照', async () => {
    const root = await makeRoot();
    const config = path.join(root, '.claude.json');
    await writeFile(config, unpinned);
    const ask = vi.fn(async () => false);

    const originalWrite = stdout.write.bind(stdout);
    const write = vi.spyOn(stdout, 'write').mockImplementation((chunk: any, ...args: any[]) => {
      if (typeof chunk === 'string' && chunk.includes('要现在自动处理')) return true;
      return originalWrite(chunk, ...args);
    });
    const result = await runRepairCommand({ root, agent: 'claude' }, { isInteractive: true, ask });
    write.mockRestore();

    expect(result.exitCode).toBe(1);
    expect(await fs.readFile(config, 'utf8')).toBe(unpinned);
    expect(result.stdout.join('\n')).toContain('目前没有修改任何文件');
    await expect(fs.access(path.join(root, '.agentdock', 'snapshots'))).rejects.toThrow();
  });

  it('JSON 模式即使是 TTY 也不询问', async () => {
    const root = await makeRoot();
    const ask = vi.fn(async () => true);
    await writeFile(path.join(root, '.claude.json'), unpinned);

    const result = await runRepairCommand({ root, agent: 'claude', json: true }, { isInteractive: true, ask });

    expect(result.stdout[0]).toContain('repair');
    expect(ask).not.toHaveBeenCalled();
  });

  it('供应链 finding 只保留无法自动修复的项目', async () => {
    const root = await makeRoot();
    await writeFile(path.join(root, '.claude.json'), JSON.stringify({
      mcpServers: {
        fixedByRepair: { command: 'npx', args: ['-y', '@demo/mcp-a'] },
      },
    }, null, 2));
    await writeFile(path.join(root, '.claude', 'hooks', 'pre-tool.sh'), 'npx -y other-package\\n');

    const result = await runRepairCommand({ root, agent: 'claude', json: true });
    const data = JSON.parse(result.stdout[0]).data;

    expect(data.autoFixes).toHaveLength(1);
    expect(data.manual.supplyChainChecks).toHaveLength(1);
    expect(data.manual.supplyChainChecks[0].findings).toHaveLength(1);
    expect(data.manual.supplyChainChecks[0].findings[0].message).toContain('hook 脚本');
  });

  it('显式 apply 时不询问', async () => {
    const root = await makeRoot();
    const ask = vi.fn(async () => true);
    await writeFile(path.join(root, '.claude.json'), unpinned);

    const result = await runRepairCommand({ root, agent: 'claude', apply: true, json: true }, { isInteractive: true, ask });

    expect(result.exitCode).toBe(1);
    expect(ask).not.toHaveBeenCalled();
  });

  it('apply 写前快照，写入后复诊断', async () => {
    const root = await makeRoot();
    const config = path.join(root, '.claude.json');
    await writeFile(config, unpinned);

    const result = await runRepairCommand({ root, agent: 'claude', apply: true, json: true });

    expect(result.exitCode).toBe(1);
    const envelope = JSON.parse(result.stdout[0]);
    expect(envelope.command).toBe('repair');
    expect(envelope.data.snapshotId).toBeTruthy();
    expect(envelope.data.after).toBeTruthy();
    expect(envelope.data.autoFixes[0].status).toBe('applied');
    expect(await fs.readFile(config, 'utf8')).toContain('@demo/mcp-a@1.2.3');
    expect(envelope.data.rollbackCommand).toContain(`--snapshot ${envelope.data.snapshotId}`);
  });

  it('没有可修复项时不创建快照', async () => {
    const root = await makeRoot();
    const result = await runRepairCommand({ root, agent: 'claude', apply: true });

    expect(result.exitCode).toBe(1);
    await expect(fs.access(path.join(root, '.agentdock', 'snapshots'))).rejects.toThrow();
    expect(result.stdout.join('\n')).toContain('可忽略：');
  });

  it('离线供应链项目列为手工处理且不创建快照', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const root = await makeRoot();
    await writeFile(path.join(root, '.claude.json'), unpinned);

    const result = await runRepairCommand({ root, agent: 'claude', apply: true });

    expect(result.exitCode).toBe(1);
    expect(result.stdout.join('\n')).toContain('无法查询版本');
    await expect(fs.access(path.join(root, '.agentdock', 'snapshots'))).rejects.toThrow();
  });

  it('hook 中的 npx 文本风险不会误报为自动修复', async () => {
    const root = await makeRoot();
    await writeFile(path.join(root, '.claude', 'hooks', 'pre-tool.sh'), 'npx -y hook-tool\\n');

    const result = await runRepairCommand({ root, agent: 'claude', json: true });

    const data = JSON.parse(result.stdout[0]).data;
    expect(data.autoFixes).toHaveLength(0);
    expect(data.manual.supplyChainChecks.some((check: { id: string }) => check.id === 'supply-chain')).toBe(true);
  });
});
