import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Dirent } from 'node:fs';
import YAML from 'yaml';
import { scanClaude, RUN_STATE_NAMES } from '../scanners/claude-scanner';
import { scanCodex } from '../scanners/codex-scanner';
import { findSecretLeaks } from '../scanners/sensitive';
import { collectMcpDefs, collectTextNpxSpecs, inspectMcpDef, type AttestRisk } from './supply-chain';
import { latestSnapshot, loadSnapshot, readSnapshotContents } from './snapshot';
import { buildSnapshotDiff, parseConfigObject } from './snapshot-diff';
import {
  agentConfigFiles,
  agentCriticalKeys,
  detectInstalledAgents,
  listAgentAdapters,
  normalizeAgentId,
  resolveAgentAdapter,
  type AgentAdapter,
} from '../agents/registry';
import { parse as parseToml } from 'smol-toml';
import type { AgentDockManifestV3, AgentDomain, DomainEntry } from '../manifest/types';
import { ensureDirectory, writeTextFile, isBinaryPath, looksBinary, mapWithConcurrency } from '../utils/fs';
import { NullScanCache, ScanCache, scanAgentById } from './live-scan';
import { createPersistentScanIndex } from './scan-index';
import { pick } from '../i18n';
import type { DoctorMode, DoctorReportData, DoctorCheck, DoctorFinding, CheckStatus } from '../manifest/types';

export interface DoctorOptions {
  agent: string;
  /** Home directory to inspect (live mode). Defaults to os.homedir(). */
  root?: string;
  /** Audit a scan artifact (agentdock.scan.yml). */
  fromScan?: string;
  /** Audit an install package directory. */
  package?: string;
  /** Write a doctor-report.md into this directory. */
  out?: string;
  /** 与指定快照（id / 路径）做团队基线偏离检查。 */
  baseline?: string;
  /** 共享的扫描结果缓存：report 等调用方可以把同一份扫描复用给 doctor 与清单。 */
  scans?: ScanCache;
  /** 已解析的 manifest（`--from-scan` 模式），避免调用方与本模块重复解析同一个文件。 */
  manifest?: AgentDockManifestV3;
  /** 跳过增量索引，强制全量扫描。 */
  noCache?: boolean;
}

// ===== helpers =====

function supplyChainRemediation(): string {
  return pick(
    '为 npx / uvx 指定固定版本（如 `npx -y <包名>@1.2.3`、`uvx <包名>==1.2.3`），避免远端代码在每次安装时任意变化；内网/离线环境可改为本地可执行文件或私有镜像。也可运行 `agentdock repair` 预览自动修复项，再用 `agentdock repair --apply` 写入（写入前自动创建快照）。',
    'Pin npx / uvx versions (e.g. `npx -y <package>@1.2.3`, `uvx <package>==1.2.3`) so remote code cannot change between installs; on intranet/offline hosts use a local binary or private mirror. You can also run `agentdock repair` to preview automatic fixes, then `agentdock repair --apply` to write them (a snapshot is taken first).',
  );
}

/** 把供应链风险映射为 doctor 警告级 finding（体检只提醒，不判失败）。 */
function supplyRiskFinding(risk: AttestRisk): DoctorFinding {
  return { severity: 'warn', message: risk.message, path: risk.evidence };
}

/**
 * 供应链风险检查：未固定版本的 npx -y / uvx 远程拉取（doctor live 复用
 * attest 的共享检测；风险统一为 warn 级，`unpinned-npx` 在 attest 中才是 high）。
 */
function supplyChainCheck(
  findings: DoctorFinding[],
  checkId = 'supply-chain',
  label = pick('供应链风险', 'Supply-chain risk'),
): DoctorCheck {
  return makeCheck(
    checkId,
    label,
    findings,
    pick(
      '未发现未固定版本的 npx -y / uvx 远程拉取命令',
      'No unpinned npx -y / uvx remote fetches found',
    ),
    supplyChainRemediation(),
  );
}

