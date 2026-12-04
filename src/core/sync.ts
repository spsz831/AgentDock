import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import picomatch from 'picomatch';
import { runScan, type ScanAgent } from './scan';
import { exportFromScan } from './scan-export';
import { installPackage, planInstall, type InstallPlanPreview } from './installer';
import { decryptEnv, encryptEnv, resolvePassphrase, ENC_ENV_FILENAME } from './sync-env';
import { createZip, readZip } from '../utils/zip';
import {
  acquireLock,
  copyDirectorySafe,
  copyFileSafe,
  ensureDirectory,
  pathExists,
  releaseLock,
  safeResolveWithin,
  writeBinaryFile,
  writeJsonFile,
} from '../utils/fs';
import type { AgentDockManifestV3 } from '../manifest/types';

/**
 * v0.8 可控同步。
 * - bundle 直接复用 `export --from-scan` 的安装包格式，pull 复用安装引擎；
 * - 目标是显式传入的目录或 zip（内网 Git clone 到本地后按普通目录处理）；
 * - 密钥/运行态由 scan/export 强制隔离；`.env` 仅经 `--with-env` 加密同步；
 * - 默认 dry-run，`--apply` 才写入；冲突默认跳过并列出；pull 支持快照回滚。
 */

export interface SyncOptions {
  /** 同步目标：目录或 .zip 文件。 */
  target: string;
  /** 本机 home（扫描来源 / 还原目标）。 */
  root: string;
  agent: ScanAgent;
  mode: 'full' | 'selective';
  include: string[];
  exclude: string[];
  /** false = dry-run（默认）。 */
  apply: boolean;
  overwrite: boolean;
  /** 覆盖前备份（隐含允许覆盖）。 */
  backup: boolean;
  withEnv: boolean;
  /** push 时的 .env 来源，默认 `<root>/.env`。 */
  envPath?: string;
}

export type SyncFileActionKind = 'create' | 'overwrite' | 'skip' | 'conflict' | 'stale';

export interface SyncFileAction {
  path: string;
  action: SyncFileActionKind;
}

export interface SyncPushResult {
  direction: 'push';
  target: string;
  applied: boolean;
  entries: SyncFileAction[];
  conflicts: string[];
  stale: string[];
  withEnv: boolean;
  backupPath?: string;
}

export interface SyncPullResult {
  direction: 'pull';
  target: string;
  applied: boolean;
  plan: InstallPlanPreview;
  withEnv: boolean;
  envWritten: boolean;
  snapshotPath?: string;
}

export interface SyncStatusResult {
  direction: 'status';
  target: string;
  bundleCreatedAt?: string;
  localOnly: string[];
  remoteOnly: string[];
  plan: { create: number; merge: number; skip: number; conflict: number };
}

export interface SyncUndoResult {
  snapshotPath: string;
  restored: string[];
  removed: string[];
  skippedModified: string[];
}

interface SnapshotRecord {
  relPath: string;
  existed: boolean;
  preType: 'file' | 'directory' | null;
  postHash: string | null;
}

const DOMAIN_KINDS = ['mcp', 'skills', 'agents', 'plugins', 'hooks', 'memory', 'settings'] as const;
const SYNC_META_FILENAME = 'sync.json';

function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function isZipTarget(targetPath: string): boolean {
  return targetPath.toLowerCase().endsWith('.zip');
}

/** 每次 push 都会变化的文件：永远覆盖，不参与冲突判定。 */
function isVolatile(rel: string): boolean {
  return rel === SYNC_META_FILENAME || rel === ENC_ENV_FILENAME;
}

async function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-sync-'));
  try {
    return await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** 读取目录为 文件映射；忽略 .git 与锁文件（Git clone 目录按普通目录处理）。 */
async function readTree(dir: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  async function walk(current: string, rel: string): Promise<void> {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === '.agentdock.lock') {
        continue;
      }
      const full = path.join(current, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(full, childRel);
      } else if (entry.isFile()) {
        out.set(childRel, await fs.readFile(full));
      }
    }
  }
  if (await pathExists(dir)) {
    await walk(dir, '');
  }
  return out;
}

