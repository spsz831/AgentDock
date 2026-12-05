import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import pkg from '../../package.json';
import { agentConfigFiles } from '../agents/registry';
import { parseConfigObject } from './snapshot-diff';
import {
  copyDirectorySafe,
  copyFileSafe,
  ensureDirectory,
  pathExists,
  readJsonFile,
  safeResolveWithin,
  writeBinaryFile,
  writeJsonFile,
} from '../utils/fs';
import type {
  RestorePlanEntry,
  RestoreResultData,
  SnapshotAgent,
  SnapshotCounts,
  SnapshotFileEntry,
  SnapshotIndexEntry,
  SnapshotMeta,
} from '../manifest/types';

/**
 * 配置快照（v1.2）。
 * 只采集关键配置文件（不复制 skills / memory 全量），默认明文保存，
 * `--redact` 时对疑似令牌值打码。所有写入都限制在 `<root>/.agentdock` 内。
 */

const SECRET_KEY_PATTERN = /(token|secret|passw|api[_-]?key|auth|credential|cookie)/i;
const REDACTED = '***REDACTED***';
/** 只保留最近这么多个快照的索引条目，避免 index.json 无限增长。 */
const MAX_INDEX_ENTRIES = 200;

export interface CreateSnapshotOptions {
  root: string;
  agent: SnapshotAgent;
  redact: boolean;
}

export interface LoadedSnapshot {
  meta: SnapshotMeta;
  dir: string;
}

interface RestoreRecord {
  snapshotId: string;
  backupSnapshotId: string;
  restoredAt: string;
}

/** 该工具（或 `all`）需要纳入快照的配置文件，来自适配器注册表。 */
export function configFilesFor(agent: SnapshotAgent): string[] {
  return agentConfigFiles(agent).map((file) => file.relPath);
}

export function snapshotsDir(root: string): string {
  return path.join(root, '.agentdock', 'snapshots');
}

function indexPath(root: string): string {
  return path.join(snapshotsDir(root), 'index.json');
}

function restoreRecordPath(root: string): string {
  return path.join(root, '.agentdock', 'last-restore.json');
}

export function hashBuffer(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function fileKind(relPath: string): SnapshotFileEntry['kind'] {
  if (relPath.endsWith('.jsonc')) return 'jsonc';
  if (relPath.endsWith('.json')) return 'json';
  if (relPath.endsWith('.toml')) return 'toml';
  if (relPath.endsWith('.yml') || relPath.endsWith('.yaml')) return 'yaml';
  return 'text';
}

/** 按行脱敏：兼容 `a = b`（TOML/INI）、`"a": "b"`（JSON/JSONC）与 `a: b`（YAML）。 */
function redactTextByLine(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const match = /^(\s*"?[A-Za-z0-9_.-]*(?:token|secret|passw|api[_-]?key|auth|credential)[A-Za-z0-9_.-]*"?\s*[:=]\s*).*$/i.exec(line);
      return match ? `${match[1]}"${REDACTED}"` : line;
    })
    .join('\n');
}

function redactJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactJsonValue);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value2] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY_PATTERN.test(key) ? REDACTED : redactJsonValue(value2);
    }
    return out;
  }
  return value;
}

/** 对单个配置文件内容做脱敏；解析失败时退回按行正则。 */
export function redactConfigText(relPath: string, text: string): string {
  if (fileKind(relPath) === 'json') {
    try {
      return `${JSON.stringify(redactJsonValue(JSON.parse(text)), null, 2)}\n`;
    } catch {
      return redactTextByLine(text);
    }
  }
  return redactTextByLine(text);
}

function computeCounts(files: Map<string, Buffer>): SnapshotCounts {
  let topLevelKeys = 0;
  let envKeys = 0;
  let mcpCount = 0;

  for (const [relPath, buffer] of files) {
    const parsed = parseConfigObject(relPath, buffer.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      continue;
    }
    const obj = parsed as Record<string, unknown>;
    topLevelKeys += Object.keys(obj).length;

    if (relPath.endsWith('settings.json') || relPath.endsWith('settings.local.json')) {
      const env = obj.env;
      if (env && typeof env === 'object' && !Array.isArray(env)) {
        envKeys += Object.keys(env as Record<string, unknown>).length;
      }
    }

    for (const key of ['mcpServers', 'mcp_servers', 'mcp']) {
      const mcp = obj[key];
      if (mcp && typeof mcp === 'object' && !Array.isArray(mcp)) {
        mcpCount += Object.keys(mcp as Record<string, unknown>).length;
      }
    }
  }

  return { topLevelKeys, envKeys, mcpCount };
}

