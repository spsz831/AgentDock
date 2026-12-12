/**
 * 增量扫描索引（Incremental Scan Index）。
 *
 * 设计目标：重复运行 `scan` / `doctor` / `report` 时，若目标工具配置未变，
 * 直接复用上次的扫描结果，避免重复读取、解析配置文件。
 *
 * 正确性优先（correctness-first）：
 * 1. 指纹只覆盖该工具**扫描器实际读取的路径**，并且按扫描器的读取深度取样：
 *    - agents / ruleDirs 只对一级条目取元数据；skills 额外检查一级目录及链接的 SKILL.md，
 *      不递归整棵子树；
 *    - 会递归读取的（hooks、configDirs）按对应深度取样；
 *    - 直接把 `.claude` 整个目录递归是不行的——里面可能包含 projects / cache
 *      等运行态大目录，会让指纹比扫描本身还慢。
 * 2. 指纹基于"相对路径 + mtimeMs + ctimeMs + size"。ctime 在内容被改写时也会
 *    变化，可降低时间戳精度较粗的文件系统上的漏判；误报重扫只是浪费时间，
 *    结果仍正确，漏报才危险，因此覆盖范围必须与扫描器一致。
 * 3. 索引文件位于 `<root>/.agentdock/scan-index.json`，不在指纹范围内，
 *    不会因为写索引而让缓存自我失效。
 * 4. `--no-cache` 绕过索引，强制全量扫描。
 * 5. 读取损坏或写入失败时静默降级为全量扫描，不影响主流程。
 */

import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Dirent, Stats } from 'node:fs';
import { collectSkills } from '../scanners/skills';
import { scanClaude } from '../scanners/claude-scanner';
import { scanCodex } from '../scanners/codex-scanner';
import { scanAgentSemantic } from '../scanners/semantic-scanner';
import { agentSemanticProfile } from '../agents/semantic';
import type { LiveScanResult } from './live-scan';
import { pathExists } from '../utils/fs';

const INDEX_VERSION = 2;
const INDEX_FILENAME = 'scan-index.json';

/** 指纹取样点：`depth` 为向下遍历的目录层数（0 表示只看该路径自身）。 */
interface ScanSpec {
  rel: string;
  depth: number;
  skills?: boolean;
}

export interface ScanIndexEntry {
  fingerprint: string;
  scannedAt: string;
  /** 与扫描器一致：未注册 / 无配置的工具为 null。 */
  result: LiveScanResult | null;
}

export interface ScanIndexData {
  version: number;
  entries: Record<string, ScanIndexEntry>;
}

/** 某工具扫描器实际读取的路径与深度（必须与对应 scanner 保持一致）。 */
function scanSpecsFor(agentId: string): ScanSpec[] {
  if (agentId === 'claude') {
    return [
      { rel: '.claude.json', depth: 0 },
      { rel: '.claude/settings.json', depth: 0 },
      { rel: '.claude/skills', depth: 1, skills: true },
      { rel: '.claude/agents', depth: 1 },
      { rel: '.claude/plugins/installed_plugins.json', depth: 0 },
      { rel: '.claude/plugins/known_marketplaces.json', depth: 0 },
      // 扫描器会递归收集 hooks 脚本（浅层为主，给一个保守深度即可）
      { rel: '.claude/hooks', depth: 4 },
      { rel: '.claude/CLAUDE.md', depth: 0 },
      { rel: '.claude/CLAUDE.local.md', depth: 0 },
    ];
  }
  if (agentId === 'codex') {
    return [{ rel: '.codex', depth: 1 }, { rel: '.codex/skills', depth: 1, skills: true }];
  }

  const profile = agentSemanticProfile(agentId);
  if (!profile) {
    return [];
  }
  const specs: ScanSpec[] = [];
  for (const item of profile.mcp ?? []) specs.push({ rel: item.relPath, depth: 0 });
  for (const item of profile.configs ?? []) specs.push({ rel: item.relPath, depth: 0 });
  for (const item of profile.instructions ?? []) specs.push({ rel: item.relPath, depth: 0 });
  for (const dir of profile.ruleDirs ?? []) specs.push({ rel: dir, depth: 1 });
  for (const dir of profile.skillDirs ?? []) specs.push({ rel: dir, depth: 1, skills: true });
  for (const dir of profile.agentDirs ?? []) specs.push({ rel: dir, depth: 1 });
  for (const dir of profile.agentJsonDirs ?? []) specs.push({ rel: dir, depth: 1 });
  for (const dir of profile.configDirs ?? []) specs.push({ rel: dir, depth: 2 });
  return specs;
}

/** 把一个路径按给定深度摘要进 hash（不跟随符号链接，避免循环）。 */
async function hashEntry(hash: crypto.Hash, abs: string, rel: string, depth: number): Promise<void> {
  let stat: Stats;
  try {
    stat = await fsp.lstat(abs);
  } catch {
    // 不存在：记录为缺失，这样"新建配置"也会让指纹变化
    hash.update(`${rel}[missing]\0`);
    return;
  }

  if (!stat.isDirectory() || stat.isSymbolicLink() || depth <= 0) {
    // 同时用 mtime + ctime + size：ctime 在内容被改写时也会变化，
    // 可降低“同尺寸、时间戳精度粗”场景下的漏判概率。
    hash.update(`${rel}\0${stat.mtimeMs}\0${stat.ctimeMs}\0${stat.size}\0`);
    return;
  }

  hash.update(`${rel}/\0`);
  let entries: Dirent[];
  try {
    entries = await fsp.readdir(abs, { withFileTypes: true });
  } catch {
    hash.update(`${rel}[dir:unreadable]\0`);
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const childRel = `${rel}/${entry.name}`;
    const childAbs = path.join(abs, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink() && depth > 1) {
      await hashEntry(hash, childAbs, childRel, depth - 1);
    } else {
      let childStat: Stats;
      try {
        childStat = await fsp.lstat(childAbs);
      } catch {
        hash.update(`${childRel}[stat-failed]\0`);
        continue;
      }
      hash.update(`${childRel}\0${childStat.mtimeMs}\0${childStat.ctimeMs}\0${childStat.size}\0`);
    }
  }
}