// ===== selective 规则 =====

type SyncRule = (agentName: string, kindKey: string, entryPath: string, entryKind: string) => boolean;

function compileRule(pattern: string, root: string): SyncRule {
  // 裸 agent 名：选中该助手的全部类别
  if (pattern === 'claude' || pattern === 'codex') {
    return (agentName) => agentName === pattern;
  }
  let agentPrefix: string | undefined;
  let rest = pattern;
  const colon = pattern.indexOf(':');
  if (colon > 0) {
    const prefix = pattern.slice(0, colon);
    if (prefix === 'claude' || prefix === 'codex') {
      agentPrefix = prefix;
      rest = pattern.slice(colon + 1);
    }
  }
  const isCategory = (DOMAIN_KINDS as readonly string[]).includes(rest);
  const matcher = isCategory ? null : picomatch(rest, { dot: true });
  return (agentName, kindKey, entryPath, entryKind) => {
    if (agentPrefix && agentPrefix !== agentName) {
      return false;
    }
    if (rest === kindKey || rest === entryKind) {
      return true;
    }
    if (!matcher) {
      return false;
    }
    const abs = toPosix(entryPath);
    const rel = toPosix(path.relative(root, entryPath));
    return matcher(abs) || matcher(rel);
  };
}

/** 按 include/exclude 过滤 v3 manifest；full 模式无规则时原样返回。 */
export function filterManifest(
  manifest: AgentDockManifestV3,
  root: string,
  mode: 'full' | 'selective',
  include: string[],
  exclude: string[],
): AgentDockManifestV3 {
  if (mode === 'selective' && include.length === 0) {
    throw new Error('SYNC_SELECTIVE_EMPTY: selective 模式需要 --include 或 sync.yaml 中的 include 规则');
  }
  if (include.length === 0 && exclude.length === 0) {
    return manifest;
  }
  const inc = include.map((p) => compileRule(p, root));
  const exc = exclude.map((p) => compileRule(p, root));
  const agents: AgentDockManifestV3['agents'] = {};
  for (const [agentName, domain] of Object.entries(manifest.agents)) {
    if (!domain) {
      continue;
    }
    const next: Record<string, unknown[]> = {};
    for (const kind of DOMAIN_KINDS) {
      next[kind] = domain[kind].filter((entry) => {
        const included = inc.length === 0 || inc.some((rule) => rule(agentName, kind, entry.path, entry.kind));
        const excluded = exc.some((rule) => rule(agentName, kind, entry.path, entry.kind));
        return included && !excluded;
      });
    }
    agents[agentName as 'claude' | 'codex'] = next as unknown as typeof domain;
  }
  return { ...manifest, agents };
}

// ===== bundle 构建与物化 =====

async function buildBundle(opts: SyncOptions, tmp: string): Promise<string> {
  const { manifest } = await runScan({ agent: opts.agent, root: opts.root, out: path.join(tmp, 'scan') });
  const filtered = filterManifest(manifest, opts.root, opts.mode, opts.include, opts.exclude);
  const filteredPath = path.join(tmp, 'filtered.scan.yml');
  await fs.writeFile(filteredPath, YAML.stringify(filtered, null, 2), 'utf8');

  const bundleDir = path.join(tmp, 'bundle');
  await exportFromScan({ scanManifestPath: filteredPath, out: bundleDir });
  await writeJsonFile(path.join(bundleDir, SYNC_META_FILENAME), {
    tool: 'agentdock',
    kind: 'sync-bundle',
    createdAt: new Date().toISOString(),
    agent: opts.agent,
    mode: opts.mode,
  });

  if (opts.withEnv) {
    const envPath = opts.envPath ?? path.join(opts.root, '.env');
    if (!(await pathExists(envPath))) {
      throw new Error(`SYNC_ENV_MISSING: 找不到 ${envPath}（--with-env 需要一份已填好真实值的 .env）`);
    }
    const passphrase = await resolvePassphrase();
    const encrypted = encryptEnv(await fs.readFile(envPath), passphrase);
    await writeBinaryFile(path.join(bundleDir, ENC_ENV_FILENAME), encrypted);
  }
  return bundleDir;
}