function newSnapshotId(now = new Date()): string {
  return now.toISOString().replace(/[:.]/g, '-');
}

async function readIndex(root: string): Promise<SnapshotIndexEntry[]> {
  try {
    const parsed = await readJsonFile<SnapshotIndexEntry[]>(indexPath(root));
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // 索引缺失或损坏时按目录重建
  }
  return rebuildIndex(root);
}

async function rebuildIndex(root: string): Promise<SnapshotIndexEntry[]> {
  const dir = snapshotsDir(root);
  if (!(await pathExists(dir))) {
    return [];
  }
  const entries: SnapshotIndexEntry[] = [];
  const names = await fs.readdir(dir);
  for (const name of names) {
    if (name === 'index.json') {
      continue;
    }
    try {
      const meta = await readJsonFile<SnapshotMeta>(path.join(dir, name, 'snapshot.json'));
      entries.push({
        id: meta.id,
        createdAt: meta.createdAt,
        agent: meta.agent,
        files: meta.files.length,
        redacted: meta.redacted,
      });
    } catch {
      // 不是快照目录，跳过
    }
  }
  return entries.sort((a, b) => b.id.localeCompare(a.id));
}

async function writeIndex(root: string, entries: SnapshotIndexEntry[]): Promise<void> {
  // 快照 id 以 ISO 时间戳开头，按 id 倒序即时间倒序；同毫秒时 `-1` 后缀排在更前。
  const sorted = [...entries].sort((a, b) => b.id.localeCompare(a.id));
  await writeJsonFile(indexPath(root), sorted.slice(0, MAX_INDEX_ENTRIES));
}

/** 采集当前配置并写入快照，返回快照元数据。 */
export async function createSnapshot(options: CreateSnapshotOptions): Promise<SnapshotMeta> {
  const files = new Map<string, Buffer>();
  for (const relPath of configFilesFor(options.agent)) {
    const abs = safeResolveWithin(options.root, relPath);
    if (!(await pathExists(abs))) {
      continue;
    }
    const raw = await fs.readFile(abs);
    const content = options.redact
      ? Buffer.from(redactConfigText(relPath, raw.toString('utf8')), 'utf8')
      : raw;
    files.set(relPath, content);
  }

  if (files.size === 0) {
    throw new Error(`SNAPSHOT_EMPTY: 在 ${options.root} 下未找到可快照的配置文件`);
  }

  const createdAt = new Date();
  const baseId = newSnapshotId(createdAt);
  let id = baseId;
  let dir = path.join(snapshotsDir(options.root), id);
  let suffix = 0;
  while (await pathExists(dir)) {
    suffix += 1;
    id = `${baseId}-${suffix}`;
    dir = path.join(snapshotsDir(options.root), id);
  }
  await ensureDirectory(path.join(dir, 'files'));

  const entries: SnapshotFileEntry[] = [];
  for (const [relPath, content] of files) {
    const target = safeResolveWithin(path.join(dir, 'files'), relPath, 'snapshot file');
    await ensureDirectory(path.dirname(target));
    await writeBinaryFile(target, content, 0o600);
    entries.push({
      relPath,
      sha256: hashBuffer(content),
      size: content.length,
      kind: fileKind(relPath),
    });
  }

  const meta: SnapshotMeta = {
    id,
    createdAt: createdAt.toISOString(),
    agent: options.agent,
    root: options.root,
    toolVersion: pkg.version,
    redacted: options.redact,
    files: entries,
    counts: computeCounts(files),
  };
  const metaPath = path.join(dir, 'snapshot.json');
  await writeJsonFile(metaPath, meta);
  await chmodQuiet(metaPath, 0o600);

  const index = await readIndex(options.root);
  await writeIndex(options.root, [
    { id: meta.id, createdAt: meta.createdAt, agent: meta.agent, files: meta.files.length, redacted: meta.redacted },
    ...index.filter((item) => item.id !== meta.id),
  ]);

  return meta;
}

