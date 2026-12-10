import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import packageJson from '../../package.json';
import { readZip } from '../utils/zip';
import { pathExists, mapWithConcurrency } from '../utils/fs';
import {
  signaturePathFor,
  verifySignature,
  type DetachedSignature,
  type SignatureVerification,
} from './signature';

/** `agentdock.lock.json` 文件名（位于包根目录）。 */
export const PACKAGE_LOCK_FILENAME = 'agentdock.lock.json';

export interface PackageLockFileEntry {
  /** 包内相对路径（posix 分隔符）。 */
  path: string;
  size: number;
  sha256: string;
}

export interface PackageLock {
  schemaVersion: 1;
  package: {
    name: string;
    version: string;
    project?: string;
  };
  source: {
    kind: 'scan';
    /** 扫描清单文件名（不记录本机绝对路径）。 */
    manifest: string;
    manifestSha256: string;
  };
  createdAt: string;
  agentdockVersion: string;
  files: PackageLockFileEntry[];
  /** 对全部文件（按路径排序）的聚合哈希，用于快速判断包是否被改动。 */
  aggregateSha256: string;
}

export interface PackageContents {
  kind: 'directory' | 'zip';
  /** posix 相对路径 → 内容。运行时锁文件（`.agentdock*.lock`）已排除。 */
  files: Map<string, Buffer>;
}

export function sha256Buffer(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** 按路径排序后聚合：`path\0sha256\n` 依次喂给 sha256。 */
export function computeAggregate(files: PackageLockFileEntry[]): string {
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hash = crypto.createHash('sha256');
  for (const file of sorted) {
    hash.update(`${file.path}\0${file.sha256}\n`);
  }
  return hash.digest('hex');
}

function isRuntimeLockFile(relPosix: string): boolean {
  return /^\.agentdock.*\.lock$/.test(path.posix.basename(relPosix));
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join(path.posix.sep);
}

/**
 * 列出包目录内的文件（posix 相对路径 + 绝对路径），按目录遍历顺序返回。
 * 跳过运行时锁文件与 `agentdock.lock.json` 自身，供 `pack` 流式打 zip 使用。
 */
export async function listPackageFiles(packageDir: string): Promise<{ rel: string; abs: string }[]> {
  const root = path.resolve(packageDir);
  const out: { rel: string; abs: string }[] = [];
  async function walk(rel: string): Promise<void> {
    const dirents = await fs.readdir(path.join(root, rel), { withFileTypes: true });
    for (const dirent of dirents) {
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        await walk(childRel);
      } else if (
        dirent.isFile()
        && !isRuntimeLockFile(childRel)
        && childRel !== PACKAGE_LOCK_FILENAME
      ) {
        out.push({ rel: childRel, abs: path.join(root, childRel) });
      }
    }
  }
  await walk('');
  return out;
}

/** 流式计算文件大小与 SHA-256，避免把大文件整体读进内存。 */
async function hashFile(absPath: string): Promise<{ size: number; sha256: string }> {
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(absPath)) {
    const buf = chunk as Buffer;
    size += buf.length;
    hash.update(buf);
  }
  return { size, sha256: hash.digest('hex') };
}

/**
 * 读取包的完整文件集合（目录或 .zip），供 verify / attest / pack(zip) 复用。
 * 运行时锁文件（`.agentdock*.lock`）不参与校验与打包。
 */
