import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { runDoctor } from './doctor';
import { NullScanCache, ScanCache, scanAgentById } from './live-scan';
import { createPersistentScanIndex } from './scan-index';
import { renderReportHtml } from './report-html';
import { AGENT_ADAPTERS } from '../agents/registry';
import { collectSkills } from '../scanners/skills';
import { ensureDirectory, pathExists, writeJsonFile, writeTextFile } from '../utils/fs';
import type {
  AgentDockManifestV3,
  AgentDomain,
  DoctorCheck,
  DoctorFinding,
  DoctorReportData,
  ReportData,
  ReportGrade,
  ReportInventory,
  ReportInventoryAgent,
  ReportProfile,
  ReportSharedSkills,
} from '../manifest/types';

export interface ReportOptions {
  agent: string;
  /** Home directory to inspect (live mode). Defaults to os.homedir(). */
  root?: string;
  /** Audit a scan artifact (agentdock.scan.yml). */
  fromScan?: string;
  /** Audit an install package directory. */
  package?: string;
  /** Write agentdock-report.html / agentdock-report.json into this directory. */
  out?: string;
  /** `default` = plain health report; `xinchuang` = add heuristic localization checks. */
  profile?: ReportProfile;
  /** 跳过增量索引，强制全量扫描。 */
  noCache?: boolean;
}

// ===== inventory =====

function countDomain(agent: string, domain: AgentDomain): ReportInventoryAgent {
  const mcp = domain.mcp.length;
  const skills = domain.skills.length;
  const agents = domain.agents.length;
  const plugins = domain.plugins.length;
  const hooks = domain.hooks.length;
  const memory = domain.memory.length;
  const settings = domain.settings.length;
  return {
    agent,
    mcp,
    skills,
    agents,
    plugins,
    hooks,
    memory,
    settings,
    total: mcp + skills + agents + plugins + hooks + memory + settings,
  };
}

function makeInventory(agents: ReportInventoryAgent[], secretsCount: number): ReportInventory {
  return {
    agents,
    totalEntries: agents.reduce((sum, item) => sum + item.total, 0),
    secretsCount,
  };
}

async function inventoryLive(agentFilter: string, root: string, scans: ScanCache): Promise<ReportInventory> {
  const agents: ReportInventoryAgent[] = [];
  let secretsCount = 0;

  const agentIds = agentFilter === 'all'
    ? AGENT_ADAPTERS.map((adapter) => adapter.id)
    : [agentFilter];

  for (const agentId of agentIds) {
    // 与 doctor 共享同一份扫描：report 不再为清单重复采集一次。
    const scan = await scans.scan(agentId);
    if (!scan) {
      continue;
    }
    const total = Object.values(scan.domain).reduce((sum, entries) => sum + entries.length, 0);
    // `all` 模式下跳过本机未安装 / 无定义的工具。
    if (agentFilter === 'all' && total === 0) {
      continue;
    }
    agents.push(countDomain(agentId, scan.domain));
    secretsCount += scan.secrets.length;
  }

  return makeInventory(agents, secretsCount);
}

async function discoverSharedSkills(root: string): Promise<ReportSharedSkills> {
  const directory = path.join(root, '.agents', 'skills');
  let entries: string[];
  try {
    entries = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') entries = [];
    else return { path: '<root>/.agents/skills', recognized: 0, unrecognized: 0, note: '共享目录无法读取，数量不可确认；未验证工具运行时是否加载。' };
  }
  const skills = await collectSkills(directory);
  return {
    path: '<root>/.agents/skills',
    recognized: skills.length,
    unrecognized: entries.length - skills.length,
    note: '仅依据文件发现直接子目录中的 SKILL.md，未验证工具运行时是否加载；不归属具体工具，不加入工具条目总数；其他工具可能遗漏。',
  };
}

function inventoryFromManifest(manifest: AgentDockManifestV3, agentFilter: string): ReportInventory {
  const agents: ReportInventoryAgent[] = [];
  const entries = Object.entries(manifest.agents ?? {}) as [string, AgentDomain | undefined][];
  for (const [name, domain] of entries) {
    if (!domain) {
      continue;
    }
    if (agentFilter !== 'all' && agentFilter !== name) {
      continue;
    }
    agents.push(countDomain(name, domain));
  }
  return makeInventory(agents, manifest.secrets?.length ?? 0);
}