async function chmodQuiet(target: string, mode: number): Promise<void> {
  try {
    await fs.chmod(target, mode);
  } catch {
    // Windows 上权限位语义有限，忽略
  }
}

export async function listSnapshots(root: string): Promise<SnapshotIndexEntry[]> {
  return readIndex(root);
}

/** 最近一次快照；agent 指定时匹配该 agent 或 `all` 采集的快照。 */
export async function latestSnapshot(root: string, agent?: SnapshotAgent): Promise<LoadedSnapshot | null> {
  const index = await readIndex(root);
  const matches = agent
    ? index.filter((item) => item.agent === agent || item.agent === 'all')
    : index;
  if (matches.length === 0) {
    return null;
  }
  const newest = [...matches].sort((a, b) => b.id.localeCompare(a.id))[0];
  return loadSnapshot(root, newest.id);
}

/** 解析快照 id：支持完整 id、唯一前缀、快照目录路径与 `latest`。 */
export async function loadSnapshot(root: string, idOrPath: string): Promise<LoadedSnapshot> {
  const dir = await resolveSnapshotDir(root, idOrPath);
  try {
    const meta = await readJsonFile<SnapshotMeta>(path.join(dir, 'snapshot.json'));
    return { meta, dir };
  } catch {
    throw new Error(`SNAPSHOT_NOT_FOUND: 无法读取快照 ${idOrPath}`);
  }
}

async function resolveSnapshotDir(root: string, idOrPath: string): Promise<string> {
  const looksLikePath = idOrPath.includes('/') || idOrPath.includes('\\') || path.isAbsolute(idOrPath);
  if (looksLikePath) {
    const resolved = path.resolve(idOrPath);
    if (await pathExists(resolved)) {
      return resolved;
    }
    throw new Error(`SNAPSHOT_NOT_FOUND: ${idOrPath}`);
  }

  const base = snapshotsDir(root);
  if (idOrPath === 'latest') {
    const latest = await latestSnapshot(root);
    if (!latest) {
      throw new Error('SNAPSHOT_NOT_FOUND: 尚无任何快照');
    }
    return latest.dir;
  }

  const direct = path.join(base, idOrPath);
  if (await pathExists(path.join(direct, 'snapshot.json'))) {
    return direct;
  }
  if (await pathExists(base)) {
    const names = (await fs.readdir(base)).filter((name) => name !== 'index.json' && name.startsWith(idOrPath));
    if (names.length === 1) {
      return path.join(base, names[0]);
    }
    if (names.length > 1) {
      throw new Error(`SNAPSHOT_NOT_FOUND: 前缀 ${idOrPath} 匹配到多个快照，请提供完整 id`);
    }
  }
  throw new Error(`SNAPSHOT_NOT_FOUND: ${idOrPath}`);
}

/** 读取快照中保存的配置内容（relPath → 原始字节）。 */
export async function readSnapshotContents(snapshot: LoadedSnapshot): Promise<Map<string, Buffer>> {
  const contents = new Map<string, Buffer>();
  for (const file of snapshot.meta.files) {
    const source = safeResolveWithin(path.join(snapshot.dir, 'files'), file.relPath, 'snapshot file');
    try {
      contents.set(file.relPath, await fs.readFile(source));
    } catch {
      // 快照内容缺失时跳过，由调用方按"文件不存在"处理
    }
  }
  return contents;
}

/** 读取本机当前的关键配置文件。 */
export async function readLiveConfig(root: string, agent: SnapshotAgent): Promise<Map<string, Buffer>> {
  const contents = new Map<string, Buffer>();
  for (const relPath of configFilesFor(agent)) {
    const abs = safeResolveWithin(root, relPath);
    try {
      contents.set(relPath, await fs.readFile(abs));
    } catch {
      // 文件不存在
    }
  }
  return contents;
}

/**
 * 当前配置与最近快照完全一致时返回该快照元数据，否则返回 null。
 * 用于 `snapshot --if-changed`：定时任务里没变化就不重复落盘。
 */
