/**
 * 真机同步端到端（三平台 CI 使用）：
 * 双机隔离 HOME（机器 A / 机器 B）+ 共享目录 bundle（模拟内网 Git clone 目录）：
 *   A push（dry-run → --apply）→ B pull（dry-run → --apply）→ 还原一致性断言
 *   → 双向改动：push 冲突 → --overwrite；pull 冲突保本地 → --overwrite → undo 回滚
 *   → status 对账 → --with-env 加密往返（正确口令 + 错误口令不留半安装状态）。
 *
 * 全程使用隔离的临时 HOME，不触碰真实用户目录；依赖构建产物 dist/src/cli.js。
 * 运行：npm run e2e:sync（需先 npm run build）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { printTargets, assertTempPath } from './e2e-guard';

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'dist', 'src', 'cli.js');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdock-e2e-sync-'));
const homeA = path.join(tempRoot, 'home-a');
const homeB = path.join(tempRoot, 'home-b');
const homeB2 = path.join(tempRoot, 'home-b2');
const shared = path.join(tempRoot, 'shared-bundle');

// 变量名不使用 $home / $HOME；HOME 仅作为被测进程的环境变量传入
printTargets({ tempRoot, homeA, homeB, homeB2, shared });

const SKILL_REL = '.claude/skills/demo-skill/SKILL.md';
const SKILL_V1 = '# Demo Skill v1\n';
const SKILL_B_LOCAL = '# B 本地改动\n';
const SKILL_A_V2 = '# A 远端 v2\n';
const REAL_TOKEN = 'sync-e2e-token-value';

const steps: string[] = [];

function fail(message: string): never {
  console.error(`\n[E2E SYNC FAIL] ${message}`);
  console.error(`临时目录保留以便排查：${tempRoot}`);
  process.exit(1);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    fail(message);
  }
}

function writeIn(home: string, rel: string, content: string): void {
  assertTempPath(home, 'HOME');
  const full = path.join(home, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function readIn(home: string, rel: string): string {
  return fs.readFileSync(path.join(home, ...rel.split('/')), 'utf8');
}

function run(
  args: string[],
  home: string,
  expectedExit = 0,
  extraEnv: Record<string, string> = {},
): ReturnType<typeof spawnSync> {
  assertTempPath(home, 'HOME');
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    // HOME / USERPROFILE 指到对应"机器"的隔离目录，验证 home 路径展开且不污染真实目录。
    env: { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv },
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (result.status !== expectedExit) {
    console.error(output);
    fail(`命令退出码 ${String(result.status)}（期望 ${expectedExit}）：agentdock ${args.join(' ')}`);
  }
  return result;
}

function jsonOf(result: ReturnType<typeof spawnSync>): Record<string, unknown> {
  const stdout = result.stdout ?? '';
  const line = stdout
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item.startsWith('{'))
    .pop();
  assert(line, `命令未输出 JSON：${stdout}`);
  return JSON.parse(line) as Record<string, unknown>;
}

function readJson<T = Record<string, unknown>>(filePath: string): T {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function main(): void {
  assert(fs.existsSync(cliPath), `未找到构建产物 ${cliPath}，请先运行 npm run build`);

  // ---------- 1. 机器 A：构造 Claude + Codex 用户环境（含密钥） ----------
  writeIn(homeA, '.claude/settings.json', JSON.stringify({
    env: { ANTHROPIC_API_KEY: 'sk-ant-sync-e2e-secret' },
    permissions: { allow: ['Bash'] },
  }, null, 2));
  writeIn(homeA, '.claude/CLAUDE.md', '# 团队记忆\n\n保持简洁。\n');
  writeIn(homeA, SKILL_REL, SKILL_V1);
  writeIn(homeA, '.claude/skills/demo-skill/assets/data.txt', 'asset-payload\n');
  writeIn(homeA, '.claude/agents/reviewer.md', '# Reviewer\n\n只审代码。\n');
  writeIn(homeA, '.claude.json', JSON.stringify({
    theme: 'dark',
    mcpServers: {
      demo: { command: 'npx', args: ['-y', 'demo-mcp'], env: { DEMO_TOKEN: REAL_TOKEN } },
    },
  }, null, 2));
  writeIn(homeA, '.codex/config.toml', 'model = "gpt-5"\n\n[mcp_servers.demo]\ncommand = "npx"\nargs = ["-y", "demo-mcp"]\n');
  writeIn(homeA, '.codex/AGENTS.md', '# Codex 代理说明\n');
  steps.push('fixture');

  // ---------- 2. A push：dry-run 不落盘，--apply 写入共享 bundle ----------
  const dryPush = jsonOf(run(['sync', 'push', shared, '--root', homeA, '--json'], homeA));
  assert(String(dryPush.success) === 'true', 'push dry-run 应成功');
  assert(fs.existsSync(shared) === false, 'push dry-run 不应创建共享目录');

  const push = jsonOf(run(['sync', 'push', shared, '--root', homeA, '--apply', '--json'], homeA));
  assert(String(push.success) === 'true', 'push --apply 应成功');
  assert(fs.existsSync(path.join(shared, 'manifest.resolved.json')), '共享 bundle 缺少 manifest.resolved.json');
  steps.push('push');

  // ---------- 3. B pull：dry-run 不落盘，--apply 还原 ----------
  const dryPull = jsonOf(run(['sync', 'pull', shared, '--root', homeB, '--json'], homeB));
  assert(String(dryPull.success) === 'true', 'pull dry-run 应成功');
  assert(fs.existsSync(path.join(homeB, '.claude.json')) === false, 'pull dry-run 不应写入 homeB');

  const pull = jsonOf(run(['sync', 'pull', shared, '--root', homeB, '--apply', '--json'], homeB));
  assert(String(pull.success) === 'true', 'pull --apply 应成功');
  steps.push('pull');

  // ---------- 4. 还原一致性：文件集合齐全 + 内容语义一致 + 密钥保持占位符 ----------
  // .claude.json 只同步 mcpServers（走 .agentdock-mcp.json 通道），theme 等非 MCP 键不在同步范围
  const bClaude = readJson<{
    mcpServers?: Record<string, { command?: string; env?: Record<string, string> }>;
  }>(path.join(homeB, '.claude.json'));
  assert(Boolean(bClaude.mcpServers?.demo), '还原后缺少 mcpServers.demo');
  assert(bClaude.mcpServers?.demo?.command === 'npx', '还原后 mcpServers.demo.command 应为 npx');
  const bToken = bClaude.mcpServers?.demo?.env?.DEMO_TOKEN;
  assert(typeof bToken === 'string' && bToken.startsWith('{{AGENTDOCK_'), 'mcp env 密钥应保持占位符形式');
  assert(bToken !== REAL_TOKEN, '还原后不得出现真实密钥值');

  const bSettings = readJson<{
    env?: Record<string, string>;
    permissions?: { allow?: string[] };
  }>(path.join(homeB, '.claude', 'settings.json'));
  const bApiKey = bSettings.env?.ANTHROPIC_API_KEY ?? '';
  assert(bApiKey.startsWith('{{AGENTDOCK_') && bApiKey !== 'sk-ant-sync-e2e-secret', 'settings.json 密钥应保持占位符');
  assert(bSettings.permissions?.allow?.includes('Bash') === true, '还原后 permissions.allow 缺少 Bash');

  assert(readIn(homeB, '.claude/CLAUDE.md') === readIn(homeA, '.claude/CLAUDE.md'), 'CLAUDE.md 内容不一致');
  assert(readIn(homeB, SKILL_REL) === SKILL_V1, 'SKILL.md 内容不一致');
  assert(readIn(homeB, '.claude/skills/demo-skill/assets/data.txt') === 'asset-payload\n', 'skill 资源文件不一致');
  assert(readIn(homeB, '.claude/agents/reviewer.md') === readIn(homeA, '.claude/agents/reviewer.md'), 'agent 文件不一致');
  assert(readIn(homeB, '.codex/AGENTS.md') === readIn(homeA, '.codex/AGENTS.md'), 'Codex AGENTS.md 内容不一致');

  const bToml = parseToml(readIn(homeB, '.codex/config.toml')) as {
    model?: string;
    mcp_servers?: Record<string, { command?: string }>;
  };
  assert(bToml.model === 'gpt-5', 'Codex config.toml 的 model 未还原');
  assert(bToml.mcp_servers?.demo?.command === 'npx', 'Codex mcp_servers.demo 未还原');
  steps.push('restore');

  // ---------- 5. status 对账：两端条目一致 ----------
  const status = jsonOf(run(['sync', 'status', shared, '--root', homeB, '--json'], homeB));
  const statusData = (status.data ?? {}) as { localOnly?: string[]; remoteOnly?: string[] };
  assert((statusData.remoteOnly ?? []).length === 0, 'status 不应出现 remoteOnly 条目');
  assert((statusData.localOnly ?? []).length === 0, 'status 不应出现 localOnly 条目');
  steps.push('status');

  // ---------- 6. 双向改动：push 冲突 → overwrite；pull 冲突保本地 → overwrite → undo ----------
  writeIn(homeB, SKILL_REL, SKILL_B_LOCAL);
  writeIn(homeA, SKILL_REL, SKILL_A_V2);

  const conflictPush = jsonOf(run(['sync', 'push', shared, '--root', homeA, '--apply', '--json'], homeA));
  const pushData = (conflictPush.data ?? {}) as { conflicts?: string[] };
  assert(
    (pushData.conflicts ?? []).some((p) => p.includes('demo-skill/SKILL.md')),
    `push 应报告 SKILL.md 冲突，实际 ${(JSON.stringify(pushData.conflicts))}`,
  );
  const sharedSkill = path.join(shared, 'payload', 'sources', '.claude', 'skills', 'demo-skill', 'SKILL.md');
  assert(fs.readFileSync(sharedSkill, 'utf8') === SKILL_V1, 'push 冲突时共享 bundle 应保留旧版本');

  run(['sync', 'push', shared, '--root', homeA, '--apply', '--overwrite', '--json'], homeA);
  assert(fs.readFileSync(sharedSkill, 'utf8') === SKILL_A_V2, 'push --overwrite 后共享 bundle 应为新版本');

  run(['sync', 'pull', shared, '--root', homeB, '--apply', '--json'], homeB);
  assert(readIn(homeB, SKILL_REL) === SKILL_B_LOCAL, 'pull 冲突应保留 B 的本地修改');

  run(['sync', 'pull', shared, '--root', homeB, '--apply', '--overwrite', '--json'], homeB);
  assert(readIn(homeB, SKILL_REL) === SKILL_A_V2, 'pull --overwrite 后 B 应拿到远端新版本');

  run(['sync', '--undo', '--root', homeB, '--json'], homeB);
  assert(readIn(homeB, SKILL_REL) === SKILL_B_LOCAL, 'undo 应回滚到 B 的本地修改');
  steps.push('conflict-undo');

  // ---------- 7. --with-env 加密往返；错误口令不留半安装状态 ----------
  const envContent = 'E2E_SYNC_SECRET=sync-env-real-value\nOTHER=1\n';
  writeIn(homeA, '.env', envContent);

  const passEnv = { AGENTDOCK_SYNC_PASSPHRASE: 'correct-horse' };
  run(['sync', 'push', shared, '--root', homeA, '--with-env', '--apply', '--json'], homeA, 0, passEnv);
  const encPath = path.join(shared, '.env.agentdock.enc');
  assert(fs.existsSync(encPath), 'push --with-env 未生成 .env.agentdock.enc');
  assert(!fs.readFileSync(encPath).includes('sync-env-real-value'), '加密 env 中不得出现明文');
  assert(fs.existsSync(path.join(shared, '.env')) === false, '共享 bundle 中不得出现明文 .env');

  run(['sync', 'pull', shared, '--root', homeB, '--with-env', '--apply', '--json'], homeB, 0, passEnv);
  assert(readIn(homeB, '.env') === envContent, 'pull --with-env 后 .env 应与 A 完全一致');

  const badPull = run(
    ['sync', 'pull', shared, '--root', homeB2, '--with-env', '--apply', '--json'],
    homeB2,
    1,
    { AGENTDOCK_SYNC_PASSPHRASE: 'wrong-pass' },
  );
  const badOutput = `${badPull.stdout ?? ''}${badPull.stderr ?? ''}`;
  assert(badOutput.includes('解密失败'), '错误口令应报解密失败');
  assert(fs.existsSync(path.join(homeB2, '.claude.json')) === false, '口令错误不应留下半安装环境');
  steps.push('with-env');

  console.log(`[E2E SYNC PASS] ${os.platform()}/${os.arch()} — ${steps.join(' → ')}`);
}

try {
  main();
  fs.rmSync(tempRoot, { recursive: true, force: true });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