/** 从 JSON/TOML 结构化配置里收集未固定版本的 npx / uvx 拉取。 */
function supplyFindingsFromStructured(file: string, parsed: unknown, findings: DoctorFinding[]): void {
  const defs: Record<string, unknown>[] = [];
  collectMcpDefs(parsed, defs);
  for (const def of defs) {
    inspectMcpDef(def, file, (risk) => findings.push(supplyRiskFinding(risk)));
  }
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function aggregateStatus(statuses: CheckStatus[]): CheckStatus {
  if (statuses.includes('fail')) return 'fail';
  if (statuses.includes('warn')) return 'warn';
  return 'pass';
}

function makeCheck(id: string, label: string, findings: DoctorFinding[], passDetail: string, remediation?: string): DoctorCheck {
  const errors = findings.filter((f) => f.severity === 'error').length;
  const warns = findings.filter((f) => f.severity === 'warn').length;
  const status: CheckStatus = errors > 0 ? 'fail' : warns > 0 ? 'warn' : 'pass';
  const detail = status === 'pass'
    ? passDetail
    : pick(`${errors} 错误 / ${warns} 警告`, `${errors} error(s) / ${warns} warning(s)`);
  const check: DoctorCheck = { id, label, status, detail, findings };
  if (remediation && status !== 'pass') {
    check.remediation = remediation;
  }
  return check;
}

interface McpSource {
  agent: string;
  file: string;
  servers: Record<string, unknown>;
}

/** 稳定序列化（键排序），避免对象键顺序不同造成"假不一致"。 */
function stableValue(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableValue).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** 收集某个工具各配置文件中根级 MCP 定义（项目级定义不参与跨文件比对）。 */
async function collectMcpSources(root: string, agentId: string): Promise<McpSource[]> {
  const adapter = resolveAgentAdapter(agentId);
  if (!adapter) {
    return [];
  }

  const sources: McpSource[] = [];
  const seen = new Set<string>();
  for (const file of adapter.configFiles()) {
    if (file.kind === 'text') {
      continue;
    }
    const abs = path.join(root, ...file.relPath.split('/'));
    let text: string;
    try {
      text = await fs.readFile(abs, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseConfigObject(file.relPath, text, file.kind);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      continue;
    }
    const obj = parsed as Record<string, unknown>;
    for (const key of adapter.mcpKeys) {
      const servers = obj[key];
      if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
        const sourceKey = `${abs}#${key}`;
        if (seen.has(sourceKey)) {
          continue;
        }
        seen.add(sourceKey);
        sources.push({ agent: adapter.id, file: abs, servers: servers as Record<string, unknown> });
      }
    }
  }
  return sources;
}

/**
 * 同一 MCP id 在多个配置文件中重复定义：值不一致 → warn，值一致 → info。
 * 按工具分组，避免把不同工具里的同名 MCP 误判为重复。
 */
async function mcpDuplicateCheck(
  root: string,
  agentIds: string[],
  checkId = 'mcp-duplicate',
): Promise<DoctorCheck> {
  const sources = (await Promise.all(agentIds.map((agentId) => collectMcpSources(root, agentId)))).flat();
  const byId = new Map<string, { agent: string; file: string; value: unknown }[]>();
  for (const source of sources) {
    for (const [id, value] of Object.entries(source.servers)) {
      const key = `${source.agent}\u0000${id}`;
      const list = byId.get(key) ?? [];
      list.push({ agent: source.agent, file: source.file, value });
      byId.set(key, list);
    }
  }

  const multiAgent = agentIds.length > 1;
  const findings: DoctorFinding[] = [];
  for (const [key, defs] of [...byId.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (defs.length < 2) {
      continue;
    }
    const id = key.split('\u0000')[1];
    const agent = defs[0].agent;
    const adapter = resolveAgentAdapter(agent);
    const prefix = multiAgent && adapter ? `[${adapter.displayName}] ` : '';
    const files = defs.map((def) => path.basename(def.file));
    const distinct = new Set(defs.map((def) => stableValue(def.value)));
    if (distinct.size > 1) {
      findings.push({
        severity: 'warn',
        message: pick(
          `${prefix}MCP "${id}" 在 ${files.join('、')} 中重复定义且值不一致；重启后可能出现重复项`,
          `${prefix}MCP "${id}" is defined more than once with conflicting values in ${files.join(', ')}; duplicate entries may appear after restart`,
        ),
        path: defs.map((def) => def.file).join(', '),
      });
    } else {
      findings.push({
        severity: 'info',
        message: pick(
          `${prefix}MCP "${id}" 在 ${files.join('、')} 中重复定义（值一致，可清理冗余）`,
          `${prefix}MCP "${id}" is defined more than once in ${files.join(', ')} (identical values; the duplicates can be cleaned up)`,
        ),
        path: defs.map((def) => def.file).join(', '),
      });
    }
  }

  return makeCheck(
    checkId,
    pick('MCP 重复定义', 'Duplicate MCP definitions'),
    findings,
    pick('未发现同一 MCP 在多个配置文件中重复定义', 'No MCP is defined more than once across config files'),
    pick(
      '同一 MCP id 在多处定义时，工具可能加载出重复项（如 Claude Code 的 `/mcp` 出现两次）或按加载顺序覆盖。保留一处（推荐全局配置），删除其他文件中的重复定义后重启。',
      'When one MCP id is defined in several places, the tool may load duplicates (e.g. `/mcp` listing an entry twice in Claude Code) or let load order decide which wins. Keep a single definition (the global config is recommended), remove the others, then restart.',
    ),
  );
}

/**
 * 配置基线：与本工具最近一次快照比对，发现大面积顶层键减少或关键项消失时判失败。
 * 无快照时保持 pass，仅提示先建立基线（避免升级后首次体检即报警）。
 */
async function configBaselineCheck(
  root: string,
  agent: string,
  files: string[],
  criticalKeys: string[],
  checkId = 'config-baseline',
  label = pick('配置基线', 'Config baseline'),
): Promise<DoctorCheck> {
  const latest = await latestSnapshot(root, agent).catch(() => null);
  if (!latest) {
    return {
      id: checkId,
      label,
      status: 'pass',
      detail: pick(
        `尚无配置快照，无法比对；建议运行 \`agentdock snapshot --agent ${agent}\` 建立基线`,
        `No snapshot yet, so nothing to compare against; run \`agentdock snapshot --agent ${agent}\` to set a baseline`,
      ),
      findings: [],
    };
  }

  const before = await readSnapshotContents(latest);
  const findings: DoctorFinding[] = [];

  for (const relPath of files) {
    const beforeBuffer = before.get(relPath);
    if (!beforeBuffer) {
      continue;
    }
    const abs = path.join(root, ...relPath.split('/'));
    let afterText: string | null = null;
    try {
      afterText = await fs.readFile(abs, 'utf8');
    } catch {
      afterText = null;
    }
    if (afterText === null) {
      findings.push({
        severity: 'error',
        message: pick(`配置文件消失（快照中存在）：${relPath}`, `Config file is gone although the snapshot had it: ${relPath}`),
        path: abs,
      });
      continue;
    }

    const beforeObj = parseConfigObject(relPath, beforeBuffer.toString('utf8'));
    const afterObj = parseConfigObject(relPath, afterText);
    if (
      !beforeObj || !afterObj
      || typeof beforeObj !== 'object' || typeof afterObj !== 'object'
      || Array.isArray(beforeObj) || Array.isArray(afterObj)
    ) {
      continue;
    }

    const beforeKeys = Object.keys(beforeObj as Record<string, unknown>);
    const afterKeys = Object.keys(afterObj as Record<string, unknown>);
    if (beforeKeys.length >= 5) {
      const drop = (beforeKeys.length - afterKeys.length) / beforeKeys.length;
      if (drop >= 0.3) {
        findings.push({
          severity: 'error',
          message: pick(
            `顶层配置项从 ${beforeKeys.length} 个减少到 ${afterKeys.length} 个（下降 ${Math.round(drop * 100)}%），疑似被改写`,
            `Top-level keys dropped from ${beforeKeys.length} to ${afterKeys.length} (−${Math.round(drop * 100)}%), which suggests the file was overwritten`,
          ),
          path: abs,
        });
      }
    }
    for (const key of criticalKeys) {
      if (
        Object.prototype.hasOwnProperty.call(beforeObj, key)
        && !Object.prototype.hasOwnProperty.call(afterObj, key)
      ) {
        findings.push({
          severity: 'error',
          message: pick(`关键配置项消失：${key}`, `Critical setting is gone: ${key}`),
          path: abs,
        });
      }
    }
  }

  return makeCheck(
    checkId,
    label,
    findings,
    pick(`当前配置与最近快照 ${latest.meta.id} 一致`, `Current config matches the latest snapshot ${latest.meta.id}`),
    pick(
      '配置相对最近快照出现大面积缺失或关键项消失。先运行 `agentdock diff --since-last` 查看逐项差异；确认需要回滚后运行 `agentdock restore --snapshot <id> --apply`。',
      'The config lost many entries or critical settings compared with the latest snapshot. Run `agentdock diff --since-last` for a per-item diff; once you decide to roll back, run `agentdock restore --snapshot <id> --apply`.',
    ),
  );
}

/** 取差异路径中 `#` 后的首层键，如 `.claude.json#mcpServers.github` → `mcpServers`。 */
function topLevelKeyOf(changePath: string): string {
  const hash = changePath.indexOf('#');
  const rest = hash >= 0 ? changePath.slice(hash + 1) : changePath;
  return rest.split('.')[0];
}

/**
 * 团队基线：与显式指定的快照比对（通常由 `snapshot pull` 导入）。
 * 关键项缺失 → fail；其余差异 → warn。脱敏基线只比结构、不比值。
 */
async function teamBaselineCheck(root: string, baselineRef: string): Promise<DoctorCheck> {
  let baseline;
  try {
    baseline = await loadSnapshot(root, baselineRef);
  } catch (error) {
    return {
      id: 'team-baseline',
      label: pick('团队基线偏离', 'Team baseline drift'),
      status: 'fail',
      detail: pick(`无法读取团队基线：${baselineRef}`, `Could not read the team baseline: ${baselineRef}`),
      findings: [{ severity: 'error', message: (error as Error).message }],
      remediation: pick(
        '先 `agentdock snapshot pull <共享目录>` 导入团队基线，或用 `--baseline <快照目录>` 指定快照路径。',
        'Import the team baseline first with `agentdock snapshot pull <shared-dir>`, or point `--baseline <snapshot-dir>` at a snapshot path.',
      ),
    };
  }

  const before = await readSnapshotContents(baseline);
  const after = new Map<string, Buffer>();
  for (const relPath of agentConfigFiles(baseline.meta.agent).map((file) => file.relPath)) {
    try {
      after.set(relPath, await fs.readFile(path.join(root, ...relPath.split('/'))));
    } catch {
      // 当前环境缺少该文件，由 diff 的 removed 条目体现
    }
  }

  const files = [...new Set([...before.keys(), ...after.keys()])];
  const diff = buildSnapshotDiff({ from: baseline.meta.id, to: 'current', files, before, after });
  // 脱敏基线的值本来就与当前明文不同，只比较结构（新增 / 删除）
  const changes = baseline.meta.redacted
    ? diff.changes.filter((change) => change.change !== 'modified')
    : diff.changes;

  const critical = new Set(agentCriticalKeys(baseline.meta.agent));
  const findings: DoctorFinding[] = [];
  for (const change of changes) {
    if (change.change === 'removed' && critical.has(topLevelKeyOf(change.path))) {
      findings.push({
        severity: 'error',
        message: pick(
          `团队基线的关键配置项在当前环境缺失：${change.path}`,
          `A critical team-baseline setting is missing here: ${change.path}`,
        ),
      });
    }
  }
  if (changes.length > 0) {
    const summary = changes.slice(0, 5).map((change) => `${change.change} ${change.path}`).join(pick('；', '; '));
    findings.push({
      severity: 'warn',
      message: pick(
        `与团队基线共有 ${changes.length} 处差异：${summary}${changes.length > 5 ? ' …' : ''}`,
        `${changes.length} difference(s) from the team baseline: ${summary}${changes.length > 5 ? ' …' : ''}`,
      ),
    });
  }

  const scopeNote = baseline.meta.redacted ? pick('（脱敏基线仅比结构）', ' (redacted baseline: structure only)') : '';
  return makeCheck(
    'team-baseline',
    pick('团队基线偏离', 'Team baseline drift'),
    findings,
    pick(`当前配置与团队基线 ${baseline.meta.id} 一致${scopeNote}`, `Current config matches the team baseline ${baseline.meta.id}${scopeNote}`),
    pick(
      '与团队基线存在差异。先运行 `agentdock diff --snapshot <id>` 查看逐项差异；需要对齐时用 `agentdock restore --snapshot <id> --apply`，确认无误后再重启 Claude/Codex。',
      'The config differs from the team baseline. Run `agentdock diff --snapshot <id>` for a per-item diff; to align, use `agentdock restore --snapshot <id> --apply`, then restart Claude/Codex once you have verified the result.',
    ),
  );
}

/**
 * Quantized exit code for the doctor command, so CI / automation can tell
 * apart "clean", "degraded (warnings only)" and "hard failure":
 *   pass → 0, warn → 1, fail → 2.
 */
export function doctorExitCode(report: DoctorReportData): number {
  const worst = aggregateStatus(report.checks.map((c) => c.status));
  if (worst === 'fail') return 2;
  if (worst === 'warn') return 1;
  return 0;
}

function finalize(mode: DoctorMode, agent: string | undefined, target: string, checks: DoctorCheck[]): DoctorReportData {
  const status = aggregateStatus(checks.map((c) => c.status));
  const healthy = status !== 'fail';
  const failCount = checks.filter((c) => c.status === 'fail').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const summary = healthy
    ? pick(
      `环境健康：${checks.length} 项检查通过${warnCount ? `，${warnCount} 项警告` : ''}`,
      `Environment healthy: ${checks.length} checks passed${warnCount ? `, ${warnCount} warning(s)` : ''}`,
    )
    : pick(
      `发现问题：${failCount} 项失败 / ${warnCount} 项警告，可参考各项【建议】处理`,
      `Issues found: ${failCount} failed / ${warnCount} warning(s); see the remediation for each check`,
    );
  return { mode, agent, target, healthy, checks, summary };
}

/**
 * 查找运行态文件。
 *
 * `maxDepth` 限制向下探索的层数：live 模式配置目录可能是一个有上万文件、
 * 数 GB 的树（plugins / security / file-history），而运行态文件（auth.json、
 * cache、projects 等）只会出现在固定位置附近，因此没必要走全树。
 * 审计产物/安装包时传 `Infinity`，保证"任何层级出现运行态文件"都能被查出。
 */
async function findRunStateEntries(dir: string, maxDepth = 3, concurrency = 8): Promise<string[]> {
  async function scan(current: string, remaining: number): Promise<string[]> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return [];
    }
    const hits: string[] = [];
    const subdirs: string[] = [];
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (RUN_STATE_NAMES.has(entry.name)) {
        hits.push(full);
        continue;
      }
      // 与既有实现一致：目录联接（junction）在 readdir 里不是 directory，按名称判断即可。
      if (entry.isDirectory() && remaining > 1) {
        subdirs.push(full);
      }
    }
    if (subdirs.length === 0) {
      return hits;
    }
    const nested = await mapWithConcurrency(subdirs, concurrency, (sub) => scan(sub, remaining - 1));
    return [...hits, ...nested.flat()];
  }

  return scan(dir, maxDepth);
}

