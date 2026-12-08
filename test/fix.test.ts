import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runFix } from '../src/core/fix';
import { runFixCommand } from '../src/commands/fix';

const tmpRoots: string[] = [];

async function makeTmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-fix-'));
  tmpRoots.push(dir);
  return dir;
}

async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, 'utf8');
}

/** mock npm / PyPI registry：@demo/mcp-a → 1.2.3，demo-py → 4.5.6，其余 404。 */
function mockFetchHappy() {
  return vi.fn(async (input: string | URL) => {
    const url = input.toString();
    // encodeURIComponent('@demo') = '%40demo'，'/' 保持为路径分隔符。
    if (url.includes('registry.npmjs.org') && url.includes('%40demo/mcp-a')) {
      return new Response(JSON.stringify({ version: '1.2.3' }), { status: 200 });
    }
    if (url.includes('pypi.org') && url.includes('demo-py')) {
      return new Response(JSON.stringify({ info: { version: '4.5.6' } }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  }) as unknown as typeof fetch;
}

function mockFetchOffline() {
  return vi.fn(async () => {
    throw new Error('network unreachable');
  }) as unknown as typeof fetch;
}

const claudeUnpinned = JSON.stringify({
  mcpServers: {
    a: { command: 'npx', args: ['-y', '@demo/mcp-a'] },
    b: { command: 'npx', args: ['-y', '@demo/mcp-a'] },
  },
}, null, 2);

const codexUnpinned = [
  '[mcp_servers.ctx]',
  'command = "npx"',
  'args = ["-y", "@demo/mcp-a"]',
].join('\n');

const piUnpinnedNpxUvx = JSON.stringify({
  mcpServers: {
    fs: { command: 'npx', args: ['-y', '@demo/mcp-a'] },
    py: { command: 'uvx', args: ['demo-py'] },
  },
}, null, 2);

const jsoncUnpinned = [
  '// 自动生成文件，注释必须保留',
  '{',
  '  "mcpServers": {',
  '    "a": { "command": "npx", "args": ["-y", "@demo/mcp-a"] }',
  '  }',
  '}',
].join('\n');

beforeEach(() => {
  vi.stubGlobal('fetch', mockFetchHappy());
});

afterEach(async () => {
  vi.unstubAllGlobals();
});

describe('fix core', () => {
  it('dry-run：解析并查版本但不写文件', async () => {
    const root = await makeTmp();
    const claudePath = path.join(root, '.claude.json');
    await writeFile(claudePath, claudeUnpinned);

    const plan = await runFix(root, 'all', false);

    const claudeItems = plan.items.filter((item) => item.agent === 'claude');
    expect(claudeItems).toHaveLength(2);
    expect(claudeItems[0].status).toBe('resolved');
    expect(claudeItems[0].pinnedSpec).toBe('@demo/mcp-a@1.2.3');
    // 未写入
    const after = await fs.readFile(claudePath, 'utf8');
    expect(after).toBe(claudeUnpinned);
  });

  it('apply：写入固定版本且同一 spec 的多个 server 全部替换', async () => {
    const root = await makeTmp();
    const claudePath = path.join(root, '.claude.json');
    await writeFile(claudePath, claudeUnpinned);
    await writeFile(path.join(root, '.codex', 'config.toml'), codexUnpinned);
    await writeFile(path.join(root, '.pi', 'agent', 'mcp.json'), piUnpinnedNpxUvx);

    const plan = await runFix(root, 'all', true);

    const applied = plan.items.filter((item) => item.status === 'applied');
    expect(applied.length).toBe(5);
    // TOML 中 spec 后跟 `"`，uvx 用 `==`
    const uvx = plan.items.find((item) => item.type === 'uvx');
    expect(uvx?.pinnedSpec).toBe('demo-py==4.5.6');

    const claudeAfter = await fs.readFile(claudePath, 'utf8');
    expect(claudeAfter).not.toContain('"@demo/mcp-a"');
    expect(claudeAfter.match(/@demo\/mcp-a@1\.2\.3/g)).toHaveLength(2);

    const codexAfter = await fs.readFile(path.join(root, '.codex', 'config.toml'), 'utf8');
    expect(codexAfter).toContain('"@demo/mcp-a@1.2.3"');

    const piAfter = await fs.readFile(path.join(root, '.pi', 'agent', 'mcp.json'), 'utf8');
    expect(piAfter).toContain('demo-py==4.5.6');
  });

  it('识别 cmd /c npx 包装调用并保留启动参数', async () => {
    const root = await makeTmp();
    const abs = path.join(root, '.claude.json');
    const content = JSON.stringify({
      mcpServers: {
        wrapped: { command: 'cmd', args: ['/c', 'npx', '-y', '@demo/mcp-a'] },
      },
    }, null, 2);
    await writeFile(abs, content);

    const plan = await runFix(root, 'claude', true);

    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].status).toBe('applied');
    expect(await fs.readFile(abs, 'utf8')).toContain('"@demo/mcp-a@1.2.3"');
  });

  it('apply：JSONC 注释保留且替换正确', async () => {
    const root = await makeTmp();
    const abs = path.join(root, '.copilot', 'config.json');
    await writeFile(abs, jsoncUnpinned);

    const plan = await runFix(root, 'all', true);

    const item = plan.items.find((entry) => entry.absPath === abs);
    expect(item?.status).toBe('applied');
    const after = await fs.readFile(abs, 'utf8');
    expect(after).toContain('// 自动生成文件，注释必须保留');
    expect(after).toContain('"@demo/mcp-a@1.2.3"');
  });

  it('网络失败：标记 offline 跳过且不写文件', async () => {
    vi.stubGlobal('fetch', mockFetchOffline());
    const root = await makeTmp();
    const abs = path.join(root, '.claude.json');
    await writeFile(abs, claudeUnpinned);

    const plan = await runFix(root, 'all', true);

    expect(plan.items.length).toBeGreaterThan(0);
    for (const item of plan.items) {
      expect(item.status).toBe('offline');
      expect(item.pinnedSpec).toBeUndefined();
    }
    expect(await fs.readFile(abs, 'utf8')).toBe(claudeUnpinned);
  });

  it('命中数与预期不符：标记 needs-manual 且不写文件', async () => {
    const root = await makeTmp();
    // JSONC 允许注释：spec 出现在注释里 → 原文 2 处，args 预期 1 处 → 拒绝自动替换
    const abs = path.join(root, '.copilot', 'config.json');
    await writeFile(abs, [
      '// 说明书里也提到了 @demo/mcp-a，不应误替换。',
      jsoncUnpinned.replace('// 自动生成文件，注释必须保留\n', ''),
    ].join('\n'));

    const plan = await runFix(root, 'all', true);

    expect(plan.items).toHaveLength(1);
    expect(plan.items[0].status).toBe('needs-manual');
    expect(plan.items[0].replacementCount).toBe(2);
  });

  it('已固定的 spec 不再收集', async () => {
    const root = await makeTmp();
    await writeFile(path.join(root, '.claude.json'), JSON.stringify({
      mcpServers: { a: { command: 'npx', args: ['-y', '@demo/mcp-a@1.0.0'] } },
    }, null, 2));

    const plan = await runFix(root, 'all', false);
    expect(plan.items).toHaveLength(0);
  });
});

describe('fix command', () => {
  it('无待修复项时提示环境已最新', async () => {
    const root = await makeTmp();
    const result = await runFixCommand({ root, agent: 'all' });
    expect(result.exitCode).toBe(0);
    expect(result.stdout[0]).toContain('未发现需要固定版本');
  });

  it('无可应用项时不创建空快照', async () => {
    const root = await makeTmp();
    const result = await runFixCommand({ root, agent: 'all', apply: true });
    expect(result.exitCode).toBe(0);
    expect(result.stdout[0]).toContain('未发现需要固定版本');
    await expect(fs.access(path.join(root, '.agentdock', 'snapshots'))).rejects.toThrow();
  });

  it('快照成功后才写入，并输出指定快照的回滚命令', async () => {
    const root = await makeTmp();
    const abs = path.join(root, '.claude.json');
    await writeFile(abs, claudeUnpinned);
    const result = await runFixCommand({ root, agent: 'all', apply: true });
    expect(result.exitCode).toBe(0);
    expect(await fs.readFile(abs, 'utf8')).toContain('@demo/mcp-a@1.2.3');
    expect(result.stdout.join('\\n')).toMatch(/agentdock restore --snapshot .+ --apply/);
    const snapshots = await fs.readdir(path.join(root, '.agentdock', 'snapshots'));
    expect(snapshots.some((name) => name !== 'index.json')).toBe(true);
  });

  it('json 输出包含 items', async () => {
    const root = await makeTmp();
    await writeFile(path.join(root, '.claude.json'), claudeUnpinned);
    const result = await runFixCommand({ root, agent: 'all', json: true });
    expect(result.exitCode).toBe(0);
    expect(result.stdout[0]).toContain('"items"');
    expect(result.stdout[0]).toContain('resolved');
  });
});