/** 按取样点计算内容指纹。 */
async function fingerprintSpecs(root: string, specs: ScanSpec[]): Promise<string> {
  const hash = crypto.createHash('sha256');
  // 同一路径可能被多个声明重复引用，取最大深度并按路径排序，保证确定性。
  const merged = new Map<string, number>();
  for (const spec of specs) {
    merged.set(spec.rel, Math.max(merged.get(spec.rel) ?? 0, spec.depth));
  }
  for (const rel of [...merged.keys()].sort()) {
    const abs = path.join(root, ...rel.split('/'));
    await hashEntry(hash, abs, rel, merged.get(rel) ?? 0);
    if (specs.some((spec) => spec.rel === rel && spec.skills)) {
      for (const skill of await collectSkills(abs)) {
        hash.update(`skill:${path.basename(skill)}\0`);
      }
    }
  }
  return hash.digest('hex');
}

function indexPath(root: string): string {
  return path.join(root, '.agentdock', INDEX_FILENAME);
}

async function readIndex(root: string): Promise<ScanIndexData | null> {
  const p = indexPath(root);
  if (!(await pathExists(p))) {
    return null;
  }
  try {
    const raw = await fsp.readFile(p, 'utf8');
    const data = JSON.parse(raw) as ScanIndexData;
    if (data.version !== INDEX_VERSION || !data.entries || typeof data.entries !== 'object') {
      return null;
    }
    return data;
  } catch {
    // 损坏的索引文件：忽略并重建
    return null;
  }
}

async function writeIndex(root: string, data: ScanIndexData): Promise<void> {
  const p = indexPath(root);
  const dir = path.dirname(p);
  await fsp.mkdir(dir, { recursive: true });
  // 先写临时文件再原子重命名，避免进程中断留下半截 JSON
  const tmp = `${p}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await fsp.rename(tmp, p);
}

/** 扫描分发：根据 agentId 选择对应扫描器（与 live-scan.ts 保持一致）。 */
async function scanAgent(root: string, agentId: string): Promise<LiveScanResult | null> {
  if (agentId === 'claude') {
    return scanClaude(root) as Promise<LiveScanResult>;
  }
  if (agentId === 'codex') {
    return scanCodex(root) as Promise<LiveScanResult>;
  }
  const profile = agentSemanticProfile(agentId);
  if (!profile) {
    return null;
  }
  return scanAgentSemantic(root, profile, agentId) as Promise<LiveScanResult>;
}

/** 持久化扫描索引：内存缓存 + 磁盘持久化。 */
export class ScanIndex {
  private data: ScanIndexData;
  private readonly root: string;
  private readonly indexRoot: string;
  private readonly fingerprints = new Map<string, string>();
  private dirty = false;

  constructor(root: string, indexRoot: string, data: ScanIndexData) {
    this.root = root;
    this.indexRoot = indexRoot;
    this.data = data;
  }

  static async load(root: string, indexRoot?: string): Promise<ScanIndex> {
    const actualIndexRoot = indexRoot ?? root;
    const data = (await readIndex(actualIndexRoot)) ?? { version: INDEX_VERSION, entries: {} };
    return new ScanIndex(root, actualIndexRoot, data);
  }

  /** 同一实例内同一工具的指纹只计算一次（doctor + 清单会重复调用 scan）。 */
  private async fingerprintOf(agentId: string): Promise<string> {
    const cached = this.fingerprints.get(agentId);
    if (cached !== undefined) {
      return cached;
    }
    const fingerprint = await fingerprintSpecs(this.root, scanSpecsFor(agentId));
    this.fingerprints.set(agentId, fingerprint);
    return fingerprint;
  }

  async scan(agentId: string): Promise<LiveScanResult | null> {
    const fingerprint = await this.fingerprintOf(agentId);
    const entry = this.data.entries[agentId];
    if (entry && entry.fingerprint === fingerprint) {
      return entry.result;
    }

    const result = await scanAgent(this.root, agentId);
    // 原样保存（包括 null）：未注册工具下次仍应返回 null，不能伪装成空结果。
    this.data.entries[agentId] = {
      fingerprint,
      scannedAt: new Date().toISOString(),
      result,
    };
    this.dirty = true;
    return result;
  }

  async persist(): Promise<void> {
    if (!this.dirty) {
      return;
    }
    try {
      await writeIndex(this.indexRoot, this.data);
    } catch {
      // 索引写入失败不应影响主流程
    }
    this.dirty = false;
  }
}

/** 为给定 root 创建持久化扫描索引。索引文件写入 indexRoot（默认 root）。 */
export async function createPersistentScanIndex(root: string, indexRoot?: string): Promise<ScanIndex> {
  return ScanIndex.load(root, indexRoot);
}
