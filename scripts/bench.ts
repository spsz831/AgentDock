#!/usr/bin/env node
/**
 * AgentDock 性能基准脚本。
 *
 * 用途：回归性能，避免每次优化都靠“临时探针 + 手动记录”。每次优化后跑一次，
 * 与上一版本的输出对照即可。
 *
 * 用法：
 *   npm run bench        # 在 dist 上跑（需要先 npm run build）
 *   npm run bench:dev    # 在 ts 上跑（不需要 build，慢）
 *
 * 输出：Markdown 表，方便粘贴到 PR / 提交说明。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BIN = path.resolve('dist/src/cli.js');
const TEMP = path.join(os.tmpdir(), 'ad-bench');
const SCAN_OUT = path.join(TEMP, 'scan-out');
const PKG_OUT = path.join(TEMP, 'pkg-out');

fs.rmSync(TEMP, { recursive: true, force: true });
fs.mkdirSync(TEMP, { recursive: true });

const AGENTDOCK_LANG = 'zh-CN';
const env = { ...process.env, AGENTDOCK_LANG };

function run(args: string[]): { ms: number; ok: boolean; out: string } {
  const start = process.hrtime.bigint();
  let ok = false;
  let out = '';
  try {
    out = execFileSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 }).toString('utf8');
    ok = true;
  } catch (e) {
    out = e instanceof Error ? e.message : String(e);
    ok = false;
  }
  const end = process.hrtime.bigint();
  return { ms: Number(end - start) / 1_000_000, ok, out };
}

function fmt(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`;
}

const results: { cmd: string; ms: number; ok: boolean }[] = [];
function bench(label: string, args: string[]): void {
  const r = run(args);
  results.push({ cmd: label, ms: r.ms, ok: r.ok });
  console.log(`${r.ok ? '✓' : '✗'}  ${label.padEnd(30)} ${fmt(r.ms).padStart(10)}  ${r.ok ? '' : r.out.slice(0, 120)}`);
}

// ---- 基线：启动 ----
bench(' --version', ['--version']);
bench(' --help', ['--help']);

// ---- 准备扫描产物（供后续命令复用） ----
const scanHome = path.join(os.homedir());
bench(' scan --agent all (cold)', ['scan', '--agent', 'all', '--root', scanHome, '--out', SCAN_OUT]);
// 增量索引热运行：配置未变时应显著快于冷扫描。
bench(' scan --agent all (warm)', ['scan', '--agent', 'all', '--root', scanHome, '--out', SCAN_OUT]);
// --no-cache 对照：强制全量扫描（应接近冷扫描）。
bench(' scan --agent all (--no-cache)', ['scan', '--agent', 'all', '--root', scanHome, '--out', SCAN_OUT, '--no-cache']);

const scanYml = path.join(SCAN_OUT, 'agentdock.scan.yml');
if (!fs.existsSync(scanYml)) {
  console.error('scan 失败，无法继续后续基准');
  process.exit(1);
}

// ---- 核心命令 ----
bench(' agents', ['agents']);
bench(' list', ['list', '--from-scan', scanYml]);
bench(' history', ['history']);
bench(' doctor --agent all', ['doctor', '--agent', 'all']);
bench(' report --agent all', ['report', '--agent', 'all', '--out', path.join(TEMP, 'report-out')]);

// ---- 打包链 ----
bench(' export --from-scan', ['export', '--from-scan', scanYml, '--out', PKG_OUT]);
bench(' pack --zip', ['pack', '--from-scan', scanYml, '--out', PKG_OUT, '--zip']);
bench(' verify --zip', ['verify', `${PKG_OUT}.zip`]);

// ---- 汇总 ----
console.log('');
console.log('| 命令 | 耗时 | 状态 |');
console.log('| --- | --- | --- |');
for (const r of results) {
  console.log(`| ${r.cmd} | ${fmt(r.ms)} | ${r.ok ? 'ok' : 'fail'} |`);
}

const failCount = results.filter((r) => !r.ok).length;
if (failCount) {
  console.error(`\n${failCount} 个基准项失败`);
  process.exit(1);
}