export async function readPackageContents(targetPath: string): Promise<PackageContents> {
  const resolved = path.resolve(targetPath);
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch {
    throw new Error(`PACKAGE_NOT_FOUND: ${resolved} 不存在`);
  }

  if (stat.isFile()) {
    if (!resolved.toLowerCase().endsWith('.zip')) {
      throw new Error(`PACKAGE_INVALID: ${resolved} 既不是目录也不是 .zip 包`);
    }
    const zip = readZip(await fs.readFile(resolved));
    const files = new Map<string, Buffer>();
    for (const [name, data] of zip) {
      if (!isRuntimeLockFile(name)) {
        files.set(name, data);
      }
    }
    return { kind: 'zip', files };
  }

  const files = new Map<string, Buffer>();
  const relativePaths: string[] = [];
  async function walk(rel: string): Promise<void> {
    const dirents = await fs.readdir(path.join(resolved, rel), { withFileTypes: true });
    for (const dirent of dirents) {
      const childRel = rel ? `${rel}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        await walk(childRel);
      } else if (dirent.isFile() && !isRuntimeLockFile(childRel)) {
        relativePaths.push(childRel);
      }
    }
  }
  await walk('');

  // 有界并发读取：一次几百 MB 的顺序读在 Windows 上会被单文件开销拖慢。
  const loaded = await mapWithConcurrency(relativePaths, 8, async (rel) => ({
    rel,
    data: await fs.readFile(path.join(resolved, rel)),
  }));
  for (const { rel, data } of loaded) {
    files.set(rel, data);
  }
  return { kind: 'directory', files };
}

function parsePackageMetadata(raw: string): PackageLock['package'] {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      name: typeof parsed.name === 'string' ? parsed.name : 'agentdock-package',
      version: typeof parsed.version === 'string' ? parsed.version : '0.0.0',
      project: typeof parsed.project === 'string' ? parsed.project : undefined,
    };
  } catch {
    // fall through to defaults
  }
  return { name: 'agentdock-package', version: '0.0.0' };
}

function readPackageMetadata(contents: PackageContents): PackageLock['package'] {
  const buf = contents.files.get('package.json');
  return buf ? parsePackageMetadata(buf.toString('utf8')) : { name: 'agentdock-package', version: '0.0.0' };
}

async function readPackageMetadataFromDir(packageDir: string): Promise<PackageLock['package']> {
  try {
    return parsePackageMetadata(await fs.readFile(path.join(path.resolve(packageDir), 'package.json'), 'utf8'));
  } catch {
    return { name: 'agentdock-package', version: '0.0.0' };
  }
}

export interface WritePackageLockInput {
  /** 扫描清单路径（只取文件名入库）。 */
  manifestPath: string;
  manifestSha256: string;
}

/**
 * 为已生成的安装包写 `agentdock.lock.json`：逐文件 SHA-256 + 聚合哈希。
 * lock 自身不参与哈希；`.agentdock*.lock` 运行时锁文件也不参与。
 *
 * 默认从磁盘**流式**计算每个文件的哈希（内存与包体积无关）；
 * `preloaded` 仅供已持有内存内容的调用方复用。
 */
export async function writePackageLock(
  packageDir: string,
  input: WritePackageLockInput,
  preloaded?: PackageContents,
): Promise<{ lock: PackageLock; lockPath: string }> {
  let files: PackageLockFileEntry[];
  let metadata: PackageLock['package'];

  if (preloaded) {
    files = [...preloaded.files.keys()]
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .filter((rel) => rel !== PACKAGE_LOCK_FILENAME)
      .map((rel) => {
        const data = preloaded.files.get(rel) as Buffer;
        return { path: rel, size: data.length, sha256: sha256Buffer(data) };
      });
    metadata = readPackageMetadata(preloaded);
  } else {
    const refs = (await listPackageFiles(packageDir))
      .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
    // 有界并发流式哈希：既不把整包读进内存，也不在大包上串行排队。
    files = await mapWithConcurrency(refs, 4, async (ref) => {
      const { size, sha256 } = await hashFile(ref.abs);
      return { path: ref.rel, size, sha256 };
    });
    metadata = await readPackageMetadataFromDir(packageDir);
  }

  const lock: PackageLock = {
    schemaVersion: 1,
    package: metadata,
    source: {
      kind: 'scan',
      manifest: path.basename(input.manifestPath),
      manifestSha256: input.manifestSha256,
    },
    createdAt: new Date().toISOString(),
    agentdockVersion: packageJson.version,
    files,
    aggregateSha256: computeAggregate(files),
  };

  const lockPath = path.join(path.resolve(packageDir), PACKAGE_LOCK_FILENAME);
  await fs.writeFile(lockPath, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
  return { lock, lockPath };
}

function assertValidLock(lock: PackageLock): void {
  if (!lock || lock.schemaVersion !== 1 || !Array.isArray(lock.files)) {
    throw new Error(
      `PACK_LOCK_INVALID: 不支持的 lock 结构（schemaVersion=${String((lock as { schemaVersion?: unknown })?.schemaVersion)}）`,
    );
  }
  const seen = new Set<string>();
  for (const file of lock.files) {
    if (
      typeof file.path !== 'string'
      || file.path.length === 0
      || file.path.startsWith('/')
      || /^[a-zA-Z]:/.test(file.path)
      || file.path.split('/').includes('..')
      || typeof file.size !== 'number'
      || typeof file.sha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(file.sha256)
    ) {
      throw new Error(`PACK_LOCK_INVALID: 非法的文件条目 ${JSON.stringify(file)}`);
    }
    if (seen.has(file.path)) {
      throw new Error(`PACK_LOCK_INVALID: 重复文件路径 ${file.path}`);
    }
    seen.add(file.path);
  }
}

export interface VerifyResult {
  targetPath: string;
  ok: boolean;
  /** lock 中登记并已比对的文件数。 */
  checked: number;
  missing: string[];
  modified: string[];
  /** 包内存在但 lock 未登记的文件（默认仅告警）。 */
  extra: string[];
  /** lock 自身的聚合哈希与文件列表不一致（lock 被改动/损坏）。 */
  lockCorrupt: boolean;
  /** 可选 detached 签名的校验结果（未提供时 present=false）。 */
  signature: SignatureVerification;
  strict: boolean;
}

/**
 * 按 `agentdock.lock.json` 校验一个目录或 .zip 包。
 * - 缺失 / 哈希不符 → 失败
 * - 多出未登记文件 → 默认告警；`strict` 时失败
 * - 存在 `.sig`（或显式传入签名路径）时一并验签
 * - lock 缺失或结构非法 → 抛错（命令层映射为稳定错误码）
 */
export async function verifyPackage(
  targetPath: string,
  strict = false,
  signaturePath?: string,
): Promise<VerifyResult> {
  const resolved = path.resolve(targetPath);
  // 目录包先确认 lock 存在再读内容：否则"忘记 pack"这种常见错误要先把整个包
  // （动辄几百 MB、几千个文件）读完才报错。
  if (!resolved.toLowerCase().endsWith('.zip')
    && !(await pathExists(path.join(resolved, PACKAGE_LOCK_FILENAME)))) {
    throw new Error(`VERIFY_LOCK_MISSING: ${resolved} 缺少 ${PACKAGE_LOCK_FILENAME}（请先执行 agentdock pack）`);
  }
  const contents = await readPackageContents(resolved);
  const lockBuf = contents.files.get(PACKAGE_LOCK_FILENAME);
  if (!lockBuf) {
    throw new Error(`VERIFY_LOCK_MISSING: ${resolved} 缺少 ${PACKAGE_LOCK_FILENAME}（请先执行 agentdock pack）`);
  }

  let lock: PackageLock;
  try {
    lock = JSON.parse(lockBuf.toString('utf8')) as PackageLock;
  } catch (error) {
    throw new Error(`PACK_LOCK_INVALID: ${PACKAGE_LOCK_FILENAME} 不是合法 JSON（${(error as Error).message}）`);
  }
  assertValidLock(lock);

  // 签名：显式路径优先；否则自动发现与包同级的 `<包>.sig`。
  let effectiveSignaturePath = signaturePath;
  if (!effectiveSignaturePath) {
    const sibling = signaturePathFor(resolved);
    if (await pathExists(sibling)) {
      effectiveSignaturePath = sibling;
    }
  }
  let signature: SignatureVerification = { present: false, valid: false };
  if (effectiveSignaturePath) {
    const sigPath = path.resolve(effectiveSignaturePath);
    let raw: string;
    try {
      raw = await fs.readFile(sigPath, 'utf8');
    } catch {
      throw new Error(`SIGNATURE_INVALID: 找不到签名文件 ${sigPath}`);
    }
    let parsed: DetachedSignature;
    try {
      parsed = JSON.parse(raw) as DetachedSignature;
    } catch {
      throw new Error(`SIGNATURE_INVALID: ${sigPath} 不是合法 JSON`);
    }
    signature = verifySignature(lockBuf, parsed);
  }

  const lockCorrupt = computeAggregate(lock.files) !== lock.aggregateSha256;
  const locked = new Map(lock.files.map((file) => [file.path, file] as const));
  const missing: string[] = [];
  const modified: string[] = [];

  for (const [rel, entry] of locked) {
    const data = contents.files.get(rel);
    if (!data) {
      missing.push(rel);
      continue;
    }
    if (data.length !== entry.size || sha256Buffer(data) !== entry.sha256) {
      modified.push(rel);
    }
  }

  const extra = [...contents.files.keys()]
    .filter((rel) => rel !== PACKAGE_LOCK_FILENAME && !locked.has(rel))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const signatureOk = !signature.present || signature.valid;
  const ok = missing.length === 0 && modified.length === 0 && !lockCorrupt && signatureOk && (!strict || extra.length === 0);

  return {
    targetPath: resolved,
    ok,
    checked: lock.files.length,
    missing,
    modified,
    extra,
    lockCorrupt,
    signature,
    strict,
  };
}