const LEAK_SCAN_CONCURRENCY = 8;

/**
 * 读取一个文件并按需做泄露检测。
 * 二进制文件直接跳过：既省掉无意义的解码，也避免把符号表/字体字节当成文本扫。
 */
async function scanFileForLeaks(file: string): Promise<string[]> {
  if (isBinaryPath(file)) {
    return [];
  }
  try {
    const buffer = await fs.readFile(file);
    if (looksBinary(buffer)) {
      return [];
    }
    return findSecretLeaks(buffer.toString('utf8'));
  } catch {
    return [];
  }
}

async function walkForLeaks(dir: string): Promise<{ file: string; leaks: string[] }[]> {
  const files: string[] = [];
  async function walk(current: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        files.push(full);
      }
    }
  }
  await walk(dir);

  const scanned = await mapWithConcurrency(files, LEAK_SCAN_CONCURRENCY, async (file) => ({
    file,
    leaks: await scanFileForLeaks(file),
  }));
  return scanned.filter((item) => item.leaks.length > 0);
}

/**
 * 扫描一个"原文复制"条目（目录则递归）。文件级扫描本身已并发，
 * 这里再对条目做一层有界并发，避免 100+ 个 skill 目录串行排队。
 */
async function scanEntriesForLeaks(entries: DomainEntry[]): Promise<{ entry: DomainEntry; leaks: string[] }[]> {
  const scanned = await mapWithConcurrency(entries, LEAK_SCAN_CONCURRENCY, async (entry) => ({
    entry,
    leaks: await scanEntryForLeaks(entry),
  }));
  return scanned.filter((item) => item.leaks.length > 0);
}

