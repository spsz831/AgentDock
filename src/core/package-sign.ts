import path from 'node:path';
import { readPackageContents, PACKAGE_LOCK_FILENAME } from './package-lock';
import {
  DEFAULT_KEY_PATH,
  fingerprintOf,
  loadSigningKey,
  signBytes,
  signaturePathFor,
} from './signature';
import { writeTextFile } from '../utils/fs';

export interface SignOptions {
  /** 私钥路径，默认 `~/.agentdock/signing.key`。 */
  keyPath?: string;
  /** 签名文件输出路径，默认 `<包>.sig`。 */
  signaturePath?: string;
}

export interface SignResult {
  signaturePath: string;
  fingerprint: string;
}

/**
 * 对包的 `agentdock.lock.json` 做 detached Ed25519 签名。
 * 目录与 zip 都支持（zip 内的 lock 在内存中读取），私钥不落包、不打印。
 */
export async function signPackage(targetPath: string, options: SignOptions = {}): Promise<SignResult> {
  const resolved = path.resolve(targetPath);
  const contents = await readPackageContents(resolved);
  const lockBytes = contents.files.get(PACKAGE_LOCK_FILENAME);
  if (!lockBytes) {
    throw new Error(
      `VERIFY_LOCK_MISSING: ${resolved} 缺少 ${PACKAGE_LOCK_FILENAME}（签名的对象是 lock；先执行 agentdock pack）`,
    );
  }

  const key = await loadSigningKey(options.keyPath ?? DEFAULT_KEY_PATH);
  const signature = signBytes(lockBytes, key, PACKAGE_LOCK_FILENAME);
  const out = path.resolve(options.signaturePath ?? signaturePathFor(resolved));
  await writeTextFile(out, `${JSON.stringify(signature, null, 2)}\n`);

  return { signaturePath: out, fingerprint: fingerprintOf(key.publicKey) };
}