export async function findUnchangedSnapshot(root: string, agent: SnapshotAgent): Promise<SnapshotMeta | null> {
  const latest = await latestSnapshot(root, agent);
  // agent 范围不同（如已有 all 快照、本次只采 claude）时视为有变化，避免漏采
  if (!latest || latest.meta.agent !== agent) {
    return null;
  }

  const stored = await readSnapshotContents(latest);
  const live = await readLiveConfig(root, agent);
  if (stored.size !== live.size) {
    return null;
  }

  for (const [relPath, current] of live) {
    const before = stored.get(relPath);
    if (!before) {
      return null;
    }
    // 快照若已脱敏，比对前同样对当前内容脱敏，避免每次都判定为变化
    const comparable = latest.meta.redacted
      ? Buffer.from(redactConfigText(relPath, current.toString('utf8')), 'utf8')
      : current;
    if (hashBuffer(before) !== hashBuffer(comparable)) {
      return null;
    }
  }
  return latest.meta;
}

// ===== 快照分享（push / pull） =====

/** 分享目录名：目标目录下按 `<target>/.agentdock-snapshots/<id>/` 存放快照。 */
export const SNAPSHOT_BUNDLE_DIR = '.agentdock-snapshots';

export interface ExportSnapshotResult {
  id: string;
  dest: string;
  redacted: boolean;
}

export interface ImportSnapshotsResult {
  imported: string[];
  skipped: string[];
}

/**
 * 把一份快照复制到目标目录（如 Git 工作副本）。
 * 明文快照含真实密钥，默认拒绝导出，必须先 `snapshot --redact` 或显式 `--force`。
 */
export async function exportSnapshot(
  root: string,
  targetDir: string,
  id: string | undefined,
  force: boolean,
): Promise<ExportSnapshotResult> {
  const list = await listSnapshots(root);
  const chosenId = id ?? list[0]?.id;
  if (!chosenId) {
    throw new Error('SNAPSHOT_NOT_FOUND: 还没有可导出的快照');
  }
  const loaded = await loadSnapshot(root, chosenId);
  if (!loaded.meta.redacted && !force) {
    throw new Error('SNAPSHOT_NOT_REDACTED: 快照含明文敏感值，分享前请用 `agentdock snapshot --redact` 重新采集，或加 --force 强制导出');
  }

  const dest = path.join(targetDir, SNAPSHOT_BUNDLE_DIR, loaded.meta.id);
  if (await pathExists(dest)) {
    if (!force) {
      throw new Error(`SNAPSHOT_EXISTS: 目标已存在：${dest}（加 --force 覆盖）`);
    }
    await fs.rm(dest, { recursive: true, force: true });
  }
  await copyDirectorySafe(loaded.dir, dest);
  return { id: loaded.meta.id, dest, redacted: loaded.meta.redacted };
}

async function findSnapshotDirs(base: string): Promise<string[]> {
  if (await pathExists(path.join(base, 'snapshot.json'))) {
    return [base];
  }
  let names: string[];
  try {
    names = await fs.readdir(base);
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const name of names) {
    const candidate = path.join(base, name);
    if (await pathExists(path.join(candidate, 'snapshot.json'))) {
      dirs.push(candidate);
    }
  }
  return dirs;
}

/**
 * 从目标目录导入快照：支持直接指向某份快照目录，或指向包含
 * `.agentdock-snapshots/<id>/` 的目录（如 Git 工作副本）。
 */
export async function importSnapshots(
  root: string,
  sourceDir: string,
  force: boolean,
): Promise<ImportSnapshotsResult> {
  const dirs = new Set<string>([
    ...(await findSnapshotDirs(sourceDir)),
    ...(await findSnapshotDirs(path.join(sourceDir, SNAPSHOT_BUNDLE_DIR))),
  ]);
  if (dirs.size === 0) {
    throw new Error(`SNAPSHOT_NOT_FOUND: 在 ${sourceDir} 下未找到快照`);
  }

  const imported: string[] = [];
  const skipped: string[] = [];
  await ensureDirectory(snapshotsDir(root));

  for (const dir of dirs) {
    let meta: SnapshotMeta;
    try {
      meta = await readJsonFile<SnapshotMeta>(path.join(dir, 'snapshot.json'));
    } catch {
      continue;
    }
    // id 会被拼进本地路径，只接受安全字符，避免路径穿越
    if (!meta.id || !/^[0-9A-Za-z._-]+$/.test(meta.id)) {
      continue;
    }
    const dest = path.join(snapshotsDir(root), meta.id);
    if (await pathExists(dest)) {
      if (!force) {
        skipped.push(meta.id);
        continue;
      }
      await fs.rm(dest, { recursive: true, force: true });
    }
    await copyDirectorySafe(dir, dest);
    imported.push(meta.id);
  }

  await writeIndex(root, await rebuildIndex(root));
  return { imported, skipped };
}