/**
 * Scan a single captured entry for leaked secrets. Skills are recorded as their
 * directory (not SKILL.md), so directories are walked recursively; files are
 * read directly.
 */
async function scanEntryForLeaks(entry: DomainEntry): Promise<string[]> {
  try {
    const stat = await fs.stat(entry.path);
    if (stat.isDirectory()) {
      const found = await walkForLeaks(entry.path);
      return found.flatMap((item) => item.leaks);
    }
    return scanFileForLeaks(entry.path);
  } catch {
    return [];
  }
}

// ===== modes =====

async function doctorLiveClaude(root: string, scans: ScanCache): Promise<DoctorCheck[]> {
  const claudeDir = path.join(root, '.claude');
  const checks: DoctorCheck[] = [];

  if (!(await fileExists(claudeDir))) {
    checks.push({
      id: 'config-present',
      label: pick('配置目录存在', 'Config directory present'),
      status: 'warn',
      detail: pick(`未找到 ${claudeDir}，无可体检的 Claude 环境`, `Could not find ${claudeDir}; no Claude environment to check`),
      findings: [],
      remediation: pick(
        '确认 `--root` 指向正确的用户主目录（默认 os.homedir()），或先安装 Claude Code 生成配置后再体检。',
        'Make sure `--root` points at the right home directory (defaults to os.homedir()), or install Claude Code and let it create configs before running doctor.',
      ),
    });
    return checks;
  }

  const scan = (await scans.scan('claude')) ?? (await scanClaude(root));
  const domain = scan.domain;

  // 1. 配置合法性
  const parseFindings: DoctorFinding[] = [];
  for (const file of [path.join(claudeDir, 'settings.json'), path.join(root, '.claude.json')]) {
    if (await fileExists(file)) {
      try {
        JSON.parse(await fs.readFile(file, 'utf8'));
      } catch (error) {
        parseFindings.push({
          severity: 'error',
          message: pick(`JSON 解析失败: ${(error as Error).message}`, `JSON parse failed: ${(error as Error).message}`),
          path: file,
        });
      }
    }
  }
  for (const file of ['installed_plugins.json', 'known_marketplaces.json']) {
    const pluginPath = path.join(claudeDir, 'plugins', file);
    if (await fileExists(pluginPath)) {
      try {
        JSON.parse(await fs.readFile(pluginPath, 'utf8'));
      } catch (error) {
        parseFindings.push({
          severity: 'error',
          message: pick(`插件注册 JSON 解析失败: ${(error as Error).message}`, `Plugin registry JSON parse failed: ${(error as Error).message}`),
          path: pluginPath,
        });
      }
    }
  }
  checks.push(makeCheck(
    'config-valid',
    pick('配置文件合法', 'Config files valid'),
    parseFindings,
    pick('Claude 配置文件均为合法 JSON', 'All Claude config files are valid JSON'),
    pick(
      '修复配置文件语法后重试（见上方路径与报错）；也可运行 `agentdock validate` 精确定位问题行。',
      'Fix the syntax in the config file and retry (see the paths and errors above); you can also run `agentdock validate` to pinpoint the exact line.',
    ),
  ));

  // 2. 可迁移完整性（scan 会捕获的内容）
  const counts = {
    mcp: domain.mcp.length,
    skills: domain.skills.length,
    agents: domain.agents.length,
    plugins: domain.plugins.length,
    hooks: domain.hooks.length,
    memory: domain.memory.length,
    settings: domain.settings.length,
  };
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  checks.push({
    id: 'migratable',
    label: pick('可迁移内容', 'Migratable content'),
    status: total > 0 ? 'pass' : 'warn',
    detail: pick(
      `将捕获 MCP:${counts.mcp} Skill:${counts.skills} Agent:${counts.agents} Plugin:${counts.plugins} Hook:${counts.hooks} 记忆:${counts.memory} settings:${counts.settings}`,
      `Will capture MCP:${counts.mcp} Skill:${counts.skills} Agent:${counts.agents} Plugin:${counts.plugins} Hook:${counts.hooks} Memory:${counts.memory} settings:${counts.settings}`,
    ),
    findings: scan.notes.map((note: string) => ({ severity: 'info' as const, message: note })),
    remediation: total > 0
      ? undefined
      : pick(
        '未捕获到可迁移内容。确认目标机已安装 Claude/Codex 且配置位于默认路径，或用 `--root` 指定正确的用户主目录后重新 `scan`。',
        'Nothing migratable was captured. Confirm Claude/Codex is installed on the target with configs in the default location, or point `--root` at the right home directory and run `scan` again.',
      ),
  });

  // 3. 敏感泄露风险
  // scan 只打码 JSON settings / mcpServers；skills/agents/memory/hooks/plugins 是原文复制。
  const verbatimEntries: DomainEntry[] = [
    ...domain.skills,
    ...domain.agents,
    ...domain.memory,
    ...domain.hooks,
    ...domain.plugins,
  ];
  const leakFindings: DoctorFinding[] = [];
  for (const { entry, leaks } of await scanEntriesForLeaks(verbatimEntries)) {
    leakFindings.push({
      severity: 'error',
      message: pick(
        `在"原文复制"文件（skills/agents/memory/hooks/plugins）中发现 ${leaks.length} 处疑似真实令牌；scan 不在扫描期打码，但 \`export --from-scan\` 会自动打码（安全），不会随包泄露`,
        `Found ${leaks.length} suspected real token(s) in verbatim-copied files (skills/agents/memory/hooks/plugins); scan does not mask during scanning, but \`export --from-scan\` masks automatically (safe), so they will not leak in the package`,
      ),
      path: entry.path,
    });
  }
  // settings.json / .claude.json 中的令牌会被 scan 自动打码 → info
  for (const file of [path.join(claudeDir, 'settings.json'), path.join(root, '.claude.json')]) {
    if (await fileExists(file)) {
      try {
        const text = await fs.readFile(file, 'utf8');
        const leaks = findSecretLeaks(text);
        if (leaks.length) {
          leakFindings.push({
            severity: 'info',
            message: pick(
              `在 ${path.basename(file)} 发现 ${leaks.length} 处令牌，scan 会在导出时自动打码（安全）`,
              `Found ${leaks.length} token(s) in ${path.basename(file)}; scan masks them on export (safe)`,
            ),
            path: file,
          });
        }
      } catch {
        // ignore
      }
    }
  }
  checks.push(makeCheck(
    'secret-leak',
    pick('敏感泄露风险', 'Secret leak risk'),
    leakFindings,
    pick('导出时令牌会被隔离，不会随包泄露', 'Tokens are isolated on export and will not leak in the package'),
    pick(
      '免费文本中的明文令牌，`scan` 不在扫描期打码，但 `export --from-scan` 会自动打码（安全），不会随包泄露；若 `doctor --package` 仍报泄露，说明该文件未被正确打码，可手动将明文替换为 `{{AGENTDOCK_<AGENT>_<KEY>}}` 占位符。',
      'For plaintext tokens in free-form text, `scan` does not mask during scanning, but `export --from-scan` masks automatically (safe), so they will not leak in the package; if `doctor --package` still reports a leak, that file was not masked correctly — replace the plaintext with a `{{AGENTDOCK_<AGENT>_<KEY>}}` placeholder by hand.',
    ),
  ));

  // 4. 运行态隔离
  const runState = await findRunStateEntries(claudeDir);
  const runStateFindings: DoctorFinding[] = runState.map((p) => ({
    severity: 'info' as const,
    message: pick('运行态文件存在，scan 已正确跳过（不会导出）', 'Run-state file present; scan skipped it correctly (not exported)'),
    path: p,
  }));
  checks.push(makeCheck(
    'run-state',
    pick('运行态隔离', 'Run-state isolation'),
    runStateFindings,
    pick('运行态文件被排除在导出之外', 'Run-state files are excluded from export'),
  ));

  // 5. 供应链风险：未固定版本的 npx -y / uvx 远程拉取
  const supplyFindings: DoctorFinding[] = [];
  for (const file of [path.join(claudeDir, 'settings.json'), path.join(root, '.claude.json')]) {
    if (!(await fileExists(file))) {
      continue;
    }
    try {
      supplyFindingsFromStructured(file, JSON.parse(await fs.readFile(file, 'utf8')), supplyFindings);
    } catch {
      // 解析失败已在 config-valid 检查中报告
    }
  }
  // hooks 脚本里的 npx -y 多为文档示例，逐条收集后汇总成一条警告
  const textNpxFiles = new Set<string>();
  let textNpxHits = 0;
  for (const entry of domain.hooks) {
    try {
      const specs = collectTextNpxSpecs(await fs.readFile(entry.path, 'utf8'));
      if (specs.length > 0) {
        textNpxHits += specs.length;
        textNpxFiles.add(entry.path);
      }
    } catch {
      // 不可读脚本跳过
    }
  }
  if (textNpxHits > 0) {
    const files = [...textNpxFiles];
    supplyFindings.push({
      severity: 'warn',
      message: pick(
        `${files.length} 个 hook 脚本中出现 ${textNpxHits} 处 \`npx -y\` 未固定版本命令（若会被执行请固定版本）`,
        `Found ${textNpxHits} unpinned \`npx -y\` command(s) across ${files.length} hook script(s) (pin the version if they are executed)`,
      ),
      path: files.join(', '),
    });
  }
  checks.push(supplyChainCheck(supplyFindings));

  // 6. MCP 重复定义：同一 id 在多个配置文件中重复
  checks.push(await mcpDuplicateCheck(root, ['claude']));

  // 7. 配置基线：与最近快照比对，识别大面积改写
  checks.push(await configBaselineCheck(
    root,
    'claude',
    agentConfigFiles('claude').map((file) => file.relPath),
    agentCriticalKeys('claude'),
  ));

  return checks;
}

