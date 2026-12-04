import fs from 'node:fs/promises';
import path from 'node:path';
import { exportFromScan } from './scan-export';
import { readPackageContents, sha256Buffer, writePackageLock } from './package-lock';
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

  const { lock, lockPath } = await writePackageLock(exported.outputPath, {
    manifestPath,
    manifestSha256,
  });

  let zipPath: string | undefined;
  let zipEntryCount: number | undefined;
  if (options.zip) {
    const trimmed = exported.outputPath.replace(/[\\/]+$/, '');
    zipPath = `${trimmed}.zip`;
    const contents = await readPackageContents(trimmed);
    await writeBinaryFile(zipPath, createZip(contents.files));
    zipEntryCount = contents.files.size;
  }

  return {
    outputPath: exported.outputPath,
    lockPath,
    zipPath,
    fileCount: lock.files.length,
    zipEntryCount,
  };
}