/** 生成恢复计划（不写盘）。 */
export async function planRestore(root: string, snapshot: LoadedSnapshot): Promise<RestorePlanEntry[]> {
  const contents = await readSnapshotContents(snapshot);
  const entries: RestorePlanEntry[] = [];
  for (const [relPath, content] of contents) {
    const target = safeResolveWithin(root, relPath);
    let action: RestorePlanEntry['action'] = 'create';
    if (await pathExists(target)) {
      try {
        const current = await fs.readFile(target);
        action = hashBuffer(current) === hashBuffer(content) ? 'skip' : 'overwrite';
      } catch {
        action = 'overwrite';
      }
    }
    entries.push({ relPath, target, action });
  }
  return entries;
}

/** 执行恢复；调用前必须已确认 apply。写前自动生成一份 before-restore 快照。 */
export async function applyRestore(
  root: string,
  snapshot: LoadedSnapshot,
  entries: RestorePlanEntry[],
): Promise<RestoreResultData> {
  const actionable = entries.filter((entry) => entry.action !== 'skip');
  if (actionable.length === 0) {
    return {
      snapshotId: snapshot.meta.id,
      applied: true,
      entries,
      undo: false,
    };
  }

  const backup = await createSnapshot({ root, agent: snapshot.meta.agent, redact: snapshot.meta.redacted });
  const sourceRoot = path.join(snapshot.dir, 'files');

  for (const entry of entries) {
    if (entry.action === 'skip') {
      continue;
    }
    const source = safeResolveWithin(sourceRoot, entry.relPath, 'snapshot file');
    await copyFileSafe(source, entry.target);
    await chmodQuiet(entry.target, 0o600);
  }

  const record: RestoreRecord = {
    snapshotId: snapshot.meta.id,
    backupSnapshotId: backup.id,
    restoredAt: new Date().toISOString(),
  };
  await writeJsonFile(restoreRecordPath(root), record);

  return {
    snapshotId: snapshot.meta.id,
    applied: true,
    entries,
    backupSnapshotId: backup.id,
    undo: false,
  };
}

/** 恢复最近一次恢复前快照所需的上下文。 */
async function readRestoreRecord(root: string): Promise<RestoreRecord> {
  try {
    return await readJsonFile<RestoreRecord>(restoreRecordPath(root));
  } catch {
    throw new Error('RESTORE_NO_UNDO: 没有可撤销的恢复记录（或已完成撤销）');
  }
}

/** 撤销最近一次恢复：把写前快照重新写回。 */
export async function prepareUndo(root: string): Promise<{ snapshot: LoadedSnapshot; entries: RestorePlanEntry[] }> {
  const record = await readRestoreRecord(root);
  const snapshot = await loadSnapshot(root, record.backupSnapshotId);
  const entries = await planRestore(root, snapshot);
  return { snapshot, entries };
}

export async function applyUndo(root: string, snapshot: LoadedSnapshot, entries: RestorePlanEntry[]): Promise<RestoreResultData> {
  const sourceRoot = path.join(snapshot.dir, 'files');
  for (const entry of entries) {
    if (entry.action === 'skip') {
      continue;
    }
    const source = safeResolveWithin(sourceRoot, entry.relPath, 'snapshot file');
    await copyFileSafe(source, entry.target);
    await chmodQuiet(entry.target, 0o600);
  }
  await fs.rm(restoreRecordPath(root), { force: true });

  return {
    snapshotId: snapshot.meta.id,
    applied: true,
    entries,
    undo: true,
  };
}