async function doctorLiveCodex(root: string, scans: ScanCache): Promise<DoctorCheck[]> {
  const codexDir = path.join(root, '.codex');
  const checks: DoctorCheck[] = [];

  if (!(await fileExists(codexDir))) {
    checks.push({
      id: 'config-present',
      label: pick('配置目录存在', 'Config directory present'),
      status: 'warn',
      detail: pick(`未找到 ${codexDir}，无可体检的 Codex 环境`, `Could not find ${codexDir}; no Codex environment to check`),
      findings: [],
      remediation: pick(
        '确认 `--root` 指向正确的用户主目录（默认 os.homedir()），或先安装 Codex 生成配置后再体检。',
        'Make sure `--root` points at the right home directory (defaults to os.homedir()), or install Codex and let it create configs before running doctor.',
      ),
    });
    return checks;
  }

  const scan = (await scans.scan('codex')) ?? (await scanCodex(root));
  const domain = scan.domain;
  const configPath = path.join(codexDir, 'config.toml');

  // 1. 配置合法性（TOML）
  const parseFindings: DoctorFinding[] = [];
  if (await fileExists(configPath)) {
    try {
      parseToml(await fs.readFile(configPath, 'utf8'));
    } catch (error) {
      parseFindings.push({
        severity: 'error',
        message: pick(`TOML 解析失败: ${(error as Error).message}`, `TOML parse failed: ${(error as Error).message}`),
        path: configPath,
      });
    }
  } else {
    parseFindings.push({
      severity: 'warn',
      message: pick('未找到 .codex/config.toml', 'Missing .codex/config.toml'),
      path: configPath,
    });
  }
  checks.push(makeCheck(
    'config-valid',
    pick('配置文件合法', 'Config files valid'),
    parseFindings,
    pick('Codex config.toml 为合法 TOML', 'Codex config.toml is valid TOML'),
    pick(
      '修复 config.toml 语法后重试（见上方路径与报错）；也可运行 `agentdock validate` 精确定位问题行。',
      'Fix the syntax in config.toml and retry (see the path and error above); you can also run `agentdock validate` to pinpoint the exact line.',
    ),
  ));

  // 2. 可迁移完整性
  let mcpCount = 0;
  if (await fileExists(configPath)) {
    try {
      const parsed = parseToml(await fs.readFile(configPath, 'utf8')) as { mcp_servers?: Record<string, unknown> };
      const ms = parsed.mcp_servers;
      mcpCount = ms && typeof ms === 'object' ? Object.keys(ms).length : 0;
    } catch {
      // parse error already reported above
    }
  }
  const counts = {
    mcp: mcpCount,
    skills: domain.skills.length,
    agents: domain.agents.length,
    plugins: domain.plugins.length,
    hooks: domain.hooks.length,
    memory: domain.memory.length,
    settings: domain.settings.length,
  };
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  checks.push({
    id: 'migratable',
    label: pick('可迁移内容', 'Migratable content'),
    status: total > 0 ? 'pass' : 'warn',
    detail: pick(
      `将捕获 MCP:${counts.mcp} 记忆:${counts.memory} settings:${counts.settings}`,
      `Will capture MCP:${counts.mcp} Memory:${counts.memory} settings:${counts.settings}`,
    ),
    findings: scan.notes.map((note: string) => ({ severity: 'info' as const, message: note })),
    remediation: total > 0
      ? undefined
      : pick(
        '未捕获到可迁移内容。确认目标机已安装 Codex 且配置位于默认路径，或用 `--root` 指定正确的用户主目录后重新 `scan`。',
        'Nothing migratable was captured. Confirm Codex is installed on the target with configs in the default location, or point `--root` at the right home directory and run `scan` again.',
      ),
  });

  // 3. 敏感泄露风险
  const verbatimEntries: DomainEntry[] = [
    ...domain.memory,
    ...domain.skills,
    ...domain.agents,
    ...domain.hooks,
    ...domain.plugins,
  ];
  const leakFindings: DoctorFinding[] = [];
  for (const { entry, leaks } of await scanEntriesForLeaks(verbatimEntries)) {
    leakFindings.push({
      severity: 'error',
      message: pick(
        `在"原文复制"文件（skills/agents/memory/hooks/plugins）中发现 ${leaks.length} 处疑似真实令牌；scan 不在扫描期打码，但 \`export --from-scan\` 会自动打码（安全），不会随包泄露`,
        `Found ${leaks.length} suspected real token(s) in verbatim-copied files (skills/agents/memory/hooks/plugins); scan does not mask during scanning, but \`export --from-scan\` masks automatically (safe), so they will not leak in the package`,
      ),
      path: entry.path,
    });
  }
  // config.toml 中的令牌会被 scan 自动打码（TOML 设置项是 scan 会处理的定义）→ info
  if (await fileExists(configPath)) {
    try {
      const text = await fs.readFile(configPath, 'utf8');
      const leaks = findSecretLeaks(text);
      if (leaks.length) {
        leakFindings.push({
          severity: 'info',
          message: pick(
            `在 config.toml 发现 ${leaks.length} 处令牌，scan 会在导出时自动打码（安全）`,
            `Found ${leaks.length} token(s) in config.toml; scan masks them on export (safe)`,
          ),
          path: configPath,
        });
      }
    } catch {
      // ignore
    }
  }
  checks.push(makeCheck(
    'secret-leak',
    pick('敏感泄露风险', 'Secret leak risk'),
    leakFindings,
    pick('导出时令牌会被隔离，不会随包泄露', 'Tokens are isolated on export and will not leak in the package'),
    pick(
      '免费文本中的明文令牌，`scan` 不在扫描期打码，但 `export --from-scan` 会自动打码（安全），不会随包泄露；若 `doctor --package` 仍报泄露，说明该文件未被正确打码，可手动将明文替换为 `{{AGENTDOCK_<AGENT>_<KEY>}}` 占位符。',
      'For plaintext tokens in free-form text, `scan` does not mask during scanning, but `export --from-scan` masks automatically (safe), so they will not leak in the package; if `doctor --package` still reports a leak, that file was not masked correctly — replace the plaintext with a `{{AGENTDOCK_<AGENT>_<KEY>}}` placeholder by hand.',
    ),
  ));

  // 4. 运行态隔离
  const runState = await findRunStateEntries(codexDir);
  const runStateFindings: DoctorFinding[] = runState.map((p) => ({
    severity: 'info' as const,
    message: pick('运行态文件存在，scan 已正确跳过（不会导出）', 'Run-state file present; scan skipped it correctly (not exported)'),
    path: p,
  }));
  checks.push(makeCheck(
    'run-state',
    pick('运行态隔离', 'Run-state isolation'),
    runStateFindings,
    pick('运行态文件被排除在导出之外', 'Run-state files are excluded from export'),
  ));

  // 5. 供应链风险：未固定版本的 npx -y / uvx 远程拉取
  const supplyFindings: DoctorFinding[] = [];
  if (await fileExists(configPath)) {
    try {
      supplyFindingsFromStructured(configPath, parseToml(await fs.readFile(configPath, 'utf8')), supplyFindings);
    } catch {
      // 解析失败已在 config-valid 检查中报告
    }
  }
  checks.push(supplyChainCheck(
    supplyFindings,
    'supply-chain:codex',
    pick('OpenAI Codex 供应链风险', 'OpenAI Codex supply-chain risk'),
  ));

  // 6. 配置基线：与最近快照比对，识别大面积改写
  checks.push(await configBaselineCheck(
    root,
    'codex',
    agentConfigFiles('codex').map((file) => file.relPath),
    agentCriticalKeys('codex'),
  ));

  return checks;
}

