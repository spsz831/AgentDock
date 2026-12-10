import fs from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';
import picomatch from 'picomatch';

export function resolveFrom(baseDir: string, targetPath: string): string {
  return path.resolve(baseDir, targetPath);
}

/**
 * Resolve `relativeTarget` against `root` and assert the result stays within `root`.
 * Throws PATH_ESCAPE if it would escape (e.g. destination: ../../../etc/x). Blocks path traversal.
 */
export function safeResolveWithin(root: string, relativeTarget: string, label = 'path'): string {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, relativeTarget);
  const inside = resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep);
  if (!inside) {
    throw new Error(`PATH_ESCAPE: ${label} resolves outside the allowed root: ${relativeTarget}`);
  }
  return resolved;
}

/**
 * Acquire an exclusive lock file (O_EXCL). Retries until timeout, then throws LOCK_TIMEOUT.
 * Caller MUST call releaseLock in a finally block.
 */
export async function acquireLock(lockPath: string, timeoutMs = 10000, retryMs = 200): Promise<fs.FileHandle> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await fs.open(lockPath, 'wx');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        if (Date.now() >= deadline) {
          throw new Error(`LOCK_TIMEOUT: another agentdock process holds the lock at ${lockPath}`);
        }
        await new Promise((resolve) => setTimeout(resolve, retryMs));
        continue;
      }
      throw err;
    }
  }
}

export async function releaseLock(handle: fs.FileHandle, lockPath: string): Promise<void> {
  try {
    await handle.close();
  } catch {
    /* ignore */
  }
  try {
    await fs.rm(lockPath, { force: true });
  } catch {
    /* ignore */
  }
}

export async function ensureDirectory(dirPath: string): Promise<void> {
  await fs.mkdir(dirPath, { recursive: true });
}