async function readScanManifest(scanPath: string): Promise<AgentDockManifestV3 | null> {
  const manifestPath = path.resolve(scanPath);
  if (!(await pathExists(manifestPath))) {
    return null;
  }
  return YAML.parse(await fs.readFile(manifestPath, 'utf8')) as AgentDockManifestV3;
}

async function inventoryFromPackage(pkgDir: string, agentFilter: string): Promise<ReportInventory> {
  const manifestPath = path.join(path.resolve(pkgDir), 'manifest.resolved.json');
  if (!(await pathExists(manifestPath))) {
    return makeInventory([], 0);
  }
  try {
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')) as AgentDockManifestV3;
    return inventoryFromManifest(manifest, agentFilter);
  } catch {
    return makeInventory([], 0);
  }
}

// ===== scoring =====

export function computeReportScore(checks: DoctorCheck[]): number {
  let score = 100;
  for (const check of checks) {
    if (check.status === 'fail') {
      score -= 20;
    } else if (check.status === 'warn') {
      score -= 8;
    }
  }
  return Math.max(0, Math.min(100, score));
}

export function gradeForScore(score: number): ReportGrade {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  return 'D';
}

// ===== xinchuang heuristics =====

const ABSOLUTE_PATH_PATTERN = /[A-Za-z]:[\\/]|\/(?:home|Users|root|opt|usr\/local)\//g;
const RUNTIME_COMMAND_PATTERN = /"command"\s*:\s*"(?:npx|uvx|docker|bunx|pnpm)"|command\s*=\s*"(?:npx|uvx|docker|bunx|pnpm)"/g;
const EXTERNAL_ENDPOINT_PATTERN = /https?:\/\/[^\s"'`]+/g;

interface ConfigText {
  file: string;
  text: string;
}

async function readConfigTexts(root: string): Promise<ConfigText[]> {
  const candidates = [
    path.join(root, '.claude', 'settings.json'),
    path.join(root, '.claude.json'),
    path.join(root, '.codex', 'config.toml'),
  ];
  const texts: ConfigText[] = [];
  for (const file of candidates) {
    try {
      texts.push({ file, text: await fs.readFile(file, 'utf8') });
    } catch {
      // missing / unreadable config is already reported by the doctor checks
    }
  }
  return texts;
}

function collectHits(texts: ConfigText[], pattern: RegExp, sampleLimit = 3): DoctorFinding[] {
  const findings: DoctorFinding[] = [];
  for (const { file, text } of texts) {
    const matches = text.match(pattern);
    if (!matches || matches.length === 0) {
      continue;
    }
    const samples = [...new Set(matches)].slice(0, sampleLimit);
    findings.push({
      severity: 'warn',
      message: `发现 ${matches.length} 处${samples.length ? `（示例：${samples.join(', ')}）` : ''}`,
      path: file,
    });
  }
  return findings;
}

function heuristicCheck(
  id: string,
  label: string,
  findings: DoctorFinding[],
  cleanDetail: string,
  remediation: string,
): DoctorCheck {
  const status = findings.length > 0 ? 'warn' : 'pass';
  return {
    id,
    label,
    status,
    detail: status === 'pass' ? `${cleanDetail}（启发式检查，仍需人工确认）` : `需人工确认：发现 ${findings.length} 个可疑项`,
    findings,
    ...(status === 'pass' ? {} : { remediation }),
  };
}

async function xinchuangChecks(root: string): Promise<DoctorCheck[]> {
  const texts = await readConfigTexts(root);

  const platform: DoctorCheck = {
    id: 'xinchuang-platform',
    label: '信创 · 平台 / 运行时（需人工确认）',
    status: 'warn',
    detail: `需人工确认：当前为 ${process.platform}/${process.arch}，Node ${process.version}；请核对目标信创环境（如麒麟 V10 / 统信 UOS、LoongArch / 鲲鹏 ARM）的操作系统、CPU 架构与运行时版本`,
    findings: [],
    remediation: '信创适配无法仅凭本机静态信息判定。请在目标机上运行 `agentdock report --profile xinchuang`，人工验证 Node 运行时、依赖与 MCP 服务可用性。',
  };

  const pathCheck = heuristicCheck(
    'xinchuang-paths',
    '信创 · 绝对路径（需人工确认）',
    collectHits(texts, ABSOLUTE_PATH_PATTERN),
    '配置中未发现平台相关的绝对路径引用',
    '跨机器 / 跨国产化系统时，固定路径（如 C:\\Users\\...、/home/...）通常不可用。建议改为相对路径或环境变量，并在目标机重新验证。',
  );

  const runtimeCheck = heuristicCheck(
    'xinchuang-runtime',
    '信创 · MCP 运行时依赖（需人工确认）',
    collectHits(texts, RUNTIME_COMMAND_PATTERN),
    '配置中未发现 npx / uvx / docker 等运行时拉取命令',
    'npx / uvx / docker 等运行时会在目标机联网拉取依赖；信创内网环境需提前离线安装，或改为本地可执行文件。',
  );

  const endpointCheck = heuristicCheck(
    'xinchuang-endpoints',
    '信创 · 外网端点（需人工确认）',
    collectHits(texts, EXTERNAL_ENDPOINT_PATTERN),
    '配置中未发现外网 http(s) 端点',
    '外网 http(s) 端点在信创内网可能不可达，需提前确认网络策略或改用内网镜像 / 代理。',
  );

  return [platform, pathCheck, runtimeCheck, endpointCheck];
}

function xinchuangManualCheck(mode: string): DoctorCheck {
  return {
    id: 'xinchuang-manual',
    label: '信创 · 需人工确认',
    status: 'warn',
    detail: `需人工确认：${mode} 模式仅审计产物，不评估信创环境适配`,
    findings: [],
    remediation: '请在目标机上运行 `agentdock report --profile xinchuang`，人工验证运行时、依赖、绝对路径与外网端点。',
  };
}

// ===== entry =====

export async function runReport(options: ReportOptions): Promise<ReportData> {
  const agent = options.agent ?? 'all';
  const profile: ReportProfile = options.profile ?? 'default';

  let base: DoctorReportData;
  let inventory: ReportInventory;
  let sharedSkills: ReportSharedSkills | undefined;
  let extraChecks: DoctorCheck[] = [];

  if (options.fromScan) {
    // 一次解析，doctor 与清单共用同一份 manifest（不再各读一遍）。
    const manifest = await readScanManifest(options.fromScan);
    base = await runDoctor({ agent, fromScan: options.fromScan, manifest: manifest ?? undefined });
    inventory = manifest ? inventoryFromManifest(manifest, agent) : makeInventory([], 0);
    if (profile === 'xinchuang') {
      extraChecks = [xinchuangManualCheck('scan')];
    }
  } else if (options.package) {
    base = await runDoctor({ agent, package: options.package });
    inventory = await inventoryFromPackage(options.package, agent);
    if (profile === 'xinchuang') {
      extraChecks = [xinchuangManualCheck('package')];
    }
  } else {
    const root = options.root ?? os.homedir();
    // doctor 与清单共享同一份扫描结果：同一进程内每个工具只扫描一次。
    const scans: ScanCache = options.noCache === true
      ? new NullScanCache((agentId) => scanAgentById(root, agentId))
      : await createPersistentScanIndex(root);
    base = await runDoctor({ agent, root, scans });
    inventory = await inventoryLive(agent, root, scans);
    sharedSkills = await discoverSharedSkills(root);
    await scans.persist();
    if (profile === 'xinchuang') {
      extraChecks = await xinchuangChecks(root);
    }
  }

  const checks = [...base.checks, ...extraChecks];
  const score = computeReportScore(checks);
  const grade = gradeForScore(score);
  const summary = profile === 'xinchuang'
    ? `${base.summary}（信创适配为启发式检查，需人工确认）`
    : base.summary;

  const report: ReportData = {
    ...base,
    checks,
    summary,
    profile,
    score,
    grade,
    inventory,
    ...(sharedSkills ? { sharedSkills } : {}),
  };

  if (options.out) {
    await ensureDirectory(options.out);
    report.htmlPath = path.join(options.out, 'agentdock-report.html');
    report.jsonPath = path.join(options.out, 'agentdock-report.json');
    await writeJsonFile(report.jsonPath, report);
    await writeTextFile(report.htmlPath, renderReportHtml(report));
  }

  return report;
}