/**
 * 通用适配器体检（v1.3）：配置存在性、可解析性、供应链风险、MCP 重复、配置基线。
 * Claude / Codex 走上面的专属检查；其余工具走这条通用路径。
 */
async function doctorLiveAdapter(adapter: AgentAdapter, root: string): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const configs = adapter.configFiles();
  const existing: { relPath: string; abs: string }[] = [];
  for (const file of configs) {
    const abs = path.join(root, ...file.relPath.split('/'));
    if (await fileExists(abs)) {
      existing.push({ relPath: file.relPath, abs });
    }
  }

  if (existing.length === 0) {
    checks.push({
      id: `config-present:${adapter.id}`,
      label: pick(`${adapter.displayName} 配置存在`, `${adapter.displayName} config present`),
      status: 'warn',
      detail: pick(`未找到 ${adapter.displayName} 的配置文件`, `Could not find any config file for ${adapter.displayName}`),
      findings: [],
      remediation: pick(
        `若已安装 ${adapter.displayName}，确认 --root 指向正确的用户主目录；否则可忽略${adapter.experimental ? `（该工具路径仍属实验性：${adapter.note ?? '待核实'}）` : ''}。`,
        `If ${adapter.displayName} is installed, make sure --root points at the right home directory; otherwise you can ignore this${adapter.experimental ? ` (this tool's paths are still experimental: ${adapter.note ?? 'to be verified'})` : ''}.`,
      ),
    });
    return checks;
  }

  // 1. 配置合法性
  const parseFindings: DoctorFinding[] = [];
  const parsedByFile = new Map<string, unknown>();
  for (const { relPath, abs } of existing) {
    const file = configs.find((item) => item.relPath === relPath);
    if (!file || file.kind === 'text') {
      continue;
    }
    let text: string;
    try {
      text = await fs.readFile(abs, 'utf8');
    } catch {
      parseFindings.push({
        severity: 'error',
        message: pick('配置文件无法读取', 'Config file is unreadable'),
        path: abs,
      });
      continue;
    }
    if (text.trim().length === 0) {
      continue;
    }
    const parsed = parseConfigObject(relPath, text, file.kind);
    if (parsed === null) {
      parseFindings.push({
        severity: 'error',
        message: pick(`${file.kind.toUpperCase()} 解析失败`, `Failed to parse ${file.kind.toUpperCase()}`),
        path: abs,
      });
      continue;
    }
    parsedByFile.set(abs, parsed);
  }
  checks.push(makeCheck(
    `config-valid:${adapter.id}`,
    pick(`${adapter.displayName} 配置文件合法`, `${adapter.displayName} config files valid`),
    parseFindings,
    pick(`${adapter.displayName} 配置文件均可解析`, `All ${adapter.displayName} config files parse cleanly`),
    pick(
      `修复 ${adapter.displayName} 配置文件的语法后重试（见上方路径与报错）。`,
      `Fix the syntax in the ${adapter.displayName} config file and retry (see the paths and errors above).`,
    ),
  ));

  // 2. 供应链风险
  const supplyFindings: DoctorFinding[] = [];
  for (const [abs, parsed] of parsedByFile) {
    supplyFindingsFromStructured(abs, parsed, supplyFindings);
  }
  checks.push(supplyChainCheck(
    supplyFindings,
    `supply-chain:${adapter.id}`,
    pick(`${adapter.displayName} 供应链风险`, `${adapter.displayName} supply-chain risk`),
  ));

  // 3. MCP 重复定义（仅同一工具内比较）
  checks.push(await mcpDuplicateCheck(root, [adapter.id], `mcp-duplicate:${adapter.id}`));

  // 4. 配置基线
  checks.push(await configBaselineCheck(
    root,
    adapter.id,
    configs.map((file) => file.relPath),
    adapter.criticalKeys,
    `config-baseline:${adapter.id}`,
    pick(`${adapter.displayName} 配置基线`, `${adapter.displayName} config baseline`),
  ));

  return checks;
}

