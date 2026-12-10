import fs from 'node:fs/promises';
import path from 'node:path';
import { exportFromScan } from './scan-export';
import { PACKAGE_LOCK_FILENAME, readPackageContents, sha256Buffer, writePackageLock } from './package-lock';
import { createZip } from '../utils/zip';
import { writeBinaryFile } from '../utils/fs';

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

  // 包内容只读一次：lock 与 zip 共用同一份内存数据，
  // 避免"写完包 → 全量读一遍算哈希 → 再全量读一遍打 zip"。
  const contents = await readPackageContents(exported.outputPath);

  const { lock, lockPath } = await writePackageLock(exported.outputPath, {
    manifestPath,
    manifestSha256,
  }, contents);

  let zipPath: string | undefined;
  let zipEntryCount: number | undefined;
  if (options.zip) {
    const trimmed = exported.outputPath.replace(/[\\/]+$/, '');
    zipPath = `${trimmed}.zip`;
    // lock 是最后写出的：从磁盘读回（体积小），确保 zip 里就是刚生成的那一份。
    const zipFiles = new Map(contents.files);
    zipFiles.set(PACKAGE_LOCK_FILENAME, await fs.readFile(lockPath));
    await writeBinaryFile(zipPath, createZip(zipFiles));
    zipEntryCount = zipFiles.size;
  }

  return {
    outputPath: exported.outputPath,
    lockPath,
    zipPath,
    fileCount: lock.files.length,
    zipEntryCount,
  };
}