/** zip 解到临时目录（带 zip-slip 防护）；目录目标直接返回。 */
async function materializeBundle(target: string, tmp: string): Promise<string> {
  const targetPath = path.resolve(target);
  let bundleDir: string;
  if (isZipTarget(targetPath)) {
    if (!(await pathExists(targetPath))) {
      throw new Error(`SYNC_TARGET_MISSING: ${targetPath}`);
    }
    const map = readZip(await fs.readFile(targetPath));
    bundleDir = path.join(tmp, 'bundle-src');
    for (const [rel, buf] of map) {
      await writeBinaryFile(safeResolveWithin(bundleDir, rel, 'sync.bundle'), buf);
    }
  } else {
    if (!(await pathExists(targetPath))) {
      throw new Error(`SYNC_TARGET_MISSING: ${targetPath}`);
    }
    bundleDir = targetPath;
  }
  if (!(await pathExists(path.join(bundleDir, 'manifest.resolved.json')))) {
    throw new Error(`SYNC_BUNDLE_INVALID: ${targetPath} 不是 AgentDock 同步 bundle（缺少 manifest.resolved.json）`);
  }
  return bundleDir;
}

// ===== push =====

export async function syncPush(opts: SyncOptions): Promise<SyncPushResult> {
  return withTempDir(async (tmp) => {
    const bundleDir = await buildBundle(opts, tmp);
    const next = await readTree(bundleDir);
    const targetPath = path.resolve(opts.target);
    const zip = isZipTarget(targetPath);
    const old = zip
      ? ((await pathExists(targetPath)) ? readZip(await fs.readFile(targetPath)) : new Map<string, Buffer>())
      : await readTree(targetPath);

    const entries: SyncFileAction[] = [];
    const conflicts: string[] = [];
    for (const [rel, buf] of next) {
      const oldBuf = old.get(rel);
      let action: SyncFileActionKind;
      if (!oldBuf) {
        action = 'create';
      } else if (oldBuf.equals(buf)) {
        action = 'skip';
      } else if (isVolatile(rel) || opts.overwrite || opts.backup) {
        action = 'overwrite';
      } else {
        action = 'conflict';
      }
      if (action === 'conflict') {
        conflicts.push(rel);
      }
      entries.push({ path: rel, action });
    }
    // 目标里多出、这次不再同步的旧文件：保留但显式标注，不擅自删除。
    const stale = [...old.keys()].filter((rel) => !next.has(rel)).sort();
    for (const rel of stale) {
      entries.push({ path: rel, action: 'stale' });
    }

    const result: SyncPushResult = {
      direction: 'push',
      target: targetPath,
      applied: opts.apply,
      entries,
      conflicts,
      stale,
      withEnv: opts.withEnv,
    };
    if (!opts.apply) {
      return result;
    }

    if (opts.backup && (await pathExists(targetPath))) {
      const hasOverwrite = entries.some((e) => e.action === 'overwrite' && old.has(e.path));
      if (hasOverwrite) {
        result.backupPath = `${targetPath}.backup-${timestamp()}`;
        await fs.cp(targetPath, result.backupPath, { recursive: true });
      }
    }

    if (zip) {
      const finalMap = new Map(old);
      for (const entry of entries) {
        if (entry.action === 'create' || entry.action === 'overwrite') {
          finalMap.set(entry.path, next.get(entry.path)!);
        }
      }
      await writeBinaryFile(targetPath, createZip(finalMap));
    } else {
      await ensureDirectory(targetPath);
      const lockPath = path.join(targetPath, '.agentdock.lock');
      const lock = await acquireLock(lockPath);
      try {
        for (const entry of entries) {
          if (entry.action !== 'create' && entry.action !== 'overwrite') {
            continue;
          }
          await writeBinaryFile(safeResolveWithin(targetPath, entry.path, 'sync.push'), next.get(entry.path)!);
        }
      } finally {
        await releaseLock(lock, lockPath);
      }
    }
    return result;
  });
}