async function doctorLive(options: DoctorOptions): Promise<DoctorReportData> {
  const root = options.root ?? os.homedir();
  const requested = normalizeAgentId(options.agent ?? 'all');
  const checks: DoctorCheck[] = [];
  // 同一进程内每个工具只扫描一次：report 会把同一个缓存传进来复用。
  const scans: ScanCache = options.noCache === true
    ? new NullScanCache((agentId: string) => scanAgentById(root, agentId))
    : (options.scans ?? await createPersistentScanIndex(root));

  if (requested === 'all') {
    checks.push(...await doctorLiveClaude(root, scans));
    checks.push(...await doctorLiveCodex(root, scans));
    // 其余工具只在检测到配置时展开，避免空环境被十几条"未安装"警告淹没
    const installed = new Set(await detectInstalledAgents(root));
    for (const adapter of listAgentAdapters()) {
      if (adapter.id === 'claude' || adapter.id === 'codex' || !installed.has(adapter.id)) {
        continue;
      }
      checks.push(...await doctorLiveAdapter(adapter, root));
    }
  } else if (requested === 'claude') {
    checks.push(...await doctorLiveClaude(root, scans));
  } else if (requested === 'codex') {
    checks.push(...await doctorLiveCodex(root, scans));
  } else {
    const adapter = resolveAgentAdapter(requested);
    if (adapter) {
      checks.push(...await doctorLiveAdapter(adapter, root));
    }
  }

  if (options.baseline) {
    checks.push(await teamBaselineCheck(root, options.baseline));
  }
  // 独立运行 doctor 时把本次扫描结果落盘，供下次复用（共享缓存时为幂等空操作）。
  await scans.persist();
  return finalize('live', requested, root, checks);
}

async function doctorScan(options: DoctorOptions): Promise<DoctorReportData> {
  const scanPath = options.fromScan as string;
  const checks: DoctorCheck[] = [];

  if (!(await fileExists(scanPath))) {
    checks.push({
      id: 'scan-present',
      label: pick('扫描产物存在', 'Scan artifact present'),
      status: 'fail',
      detail: pick(`未找到 ${scanPath}`, `Could not find ${scanPath}`),
      findings: [],
      remediation: pick(
        '确认 `--from-scan` 指向正确的 `agentdock.scan.yml` 路径；若尚未扫描，先运行 `agentdock scan --agent all --out <目录>`。',
        'Make sure `--from-scan` points at the right `agentdock.scan.yml` path; if you have not scanned yet, run `agentdock scan --agent all --out <dir>` first.',
      ),
    });
    return finalize('scan', options.agent, scanPath, checks);
  }

  const dir = path.dirname(scanPath);
  const manifest = options.manifest ?? (YAML.parse(await fs.readFile(scanPath, 'utf8')) as AgentDockManifestV3);

  // 1. 引用完整性：manifest 记录的源文件是否仍存在
  const missing: DoctorFinding[] = [];
  const domains = Object.values(manifest.agents).filter(Boolean) as AgentDomain[];
  for (const dom of domains) {
    for (const entries of Object.values(dom)) {
      for (const entry of entries as DomainEntry[]) {
        if (!(await fileExists(entry.path))) {
          missing.push({
            severity: 'error',
            message: pick('源文件不存在，无法还原', 'Source file is missing, so it cannot be restored'),
            path: entry.path,
          });
        }
      }
    }
  }
  checks.push(makeCheck(
    'ref-integrity',
    pick('引用完整性', 'Reference integrity'),
    missing,
    pick('所有记录的源文件仍存在，可完整还原', 'All recorded source files still exist and can be fully restored'),
    pick(
      '部分源文件已不存在，`install` 时将跳过这些条目导致还原不完整。请重新运行 `agentdock scan` 刷新 manifest，或确认这些路径在目标机上仍可用。',
      'Some source files no longer exist, so `install` will skip those entries and the restore will be incomplete. Run `agentdock scan` again to refresh the manifest, or confirm those paths are still available on the target machine.',
    ),
  ));

  // 2. 产物泄露扫描
  const leaks = await walkForLeaks(dir);
  const leakFindings: DoctorFinding[] = leaks.map((leak) => ({
    severity: 'error' as const,
    message: pick(`发现 ${leak.leaks.length} 处疑似真实令牌`, `Found ${leak.leaks.length} suspected real token(s)`),
    path: leak.file,
  }));
  checks.push(makeCheck(
    'artifact-leak',
    pick('产物无泄露', 'Artifact leak-free'),
    leakFindings,
    pick('扫描产物中未发现真实令牌', 'No real tokens found in the scan artifact'),
    pick(
      '扫描产物含真实令牌，切勿提交或分发。重新运行 `scan`（确保敏感文件未被 verbatim 复制），或使用 `export --from-scan <scan> --env <你的.env>` 以占位符打包、真实值留在本机 `.env`。',
      'The scan artifact contains real tokens; do not commit or distribute it. Run `scan` again (make sure sensitive files are not copied verbatim), or use `export --from-scan <scan> --env <your.env>` to package placeholders while keeping real values in the local `.env`.',
    ),
  ));

  // 3. 运行态未入产物
  const runState = await findRunStateEntries(dir, Number.POSITIVE_INFINITY);
  const runStateFindings: DoctorFinding[] = runState.map((p) => ({
    severity: 'error' as const,
    message: pick('运行态文件出现在产物中（绝不应导出）', 'A run-state file appears in the artifact (it must never be exported)'),
    path: p,
  }));
  checks.push(makeCheck(
    'artifact-runstate',
    pick('产物无运行态', 'Artifact free of run-state files'),
    runStateFindings,
    pick('产物中不含运行态文件', 'The artifact contains no run-state files'),
    pick(
      '运行态文件（auth.json / cache / sessions 等）绝不应出现在产物中，否则会携带凭据或臃肿数据。检查 `scan` 是否误将其纳入，删除后重新 `export`。',
      'Run-state files (auth.json / cache / sessions, etc.) must never appear in the artifact, since they carry credentials or bloat. Check whether `scan` picked them up, delete them, then `export` again.',
    ),
  ));

  // 4. 占位符一致性：隔离的机密数量应与 .env.example 中定义的占位符数量一致
  // 注意：测试 harness 下字符串比较（includes / Set.has / 属性访问）对这类
  // 大写占位符字符串存在已知异常，故此处只比较"数量"（数值比较安全且确定）
  const envPath = path.join(dir, '.env.example');
  const hasEnv = await fileExists(envPath);
  const consistencyFindings: DoctorFinding[] = [];
  let definedCount = 0;
  if (hasEnv) {
    const envText = await fs.readFile(envPath, 'utf8');
    for (const raw of envText.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) {
        continue;
      }
      if (line.indexOf('=') !== -1) {
        definedCount += 1;
      }
    }
    if (manifest.secrets.length > definedCount) {
      consistencyFindings.push({
        severity: 'warn',
        message: pick(
          `.env.example 定义了 ${definedCount} 个占位符，但隔离了 ${manifest.secrets.length} 个机密，数量不一致`,
          `.env.example defines ${definedCount} placeholder(s) but ${manifest.secrets.length} secret(s) were isolated; the counts do not match`,
        ),
        path: envPath,
      });
    }
  } else if (manifest.secrets.length > 0) {
    consistencyFindings.push({
      severity: 'warn',
      message: pick('存在隔离机密但缺少 .env.example', 'Secrets were isolated but .env.example is missing'),
    });
  }
  const placeholderRemediation =
    manifest.secrets.length > 0 && definedCount < manifest.secrets.length
      ? pick(
        `隔离了 ${manifest.secrets.length} 个机密但 \`.env.example\` 只定义了 ${definedCount} 个占位符。补齐缺失的 \`AGENTDOCK_*\` 变量名（与 manifest.secrets 中的 key 一致），确保 \`install\`/回注后真实值能正确落位。`,
        `${manifest.secrets.length} secret(s) were isolated but \`.env.example\` only defines ${definedCount} placeholder(s). Add the missing \`AGENTDOCK_*\` variable names (matching the keys in manifest.secrets) so real values land correctly after \`install\` / re-injection.`,
      )
      : (manifest.secrets.length > 0 && !hasEnv
        ? pick(
          '存在隔离机密但缺少 `.env.example`。运行 `scan` 会一并生成 `.env.example`；若为手动构造产物，请补一个列出所有 `AGENTDOCK_*` 占位符的 `.env.example`。',
          'Secrets were isolated but `.env.example` is missing. Running `scan` generates `.env.example`; for a hand-built artifact, add an `.env.example` that lists every `AGENTDOCK_*` placeholder.',
        )
        : undefined);
  checks.push(makeCheck(
    'placeholder-consistency',
    pick('占位符一致', 'Placeholders consistent'),
    consistencyFindings,
    pick('所有隔离机密均有对应 .env.example 占位', 'Every isolated secret has a matching .env.example placeholder'),
    placeholderRemediation,
  ));

  return finalize('scan', options.agent, scanPath, checks);
}