export async function copyFileSafe(sourcePath: string, targetPath: string): Promise<void> {
  await ensureDirectory(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.copyFile(sourcePath, tmpPath);
  await fs.rename(tmpPath, targetPath);
}

export async function writeTextFile(targetPath: string, content: string): Promise<void> {
  await ensureDirectory(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, content, 'utf8');
  await fs.rename(tmpPath, targetPath);
}

interface WalkedFile {
  absolutePath: string;
  relativePath: string;
}

/**
 * Resolve a symlink target. Broken, cyclic or permission-denied links return
 * null so one bad link cannot abort a whole copy.
 */
async function resolveSymlinkTarget(sourcePath: string): Promise<{ resolvedPath: string; stat: Stats } | null> {
  try {
    const resolvedPath = await fs.realpath(sourcePath);
    const stat = await fs.stat(resolvedPath);
    return { resolvedPath, stat };
  } catch {
    return null;
  }
}

async function walkDirectoryWithSymlinkPolicy(
  currentPath: string,
  relativeBase: string,
  followSymlinks: boolean,
  visitedRealDirectories = new Set<string>(),
): Promise<WalkedFile[]> {
  const entries = await fs.readdir(currentPath, { withFileTypes: true });
  const files: WalkedFile[] = [];

  for (const entry of entries) {
    const sourcePath = path.join(currentPath, entry.name);
    const relativePath = path.join(relativeBase, entry.name).replace(/\\/g, '/');

    if (entry.isDirectory()) {
      files.push(...await walkDirectoryWithSymlinkPolicy(sourcePath, relativePath, followSymlinks, visitedRealDirectories));
      continue;
    }

    if (entry.isFile()) {
      files.push({ absolutePath: sourcePath, relativePath });
      continue;
    }

    if (!entry.isSymbolicLink()) {
      continue;
    }

    if (!followSymlinks) {
      continue;
    }

    const resolved = await resolveSymlinkTarget(sourcePath);
    if (!resolved) {
      continue;
    }
    const { resolvedPath, stat } = resolved;

    if (stat.isDirectory()) {
      if (visitedRealDirectories.has(resolvedPath)) {
        continue;
      }
      visitedRealDirectories.add(resolvedPath);
      files.push(...await walkDirectoryWithSymlinkPolicy(resolvedPath, relativePath, followSymlinks, visitedRealDirectories));
      continue;
    }

    if (stat.isFile()) {
      files.push({ absolutePath: resolvedPath, relativePath });
    }
  }

  return files;
}

export async function copyDirectoryFiltered(
  sourcePath: string,
  targetPath: string,
  include?: string[],
  exclude?: string[],
  followSymlinks = true,
): Promise<void> {
  const files = await walkDirectoryWithSymlinkPolicy(sourcePath, '', followSymlinks);
  const includePatterns = include?.length ? include : ['**/*'];
  const excludePatterns = exclude ?? [];
  const includeMatchers = includePatterns.map((pattern) => picomatch(pattern, { dot: true }));
  const excludeMatchers = excludePatterns.map((pattern) => picomatch(pattern, { dot: true }));

  for (const file of files) {
    const isIncluded = includeMatchers.some((matches) => matches(file.relativePath));
    const isExcluded = excludeMatchers.some((matches) => matches(file.relativePath));

    if (!isIncluded || isExcluded) {
      continue;
    }

    await copyFileSafe(file.absolutePath, path.join(targetPath, file.relativePath));
  }
}

export async function copyDirectorySafe(sourcePath: string, targetPath: string, followSymlinks = true): Promise<void> {
  await ensureDirectory(path.dirname(targetPath));
  await fs.cp(sourcePath, targetPath, { recursive: true, dereference: followSymlinks });
}

export async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function readJsonFile<T>(targetPath: string): Promise<T> {
  const content = await fs.readFile(targetPath, 'utf8');
  return JSON.parse(content) as T;
}

export async function writeJsonFile(targetPath: string, data: unknown): Promise<void> {
  await ensureDirectory(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await fs.rename(tmpPath, targetPath);
}

/**
 * 已知的二进制扩展名：这些文件不做文本扫描（正则不可能命中），导出时按字节直拷。
 * 只收录"确定不承载可读文本"的格式，避免误判导致漏检或漏迁移。
 */
const BINARY_EXTENSIONS = new Set([
  '.ttf', '.otf', '.woff', '.woff2',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.avif',
  '.pdf', '.zip', '.gz', '.tgz', '.7z', '.rar', '.tar',
  '.i8', '.bin', '.dat', '.pack', '.idx',
  '.exe', '.dll', '.so', '.dylib', '.node', '.wasm', '.class', '.jar',
  '.mp4', '.mov', '.avi', '.mkv', '.mp3', '.wav', '.flac', '.ogg',
  '.pyc', '.pyo', '.sqlite', '.sqlite3', '.db',
]);

/** 按扩展名判断是否为二进制文件。 */
export function isBinaryPath(targetPath: string): boolean {
  return BINARY_EXTENSIONS.has(path.extname(targetPath).toLowerCase());
}

/**
 * 无扩展名或扩展名未知时的兜底判断：前 4 KB 出现 NUL 字节即视为二进制。
 * 只读取调用方已拿到的 buffer，不额外产生 IO。
 */
export function looksBinary(buffer: Buffer): boolean {
  const limit = Math.min(buffer.length, 4096);
  for (let index = 0; index < limit; index += 1) {
    if (buffer[index] === 0) {
      return true;
    }
  }
  return false;
}

/**
 * 可再生产物：VCS 元数据、依赖目录、解释器/测试缓存。
 * 它们不影响迁移后的可用性，但会显著放大包体积与每文件开销。
 */
const REGENERABLE_DIRS = new Set([
  '.git', '.hg', '.svn',
  'node_modules', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache',
  '.venv', 'venv', '.tox',
]);
const REGENERABLE_FILES = new Set(['.DS_Store', 'Thumbs.db']);

/** 目录项是否属于"可再生产物"（导出时跳过）。 */
export function isRegenerableEntry(name: string, isDirectory: boolean): boolean {
  if (isDirectory) {
    return REGENERABLE_DIRS.has(name);
  }
  return REGENERABLE_FILES.has(name) || name.endsWith('.pyc') || name.endsWith('.pyo');
}

/**
 * 受控并发 map：保持返回顺序不变，同时在飞的任务数不超过 `limit`。
 * 用于把"逐文件 IO"的串行等待换成有界并发（文件打开数受控）。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (items.length === 0) {
    return results;
  }
  let cursor = 0;
  const size = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: size }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** 二进制版原子写：tmp + rename。 */
export async function writeBinaryFile(targetPath: string, data: Buffer, mode?: number): Promise<void> {
  await ensureDirectory(path.dirname(targetPath));
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, data, mode === undefined ? {} : { mode });
  await fs.rename(tmpPath, targetPath);
}
