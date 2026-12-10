/**
 * Phase C：真实配置样本金标准测试。
 *
 * 对 test/fixtures/golden 下的每个样本（模拟用户主目录 + expectations.json）
 * 执行完整闭环：scan → export（打码 / --env 回注两轮）→ install → 还原一致。
 * 固定四条 golden 契约：
 *  1. 类别计数与 expectations.counts 一致（scan 语义不被悄悄改变）；
 *  2. 打码导出的包不含任何样本真实令牌，.env.example 键集与 manifest.secrets 一致；
 *  3. 回注导出后安装到全新目标，还原结果与原物语义一致（JSON/TOML parse 后
 *     deep-equal，纯文本逐字节 equal）；
 *  4. 幂等：不覆盖重复安装成功。
 */
import { existsSync, readdirSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import YAML from 'yaml';
import { parse as parseToml } from 'smol-toml';
import { runCli } from '../src/cli';
import { findSecretLeaks } from '../src/scanners/sensitive';
import { stripJsonc } from '../src/utils/config-format';
import type { AgentDockManifestV3 } from '../src/manifest/types';

const GOLDEN_ROOT = path.join(__dirname, 'fixtures', 'golden');

interface GoldenExpectations {
  description: string;
  /** 期望的 domain 类别计数；未声明的类别按 0 断言。 */
  counts: Record<string, Record<string, number> | undefined>;
  /** 结构化（JSON/TOML）密钥的占位符 key → 真实值。 */
  secretValues: Record<string, string>;
  /** `.claude.json` 只聚合 mcpServers（已知限制）：还原对比仅比较这些顶层键。 */
  claudeJsonKeys?: string[];
  /** 声明 export 应被该错误码明确拒绝（如空环境）。 */
  exportShouldFail?: string;
}

interface SecretRecord {
  key: string;
  source: string;
  sample?: string;
}

async function walkFiles(dir: string, rel = ''): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [key, value] of await walkFiles(full, childRel)) {
        out.set(key, value);
      }
    } else {
      out.set(childRel, await fs.readFile(full, 'utf8'));
    }
  }
  return out;
}

/** 按扩展名做语义解析：JSON / JSONC / YAML / TOML parse 后比较，其余按纯文本比较。 */
function parseByRel(rel: string, content: string): unknown {
  const lower = rel.toLowerCase();
  if (lower.endsWith('.jsonc')) {
    return JSON.parse(stripJsonc(content));
  }
  if (lower.endsWith('.json')) {
    return JSON.parse(content);
  }
  if (lower.endsWith('.toml')) {
    return parseToml(content);
  }
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) {
    return YAML.parse(content);
  }
  return content;
}