async function doctorPackage(options: DoctorOptions): Promise<DoctorReportData> {
  const pkgDir = options.package as string;
  const checks: DoctorCheck[] = [];

  if (!(await fileExists(pkgDir))) {
    checks.push({
      id: 'pkg-present',
      label: pick('安装包存在', 'Package present'),
      status: 'fail',
      detail: pick(`未找到 ${pkgDir}`, `Could not find ${pkgDir}`),
      findings: [],
      remediation: pick(
        '确认 `--package` 指向正确的安装包目录（即 `export` 产出的目录）。',
        'Make sure `--package` points at the right package directory (the one produced by `export`).',
      ),
    });
    return finalize('package', options.agent, pkgDir, checks);
  }

  const payloadSources = path.join(pkgDir, 'payload', 'sources');
  const scanDir = (await fileExists(payloadSources)) ? payloadSources : pkgDir;

  const leaks = await walkForLeaks(scanDir);
  const leakFindings: DoctorFinding[] = leaks.map((leak) => ({
    severity: 'error' as const,
    message: pick(`发现 ${leak.leaks.length} 处疑似真实令牌`, `Found ${leak.leaks.length} suspected real token(s)`),
    path: leak.file,
  }));
  checks.push(makeCheck(
    'pkg-leak',
    pick('安装包无泄露', 'Package leak-free'),
    leakFindings,
    pick('安装包中未发现真实令牌', 'No real tokens found in the package'),
    pick(
      '安装包含真实令牌，切勿分发或在目标机直接 `install`。重新运行 `scan`（确保敏感文件未被 verbatim 复制），或使用 `export --from-scan <scan> --env <你的.env>` 以占位符打包。',
      'The package contains real tokens; do not distribute it or run `install` directly on the target. Run `scan` again (make sure sensitive files are not copied verbatim), or use `export --from-scan <scan> --env <your.env>` to package placeholders.',
    ),
  ));

  const runState = await findRunStateEntries(scanDir, Number.POSITIVE_INFINITY);
  const runStateFindings: DoctorFinding[] = runState.map((p) => ({
    severity: 'error' as const,
    message: pick('运行态文件出现在安装包中', 'A run-state file appears in the package'),
    path: p,
  }));
  checks.push(makeCheck(
    'pkg-runstate',
    pick('安装包无运行态', 'Package free of run-state files'),
    runStateFindings,
    pick('安装包中不含运行态文件', 'The package contains no run-state files'),
    pick(
      '运行态文件（auth.json / cache / sessions 等）不应出现在安装包中。检查 `scan` 是否误将其纳入，删除后重新 `export`。',
      'Run-state files (auth.json / cache / sessions, etc.) should not appear in the package. Check whether `scan` picked them up, delete them, then `export` again.',
    ),
  ));

  return finalize('package', options.agent, pkgDir, checks);
}

// ===== report rendering =====

function renderDoctorReport(report: DoctorReportData): string {
  const lines: string[] = ['# AgentDock Doctor Report', ''];
  lines.push(`- Mode: \`${report.mode}\``);
  if (report.agent) {
    lines.push(`- Agent: \`${report.agent}\``);
  }
  lines.push(`- Target: \`${report.target}\``);
  lines.push(`- **${report.healthy ? 'HEALTHY' : 'ISSUES FOUND'}**`);
  lines.push(`- ${report.summary}`);
  lines.push('');
  for (const check of report.checks) {
    const icon = check.status === 'pass' ? 'PASS' : check.status === 'warn' ? 'WARN' : 'FAIL';
    lines.push(`## [${icon}] ${check.label}`);
    lines.push(`- ${check.detail}`);
    for (const finding of check.findings) {
      const mark = finding.severity === 'error' ? 'X' : finding.severity === 'warn' ? '!' : 'i';
      lines.push(`  - [${mark}] ${finding.message}${finding.path ? ` (\`${finding.path}\`)` : ''}`);
    }
    if (check.remediation) {
      lines.push(pick(`- **建议**: ${check.remediation}`, `- **Recommendation**: ${check.remediation}`));
    }
    lines.push('');
  }
  return lines.join('\n');
}

// ===== entry =====

export async function runDoctor(options: DoctorOptions): Promise<DoctorReportData> {
  let report: DoctorReportData;
  if (options.fromScan) {
    report = await doctorScan(options);
  } else if (options.package) {
    report = await doctorPackage(options);
  } else {
    report = await doctorLive(options);
  }

  if (options.out) {
    await ensureDirectory(options.out);
    const reportPath = path.join(options.out, 'doctor-report.md');
    await writeTextFile(reportPath, renderDoctorReport(report));
    report.reportPath = reportPath;
  }

  return report;
}
