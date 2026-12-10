import fs from 'node:fs/promises';
import path from 'node:path';
import { exportFromScan } from './scan-export';
import { listPackageFiles, PACKAGE_LOCK_FILENAME, sha256Buffer, writePackageLock } from './package-lock';
import { writeZipFile } from '../utils/zip';

export interface PackOptions {
  scanManifestPath: string;
  out: string;
  env?: string;
  overwrite?: boolean;
  /** 额外产出 `.zip`（与 out 同目录、同名）；包目录仍保留。 */
  zip?: boolean;
}

export interface PackResult {
  outputPath: string;
  lockPath: string;
  zipPath?: string;
  /** lock 中登记的文件数。 */
  fileCount: number;
  /** zip 内文件数（含 lock）。 */
  zipEntryCount?: number;
}

/**
 * `pack` = `export --from-scan` + `agentdock.lock.json`（逐文件 SHA-256 + 聚合哈希）
 * + 可选 `.zip`。包目录本身仍是 `install` / `sync` 直接可用的格式。
 */
export async function packFromScan(options: PackOptions): Promise<PackResult> {
  const manifestPath = path.resolve(options.scanManifestPath);
  const manifestSha256 = sha256Buffer(await fs.readFile(manifestPath));

  const exported = await exportFromScan({
    scanManifestPath: manifestPath,
    out: options.out,
    env: options.env,
    overwrite: options.overwrite,
  });

  // 只列文件清单（不读内容）：lock 逐文件流式哈希，zip 直接流式读取磁盘文件，
  // 内存占用与包体积无关，大包（数百 MB）也不再吃内存。
  const packageFiles = await listPackageFiles(exported.outputPath);

  const { lock, lockPath } = await writePackageLock(exported.outputPath, {
    manifestPath,
    manifestSha256,
  });

  let zipPath: string | undefined;
  let zipEntryCount: number | undefined;
  if (options.zip) {
    const trimmed = exported.outputPath.replace(/[\\/]+$/, '');
    zipPath = `${trimmed}.zip`;
    // lock 是最后写出的：把它作为最后一个条目，保证 zip 里就是刚生成的那一份。
    const sources = packageFiles.map((file) => ({ name: file.rel, absPath: file.abs }));
    sources.push({ name: PACKAGE_LOCK_FILENAME, absPath: lockPath });
    await writeZipFile(zipPath, sources);
    zipEntryCount = sources.length;
  }

  return {
    outputPath: exported.outputPath,
    lockPath,
    zipPath,
    fileCount: lock.files.length,
    zipEntryCount,
  };
}
