import crypto from 'node:crypto';
import readline from 'node:readline';

/**
 * `--with-env` 的加密 .env 通道。
 * 格式：MAGIC(6) + salt(16) + iv(12) + authTag(16) + ciphertext
 * 算法：scrypt 派生密钥 + AES-256-GCM。
 * 红线：口令只来自交互输入或 AGENTDOCK_SYNC_PASSPHRASE，绝不写文件、不打印。
 */

const MAGIC = Buffer.from('ADENC1', 'utf8');
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const HEADER_LEN = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN;

export const ENC_ENV_FILENAME = '.env.agentdock.enc';

export function encryptEnv(plain: Buffer, passphrase: string): Buffer {
  if (!passphrase) {
    throw new Error('SYNC_PASSPHRASE: 口令不能为空');
  }
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), encrypted]);
}

export function decryptEnv(blob: Buffer, passphrase: string): Buffer {
  if (blob.length <= HEADER_LEN || !blob.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error(`SYNC_ENV_FORMAT: 不是有效的 ${ENC_ENV_FILENAME} 文件`);
  }
  const salt = blob.subarray(MAGIC.length, MAGIC.length + SALT_LEN);
  const iv = blob.subarray(MAGIC.length + SALT_LEN, MAGIC.length + SALT_LEN + IV_LEN);
  const tag = blob.subarray(HEADER_LEN - TAG_LEN, HEADER_LEN);
  const data = blob.subarray(HEADER_LEN);
  try {
    const key = crypto.scryptSync(passphrase, salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new Error('SYNC_ENV_DECRYPT: 解密失败（口令错误或文件已损坏）');
  }
}

/** 交互式读取口令（不回显）；仅在有 TTY 时调用。 */
function promptPassphrase(): Promise<string> {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write('同步口令（输入不回显）: ');
    // 屏蔽 readline 的所有回显，口令不会出现在终端或日志里
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {};
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      if (!answer) {
        reject(new Error('SYNC_PASSPHRASE: 口令不能为空'));
        return;
      }
      resolve(answer);
    });
  });
}

/** 口令来源优先级：环境变量 > 交互输入；非交互且无环境变量时直接报错。 */
export async function resolvePassphrase(): Promise<string> {
  const fromEnv = process.env.AGENTDOCK_SYNC_PASSPHRASE;
  if (fromEnv) {
    return fromEnv;
  }
  if (process.stdin.isTTY && process.stdout.isTTY) {
    return promptPassphrase();
  }
  throw new Error('SYNC_PASSPHRASE: 非交互环境请通过 AGENTDOCK_SYNC_PASSPHRASE 提供同步口令（口令不会写入任何文件）');
}
