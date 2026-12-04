import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensureDirectory, pathExists, writeBinaryFile } from '../utils/fs';

/** 默认私钥路径：`~/.agentdock/signing.key`（POSIX 下 0600）。 */
export const DEFAULT_KEY_PATH = path.join(os.homedir(), '.agentdock', 'signing.key');

export const SIGNATURE_SCHEMA_VERSION = 1;

export interface SigningKeyFile {
  version: 1;
  algorithm: 'ed25519';
  /** base64(SPKI DER)，可公开分发。 */
  publicKey: string;
  /** base64(PKCS8 DER)，绝不打印。 */
  privateKey: string;
  createdAt: string;
}

export interface DetachedSignature {
  schemaVersion: 1;
  algorithm: 'ed25519';
  /** base64(SPKI DER)，验签只需它，不依赖本机密钥环。 */
  publicKey: string;
  /** base64 签名值。 */
  signature: string;
  /** 被签名的文件名（固定为 agentdock.lock.json）。 */
  signedFile: string;
  /** 被签名内容的 SHA-256，便于快速判断“签的不是这个包”。 */
  lockSha256: string;
  createdAt: string;
}

export interface SignatureVerification {
  present: boolean;
  valid: boolean;
  fingerprint?: string;
  error?: string;
}

function importPrivateKey(base64: string): crypto.KeyObject {
  return crypto.createPrivateKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'pkcs8' });
}

function importPublicKey(base64: string): crypto.KeyObject {
  return crypto.createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });
}

/** 公钥指纹：SPKI DER 的 SHA-256 前 16 位 hex（只用于人眼核对）。 */
export function fingerprintOf(publicKeyBase64: string): string {
  const der = Buffer.from(publicKeyBase64, 'base64');
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16);
}

/** 默认签名文件路径：与包目录 / zip 同级，如 `pkg.sig`、`pkg.zip.sig`。 */
export function signaturePathFor(targetPath: string): string {
  return `${path.resolve(targetPath)}.sig`;
}

export async function generateSigningKey(
  keyPath = DEFAULT_KEY_PATH,
  force = false,
): Promise<{ keyPath: string; publicKey: string; fingerprint: string }> {
  const resolved = path.resolve(keyPath);
  if (!force && (await pathExists(resolved))) {
    throw new Error(`SIGN_KEY_EXISTS: ${resolved} 已存在（如需覆盖请加 --force）`);
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyBase64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const privateKeyBase64 = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

  const payload: SigningKeyFile = {
    version: 1,
    algorithm: 'ed25519',
    publicKey: publicKeyBase64,
    privateKey: privateKeyBase64,
    createdAt: new Date().toISOString(),
  };

  await ensureDirectory(path.dirname(resolved));
  await writeBinaryFile(resolved, Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8'), 0o600);

  return { keyPath: resolved, publicKey: publicKeyBase64, fingerprint: fingerprintOf(publicKeyBase64) };
}

export async function loadSigningKey(keyPath = DEFAULT_KEY_PATH): Promise<SigningKeyFile> {
  const resolved = path.resolve(keyPath);
  let raw: string;
  try {
    raw = await fs.readFile(resolved, 'utf8');
  } catch {
    throw new Error(`SIGN_KEY_MISSING: 未找到签名私钥 ${resolved}（先执行 agentdock keygen）`);
  }
  let parsed: SigningKeyFile;
  try {
    parsed = JSON.parse(raw) as SigningKeyFile;
  } catch {
    throw new Error(`SIGN_KEY_INVALID: ${resolved} 不是合法 JSON`);
  }
  if (parsed.version !== 1 || parsed.algorithm !== 'ed25519' || !parsed.publicKey || !parsed.privateKey) {
    throw new Error(`SIGN_KEY_INVALID: ${resolved} 不是受支持的 Ed25519 私钥文件`);
  }
  return parsed;
}

/** 对任意内容签名，返回 self-contained 的 detached 签名对象。 */
export function signBytes(content: Buffer, key: SigningKeyFile, signedFile: string): DetachedSignature {
  const privateKey = importPrivateKey(key.privateKey);
  const signature = crypto.sign(null, content, privateKey).toString('base64');
  return {
    schemaVersion: SIGNATURE_SCHEMA_VERSION,
    algorithm: 'ed25519',
    publicKey: key.publicKey,
    signature,
    signedFile,
    lockSha256: crypto.createHash('sha256').update(content).digest('hex'),
    createdAt: new Date().toISOString(),
  };
}

/** 仅用签名文件里自带的公钥验签，不读本机密钥环。 */
export function verifySignature(content: Buffer, signature: DetachedSignature): SignatureVerification {
  try {
    if (!signature || signature.schemaVersion !== SIGNATURE_SCHEMA_VERSION || signature.algorithm !== 'ed25519') {
      return { present: true, valid: false, error: '不支持的签名格式（schemaVersion/algorithm）' };
    }
    if (signature.lockSha256 !== crypto.createHash('sha256').update(content).digest('hex')) {
      return { present: true, valid: false, error: '被签名内容与签名记录不一致（lock 已被改动）' };
    }
    const publicKey = importPublicKey(signature.publicKey);
    const valid = crypto.verify(null, content, publicKey, Buffer.from(signature.signature, 'base64'));
    return {
      present: true,
      valid,
      fingerprint: fingerprintOf(signature.publicKey),
      error: valid ? undefined : '签名与公钥不匹配',
    };
  } catch (error) {
    return { present: true, valid: false, error: (error as Error).message };
  }
}
