/**
 * 测试全局清理。
 *
 * vitest 的 setupFiles 对每个测试文件执行一次。这里为每个文件创建专属临时根目录，
 * 并把 TEMP/TMP/TMPDIR 指向它，于是测试里的 `os.tmpdir()` 与 `fs.mkdtemp` 都会落在该目录内。
 * 文件结束（含断言失败）时整目录删除，避免在系统 TEMP 里留下残留。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdock-vitest-'));

// Node 的 os.tmpdir() 每次调用都会读取这些环境变量。
process.env.TEMP = root;
process.env.TMP = root;
process.env.TMPDIR = root;

/**
 * 先删掉目录树里的符号链接 / 目录联接。
 * Windows 的 junction 必须用 rmdir 删除，否则 fs.rmSync 会在其父目录上抛 ENOTEMPTY，
 * 整个清理随之失败（test/export.test.ts 就创建了 junction）。
 */
function removeLinks(dir: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const target = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      try {
        fs.rmdirSync(target);
      } catch {
        try {
          fs.unlinkSync(target);
        } catch {
          // 仍被占用，交给下面的 rmSync 尽力处理。
        }
      }
      continue;
    }
    if (entry.isDirectory()) {
      removeLinks(target);
    }
  }
}

afterAll(() => {
  try {
    removeLinks(root);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Windows 上偶发文件占用，忽略；残留目录名统一为 agentdock-vitest-*，可手动清理。
  }
});