// ===== pull（含快照） =====

async function hashPath(targetPath: string): Promise<string | null> {
  try {
    const stat = await fs.stat(targetPath);
    const hash = crypto.createHash('sha256');
    async function walk(dir: string, rel: string): Promise<void> {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        hash.update(childRel);
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, childRel);
        } else {
          hash.update(await fs.readFile(full));
        }
      }
    }
    if (stat.isDirectory()) {
      await walk(targetPath, '');
    } else {
      hash.update(await fs.readFile(targetPath));
    }
    return hash.digest('hex');
  } catch {
    return null;
  }
}

async function snapshotPreImage(snapshotRoot: string, root: string, absTarget: string): Promise<SnapshotRecord> {
  const relPath = toPosix(path.relative(root, absTarget));
  safeResolveWithin(root, relPath, 'sync.snapshot');
  const prePath = path.join(snapshotRoot, 'files', relPath);
  const existed = await pathExists(absTarget);
  let preType: SnapshotRecord['preType'] = null;
  if (existed) {
    const stat = await fs.stat(absTarget);
    preType = stat.isDirectory() ? 'directory' : 'file';
    if (preType === 'directory') {
      await copyDirectorySafe(absTarget, prePath);
    } else {
      await copyFileSafe(absTarget, prePath);
    }
  }
  return { relPath, existed, preType, postHash: null };
}

export async function syncPull(opts: SyncOptions): Promise<SyncPullResult> {
  return withTempDir(async (tmp) => {
    const bundleDir = await materializeBundle(opts.target, tmp);
    const allowOverwrite = opts.overwrite || opts.backup;
    const plan = await planInstall(bundleDir, opts.root, allowOverwrite);
    const encPath = path.join(bundleDir, ENC_ENV_FILENAME);
    const hasEnc = await pathExists(encPath);
    if (opts.withEnv && !hasEnc) {
      throw new Error(`SYNC_ENV_MISSING: bundle 中没有 ${ENC_ENV_FILENAME}；发起端需要先用 --with-env 推送`);
    }
    // 先在内存中解密：口令错误时直接失败，避免安装已落盘却缺少 .env 的半完成状态
    let envPlain: Buffer | undefined;
    if (opts.withEnv) {
      envPlain = decryptEnv(await fs.readFile(encPath), await resolvePassphrase());
    }
    const willWriteEnv = envPlain !== undefined;
    const result: SyncPullResult = {
      direction: 'pull',
      target: path.resolve(opts.target),
      applied: opts.apply,
      plan,
      withEnv: willWriteEnv,
      envWritten: false,
    };
    if (!opts.apply) {
      return result;
    }

    // 1) 先存 pre-image（安装前），任何一步失败都不会污染已完成的快照
    const toApply = plan.entries.filter((e) => e.action === 'create' || e.action === 'overwrite' || e.action === 'merge');
    const envTarget = path.join(opts.root, '.env');
    const snapshotRoot = path.join(opts.root, '.agentdock', 'sync-backups', timestamp());
    const records: SnapshotRecord[] = [];
    for (const entry of toApply) {
      records.push(await snapshotPreImage(snapshotRoot, opts.root, entry.to));
    }
    if (willWriteEnv) {
      records.push(await snapshotPreImage(snapshotRoot, opts.root, envTarget));
    }

    // 2) 安装（冲突项跳过），再按需解密 .env（0600 原子写）
    await installPackage(bundleDir, opts.root, allowOverwrite, false, 'skip');
    if (envPlain) {
      await writeBinaryFile(envTarget, envPlain, 0o600);
      result.envWritten = true;
    }

    // 3) 记录 post-hash，undo 据此判断「是否还是同步时写入的内容」
    if (records.length > 0) {
      for (const record of records) {
        record.postHash = await hashPath(path.join(opts.root, record.relPath));
      }
      await writeJsonFile(path.join(snapshotRoot, 'snapshot.json'), {
        createdAt: new Date().toISOString(),
        entries: records,
      });
      result.snapshotPath = snapshotRoot;
    }
    return result;
  });
}

// ===== status =====

