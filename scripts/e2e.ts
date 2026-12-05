/**
 * 真机端到端冒烟（三平台 CI 使用）：
 * scan → pack --zip → verify（目录 + zip）→ doctor --package → keygen → sign
 * → verify 验签 → install（JSON/TOML 合并）→ 幂等重装。
 *
 * 全程使用隔离的临时 HOME，不触碰真实用户目录；依赖构建产物 dist/src/cli.js。
 * 运行：npm run e2e（需先 npm run build）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { printTargets, assertTempPath } from './e2e-guard';

const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'dist', 'src', 'cli.js');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdock-e2e-'));
const fakeHome = path.join(tempRoot, 'home');
const scanOut = path.join(tempRoot, 'scan');
const packageDir = path.join(tempRoot, 'package');
const packageZip = `${packageDir}.zip`;
const targetDir = path.join(tempRoot, 'target');

// 变量名不使用 $home / $HOME；HOME 仅作为被测进程的环境变量传入
printTargets({ tempRoot, fakeHome, scanOut, packageDir, targetDir });

const steps: string[] = [];

function fail(message: string): never {
  console.error(`\n[E2E FAIL] ${message}`);
  console.error(`临时目录保留以便排查：${tempRoot}`);
  process.exit(1);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    fail(message);
  }
}

function write(rel: string, content: string): void {
  assertTempPath(fakeHome, 'fakeHome');
  const full = path.join(fakeHome, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function run(args: string[], expectedExit = 0): ReturnType<typeof spawnSync> {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: 'utf8',
    // keygen 默认写到 ~/.agentdock：把 HOME / USERPROFILE 指到临时目录，
    // 避免污染真实用户目录，同时验证 home 路径展开。
    env: { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome },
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

  // ---------- 1. 构造一份最小的 Claude + Codex 用户环境 ----------
  write('.claude/settings.json', JSON.stringify({
    env: { ANTHROPIC_API_KEY: 'sk-ant-e2e-secret-value' },
    permissions: { allow: ['Bash'] },
  }, null, 2));
  write('.claude/CLAUDE.md', '# 团队记忆\n\n保持简洁。\n');
  write('.claude/skills/demo-skill/SKILL.md', '# Demo Skill\n\n用于 e2e。\n');
  write('.claude/skills/demo-skill/assets/data.txt', 'asset-payload\n');
  write('.claude/agents/reviewer.md', '# Reviewer\n\n只审代码。\n');
  write('.claude.json', JSON.stringify({
    theme: 'dark',
    mcpServers: { demo: { command: 'npx', args: ['-y', 'demo-mcp'] } },
  }, null, 2));
  write('.codex/config.toml', 'model = "gpt-5"\n\n[mcp_servers.demo]\ncommand = "npx"\nargs = ["-y", "demo-mcp"]\n');
  write('.codex/AGENTS.md', '# Codex 代理说明\n');
  steps.push('fixture');

  // ---------- 2. scan ----------
  const scan = jsonOf(run(['scan', '--agent', 'all', '--root', fakeHome, '--out', scanOut, '--json']));
  const manifestPath = path.join(scanOut, 'agentdock.scan.yml');
  assert(fs.existsSync(manifestPath), `scan 未生成 ${manifestPath}`);
  steps.push('scan');

  // ---------- 3. pack（目录 + zip） ----------
  const pack = jsonOf(run(['pack', '--from-scan', manifestPath, '--out', packageDir, '--zip', '--json']));
  assert(fs.existsSync(path.join(packageDir, 'agentdock.lock.json')), 'pack 未生成 agentdock.lock.json');
  assert(fs.existsSync(packageZip), `pack 未生成 ${packageZip}`);
  const metadata = readJson<{ formatVersion?: number }>(path.join(packageDir, 'package.json'));
  assert(metadata.formatVersion === 1, `package.json 的 formatVersion 应为 1，实际 ${String(metadata.formatVersion)}`);
  assert(String(pack.success) === 'true', 'pack 输出 success 应为 true');
  steps.push('pack');

  // lock 内路径必须是 posix（Windows 上也不能出现反斜杠）
  const lock = readJson<{ files: { path: string }[] }>(path.join(packageDir, 'agentdock.lock.json'));
  assert(lock.files.length > 0, 'lock 文件列表为空');
  assert(lock.files.every((file) => !file.path.includes('\\')), 'lock 中出现了反斜杠路径（应为 posix）');
  assert(lock.files.some((file) => file.path === 'payload/sources/.claude/settings.json'), 'lock 中缺少 payload/sources/.claude/settings.json');

  // 密钥必须已被占位符替换
  const packedSettings = fs.readFileSync(path.join(packageDir, 'payload', 'sources', '.claude', 'settings.json'), 'utf8');
  assert(!packedSettings.includes('sk-ant-e2e-secret-value'), '包内出现了未打码的密钥');
  assert(packedSettings.includes('{{AGENTDOCK_'), '包内未生成 AGENTDOCK 占位符');
  steps.push('mask');

  // ---------- 4. verify（目录 + zip，strict） ----------
  const verifyDir = jsonOf(run(['verify', packageDir, '--strict', '--json']));
  assert((verifyDir.data as { ok?: boolean }).ok === true, '目录包 verify 未通过');
  const verifyZip = jsonOf(run(['verify', packageZip, '--strict', '--json']));
  assert((verifyZip.data as { ok?: boolean }).ok === true, 'zip 包 verify 未通过');
  steps.push('verify');

  // ---------- 5. doctor --package ----------
  const doctor = jsonOf(run(['doctor', '--package', packageDir, '--json']));
  assert((doctor.data as { healthy?: boolean }).healthy === true, 'doctor --package 报告不健康（包内疑似泄露）');
  steps.push('doctor');

  // ---------- 6. keygen → sign → verify 验签 ----------
  run(['keygen', '--json']);
  const keyPath = path.join(fakeHome, '.agentdock', 'signing.key');
  assert(fs.existsSync(keyPath), `keygen 未写入默认路径 ${keyPath}`);
  run(['sign', packageDir, '--json']);
  const sigPath = `${path.resolve(packageDir)}.sig`;
  assert(fs.existsSync(sigPath), `sign 未生成 ${sigPath}`);
  const verifySigned = jsonOf(run(['verify', packageDir, '--json']));
  const signature = (verifySigned.data as { signature?: { present?: boolean; valid?: boolean } }).signature;
  assert(signature?.present === true && signature?.valid === true, '验签未通过（signature.present/valid 应为 true）');
  steps.push('sign');

  // ---------- 7. install（JSON 与 TOML 都必须合并而不是覆盖） ----------
  // 目标机已有配置：安装后既要保留目标配置，又要并入包内配置。
  fs.mkdirSync(path.join(targetDir, '.codex'), { recursive: true });
  fs.writeFileSync(
    path.join(targetDir, '.claude.json'),
    JSON.stringify({ theme: 'light', mcpServers: { existing: { command: 'keep-me' } } }, null, 2),
    'utf8',
  );
  fs.writeFileSync(path.join(targetDir, '.codex', 'config.toml'), 'model = "keep-me"\n', 'utf8');

  const install = jsonOf(run(['install', packageDir, targetDir, '--json']));
  assert((install.success as boolean) === true, 'install 未成功');

  const claudeJson = readJson<{
    theme?: string;
    mcpServers?: Record<string, unknown>;
  }>(path.join(targetDir, '.claude.json'));
  assert(claudeJson.theme === 'light', 'install 覆盖了 .claude.json 的其他顶层键（theme 应保留）');
  assert(Boolean(claudeJson.mcpServers?.existing), 'install 丢失了目标机已有的 mcpServers.existing');
  assert(Boolean(claudeJson.mcpServers?.demo), 'install 未并入包内 mcpServers.demo');

  const codexToml = parseToml(fs.readFileSync(path.join(targetDir, '.codex', 'config.toml'), 'utf8')) as {
    model?: string;
    mcp_servers?: Record<string, unknown>;
  };
  assert(codexToml.model === 'keep-me', 'install 覆盖了 Codex config.toml 的其他键（model 应保留）');
  assert(Boolean(codexToml.mcp_servers?.demo), 'install 未并入 Codex mcp_servers.demo');

  assert(fs.existsSync(path.join(targetDir, '.claude', 'CLAUDE.md')), 'install 未还原 .claude/CLAUDE.md');
  assert(fs.existsSync(path.join(targetDir, '.claude', 'skills', 'demo-skill', 'SKILL.md')), 'install 未还原 skill 目录');
  assert(fs.existsSync(path.join(targetDir, '.claude', 'agents', 'reviewer.md')), 'install 未还原 agent 文件');
  assert(fs.existsSync(path.join(packageDir, '.env.example')), '包内缺少 .env.example');
  steps.push('install');

  // ---------- 8. 幂等重装 ----------
  run(['install', packageDir, targetDir, '--json']);
  const reinstalled = fs.readFileSync(path.join(targetDir, '.claude.json'), 'utf8');
  assert(reinstalled.includes('demo') && reinstalled.includes('existing'), '幂等重装破坏了 .claude.json');
  steps.push('idempotent');

  console.log(`[E2E PASS] ${os.platform()}/${os.arch()} — ${steps.join(' → ')}`);
}

try {
  main();
  fs.rmSync(tempRoot, { recursive: true, force: true });
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
