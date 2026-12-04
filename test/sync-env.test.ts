import { afterEach, describe, expect, it } from 'vitest';
import { decryptEnv, encryptEnv, resolvePassphrase } from '../src/core/sync-env';

afterEach(() => {
  delete process.env.AGENTDOCK_SYNC_PASSPHRASE;
});

describe('sync env crypto', () => {
  it('加密/解密 roundtrip（含中文）', () => {
    const plain = Buffer.from('TOKEN=abc\n备注=中文\n', 'utf8');
    const blob = encryptEnv(plain, 'pass-123');

    expect(blob.includes(plain)).toBe(false);
    expect(decryptEnv(blob, 'pass-123').equals(plain)).toBe(true);
  });

  it('口令错误时解密失败', () => {
    const blob = encryptEnv(Buffer.from('A=1'), 'right');
    expect(() => decryptEnv(blob, 'wrong')).toThrow('SYNC_ENV_DECRYPT');
  });

  it('密文被篡改时解密失败', () => {
    const blob = encryptEnv(Buffer.from('A=1'), 'right');
    blob[blob.length - 1] ^= 0xff;
    expect(() => decryptEnv(blob, 'right')).toThrow('SYNC_ENV_DECRYPT');
  });

  it('格式错误直接拒绝', () => {
    expect(() => decryptEnv(Buffer.from('plain text'), 'x')).toThrow('SYNC_ENV_FORMAT');
  });

  it('非交互且未提供环境变量时报错；提供后直接使用', async () => {
    delete process.env.AGENTDOCK_SYNC_PASSPHRASE;
    await expect(resolvePassphrase()).rejects.toThrow('AGENTDOCK_SYNC_PASSPHRASE');

    process.env.AGENTDOCK_SYNC_PASSPHRASE = 'from-env';
    await expect(resolvePassphrase()).resolves.toBe('from-env');
  });
});