function collectIds(manifest: AgentDockManifestV3): Set<string> {
  const ids = new Set<string>();
  for (const [agentName, domain] of Object.entries(manifest.agents)) {
    if (!domain) {
      continue;
    }
    for (const kind of DOMAIN_KINDS) {
      for (const entry of domain[kind]) {
        ids.add(`${agentName}:${kind}:${entry.id}`);
      }
    }
  }
  return ids;
}

export async function syncStatus(opts: SyncOptions): Promise<SyncStatusResult> {
  return withTempDir(async (tmp) => {
    const bundleDir = await materializeBundle(opts.target, tmp);
    const plan = await planInstall(bundleDir, opts.root, false);
    const { manifest: local } = await runScan({ agent: opts.agent, root: opts.root, out: path.join(tmp, 'scan') });
    const remote = JSON.parse(
      await fs.readFile(path.join(bundleDir, 'manifest.resolved.json'), 'utf8'),
    ) as AgentDockManifestV3;
    const localIds = collectIds(local);
    const remoteIds = collectIds(remote);
    let bundleCreatedAt: string | undefined;
    try {
      const meta = JSON.parse(await fs.readFile(path.join(bundleDir, SYNC_META_FILENAME), 'utf8')) as { createdAt?: string };
      bundleCreatedAt = meta.createdAt;
    } catch {
      bundleCreatedAt = undefined;
    }
    const count = (action: string) => plan.entries.filter((e) => e.action === action).length;
    return {
      direction: 'status',
      target: path.resolve(opts.target),
      bundleCreatedAt,
      localOnly: [...localIds].filter((id) => !remoteIds.has(id)).sort(),
      remoteOnly: [...remoteIds].filter((id) => !localIds.has(id)).sort(),
      plan: {
        create: count('create'),
        merge: count('merge'),
        skip: count('skip'),
        conflict: count('conflict'),
      },
    };
  });
}

// ===== undo =====

export async function syncUndo(root: string): Promise<SyncUndoResult> {
  const backupsRoot = path.join(root, '.agentdock', 'sync-backups');
  const dirs = await fs.readdir(backupsRoot, { withFileTypes: true }).catch(() => [] as never[]);
  const names = dirs
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();

  let snapshotRoot: string | undefined;
  for (const name of names) {
    const candidate = path.join(backupsRoot, name);
    if (await pathExists(path.join(candidate, 'snapshot.json'))) {
      snapshotRoot = candidate;
      break;
    }
  }
  if (!snapshotRoot) {
    throw new Error('SYNC_UNDO_EMPTY: 没有可回滚的同步快照（先执行一次 sync pull --apply）');
  }

  const snapshot = JSON.parse(
    await fs.readFile(path.join(snapshotRoot, 'snapshot.json'), 'utf8'),
  ) as { entries: SnapshotRecord[] };

  const restored: string[] = [];
  const removed: string[] = [];
  const skippedModified: string[] = [];
  for (const record of snapshot.entries) {
    const abs = safeResolveWithin(root, record.relPath, 'sync.undo');
    const currentHash = await hashPath(abs);
    // 一致性校验：同步后被用户改过的内容不动，避免回滚误伤
    if (record.postHash && currentHash !== record.postHash) {
      skippedModified.push(record.relPath);
      continue;
    }
    if (record.existed) {
      const pre = path.join(snapshotRoot, 'files', record.relPath);
      await fs.rm(abs, { recursive: true, force: true });
      if (record.preType === 'directory') {
        await copyDirectorySafe(pre, abs);
      } else {
        await copyFileSafe(pre, abs);
      }
      restored.push(record.relPath);
    } else {
      await fs.rm(abs, { recursive: true, force: true });
      removed.push(record.relPath);
    }
  }
  // 回滚成功后消费该快照：下次 undo 回退到更早一次同步，而不是重复回滚同一次
  await fs.rename(
    path.join(snapshotRoot, 'snapshot.json'),
    path.join(snapshotRoot, 'snapshot.consumed.json'),
  );
  return { snapshotPath: snapshotRoot, restored, removed, skippedModified };
}