/** maskSecret 的镜像实现，用于把 freetext 占位符 key 映射回样本原值。 */
function maskOf(value: string): string {
  if (value.length <= 4) {
    return '****';
  }
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

/** 从原物收集所有会被检测的令牌（JSON 字符串与自由文本一并覆盖）。 */
async function collectSourceTokens(home: string): Promise<string[]> {
  const set = new Set<string>();
  for (const content of (await walkFiles(home)).values()) {
    for (const leak of findSecretLeaks(content)) {
      set.add(leak);
    }
  }
  return [...set];
}

function countDomain(domain: Record<string, unknown[]> | undefined, expected: Record<string, number> | undefined): void {
  for (const category of ['mcp', 'skills', 'agents', 'plugins', 'hooks', 'memory', 'settings']) {
    expect(domain?.[category]?.length ?? 0, `${category} 计数`).toBe(expected?.[category] ?? 0);
  }
}

function tempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

const SAMPLES = existsSync(GOLDEN_ROOT)
  ? readdirSync(GOLDEN_ROOT)
      .filter((name) => name !== 'codebuddy-skills' && existsSync(path.join(GOLDEN_ROOT, name, 'expectations.json')))
      .sort()
  : [];

describe.each(SAMPLES)('golden sample: %s', (sampleName: string) => {
  it('scan → export → install 闭环还原一致且不泄露令牌', async () => {
    const sampleRoot = path.join(GOLDEN_ROOT, sampleName);
    const expectations = JSON.parse(
      await fs.readFile(path.join(sampleRoot, 'expectations.json'), 'utf8'),
    ) as GoldenExpectations;

    const fixtureHome = path.join(sampleRoot, 'home');
    const home = await tempDir(`ad-golden-${sampleName}-home-`);
    const scanDir = await tempDir(`ad-golden-${sampleName}-scan-`);
    const pkgMasked = await tempDir(`ad-golden-${sampleName}-pkgm-`);
    const pkgReal = await tempDir(`ad-golden-${sampleName}-pkgr-`);
    const target = await tempDir(`ad-golden-${sampleName}-tgt-`);

    try {
      // 复制样本到临时目录，避免 scan/export 触碰 fixture 原件。
      await fs.cp(fixtureHome, home, { recursive: true });

      // ---- 1. scan：类别计数锁定 ----
      const scanResult = await runCli(['scan', '--agent', 'all', '--root', home, '--out', scanDir, '--json']);
      expect(scanResult.exitCode).toBe(0, scanResult.stderr.join('\n'));
      const manifestPath = path.join(scanDir, 'agentdock.scan.yml');
      const manifest = YAML.parse(await fs.readFile(manifestPath, 'utf8')) as AgentDockManifestV3;
      for (const [agentId, expected] of Object.entries(expectations.counts)) {
        countDomain(manifest.agents[agentId] as never, expected);
      }

      // token 池 = 结构化密钥值（对象级检测，仅凭字段名命中）+ 自由文本检测。
      // 两者缺一不可：SERENA_SESSION_TOKEN 这类无令牌形态的值只有字段名能识别。
      const sourceTokens = [...new Set([
        ...Object.values(expectations.secretValues),
        ...await collectSourceTokens(home),
      ])];
      if (!expectations.exportShouldFail && Object.keys(expectations.secretValues).length > 0) {
        expect(sourceTokens.length, '样本应包含可检测令牌，否则 golden 失去意义').toBeGreaterThan(0);
      }

      // ---- 2. export（打码）：密钥安全契约 ----
      // 空环境等拒绝场景用 plain 模式断言 stderr 错误码（--json 时错误在 stdout）。
      if (expectations.exportShouldFail) {
        const failExport = await runCli(['export', '--from-scan', manifestPath, '--out', pkgMasked]);
        expect(failExport.exitCode).toBe(1);
        expect(failExport.stderr.join('\n')).toContain(expectations.exportShouldFail);
        return; // 空环境样本到此为止
      }
      const exportResult = await runCli(['export', '--from-scan', manifestPath, '--out', pkgMasked, '--json']);
      expect(exportResult.exitCode).toBe(0, exportResult.stderr.join('\n'));

      const pkgFiles = await walkFiles(pkgMasked);
      const pkgDump = [...pkgFiles.values()].join('\n');
      for (const token of sourceTokens) {
        expect(pkgDump.includes(token), `打码包泄露了 ${maskOf(token)}`).toBe(false);
      }

      const resolved = JSON.parse(
        await fs.readFile(path.join(pkgMasked, 'manifest.resolved.json'), 'utf8'),
      ) as { secrets: SecretRecord[] };
      const envExample = await fs.readFile(path.join(pkgMasked, '.env.example'), 'utf8');
      const definedKeys = envExample
        .split(/\r?\n/)
        .filter((line) => /^[A-Z0-9_]+=/.test(line))
        .map((line) => line.split('=')[0]);
      expect([...definedKeys].sort()).toEqual([...resolved.secrets.map((s) => s.key)].sort());

      // ---- 3. export（回注）→ install：还原一致契约 ----
      // freetext 占位符 key 由内容 hash 生成，无法预先写死；用 masked sample
      // 把 key 映射回样本原值，动态构造 --env 文件。
      const envLines = Object.entries(expectations.secretValues)
        .map(([key, value]) => `${key}=${value}`);
      for (const secret of resolved.secrets) {
        if (secret.source !== 'freetext') {
          continue;
        }
        const real = sourceTokens.find((token) => maskOf(token) === secret.sample);
        expect(real, `freetext 占位符 ${secret.key} 找不到对应原值`).toBeTruthy();
        envLines.push(`${secret.key}=${real}`);
      }
      const envPath = path.join(scanDir, 'golden.env');
      await fs.writeFile(envPath, `${envLines.join('\n')}\n`, 'utf8');

      const reexport = await runCli(['export', '--from-scan', manifestPath, '--out', pkgReal, '--env', envPath, '--json']);
      expect(reexport.exitCode).toBe(0, reexport.stderr.join('\n'));

      const install = await runCli(['install', pkgReal, target, '--json']);
      expect(install.exitCode).toBe(0, install.stderr.join('\n'));

      // 还原后的文件集合与原物一致
      // `.agentdock/` 是 AgentDock 自身的状态目录（扫描索引 / 快照），
      // 不属于用户 AI 配置，install 不应还原它，因此对比时忽略。
      const ignoreOwnState = (rel: string): boolean => !rel.startsWith('.agentdock/');
      const homeFiles = await walkFiles(home);
      const targetFiles = await walkFiles(target);
      expect([...targetFiles.keys()].filter(ignoreOwnState).sort(), '还原文件集合')
        .toEqual([...homeFiles.keys()].filter(ignoreOwnState).sort());

      // 每个文件语义一致（JSON/TOML parse 后 deep-equal，纯文本逐字节）
      for (const [rel, targetContent] of targetFiles) {
        const expected = parseByRel(rel, homeFiles.get(rel) as string);
        const actual = parseByRel(rel, targetContent);
        if (rel === '.claude.json' && expectations.claudeJsonKeys) {
          // 已知限制：MCP 聚合 payload 只含 mcpServers，其余顶层键不还原。
          const expectedObj = expected as Record<string, unknown>;
          const actualObj = actual as Record<string, unknown>;
          for (const key of expectations.claudeJsonKeys) {
            expect(actualObj[key], `${rel} 的 ${key}`).toEqual(expectedObj[key]);
          }
        } else {
          expect(actual, `${rel} 还原不一致`).toEqual(expected);
        }
      }

      // ---- 4. 幂等：不覆盖重复安装 ----
      const reinstall = await runCli(['install', pkgReal, target, '--json']);
      expect(reinstall.exitCode).toBe(0, reinstall.stderr.join('\n'));
      const again = await walkFiles(target);
      expect([...again.keys()].sort()).toEqual([...targetFiles.keys()].sort());
    } finally {
      for (const dir of [home, scanDir, pkgMasked, pkgReal, target]) {
        await fs.rm(dir, { recursive: true, force: true });
      }
    }
  });
});
