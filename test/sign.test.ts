import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import { COMMAND_ERROR_CODES } from '../src/constants/command-error-codes';
import {
  readPackageContents,
  verifyPackage,
  writePackageLock,
} from '../src/core/package-lock';
import type { CommandJsonReport } from '../src/types/command-report';
import { writeBinaryFile } from '../src/utils/fs';
import { createZip } from '../src/utils/zip';

async function makePackage() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-sign-'));
  const dir = path.join(root, 'pkg');
  await fs.mkdir(path.join(dir, 'payload'), { recursive: true });
  await fs.mkdir(path.join(dir, 'meta'), { recursive: true });
  await fs.writeFile(path.join(dir, 'payload', 'a.txt'), 'hello\n', 'utf8');
  await fs.writeFile(
    path.join(dir, 'manifest.resolved.json'),
    JSON.stringify({ version: 3, project: { name: 'sign-demo' }, agents: {}, secrets: [], outputs: { type: 'directory', path: dir } }),
    'utf8',
  );
  await fs.writeFile(path.join(dir, 'meta', 'install-plan.json'), JSON.stringify({ sources: [], templates: [] }), 'utf8');
  await writePackageLock(dir, { manifestPath: path.join(root, 'scan.yml'), manifestSha256: '0'.repeat(64) });
  return { root, dir };
}

describe('cli keygen / sign / verify signature', () => {
  it('keygen 生成密钥，sign 后 verify 自动验签通过', async () => {
    const { root, dir } = await makePackage();
    const keyPath = path.join(root, 'signing.key');

    const keygen = await runCli(['keygen', '--out', keyPath, '--json']);
    expect(keygen.exitCode).toBe(0);
    const keyPayload = JSON.parse(keygen.stdout[0] ?? '{}') as CommandJsonReport<{ fingerprint: string }>;
    expect(keyPayload.data.fingerprint).toMatch(/^[a-f0-9]{16}$/);
    const keyFile = JSON.parse(await fs.readFile(keyPath, 'utf8')) as { privateKey: string; publicKey: string };
    expect(keyFile.privateKey.length).toBeGreaterThan(0);

    const sign = await runCli(['sign', dir, '--key', keyPath, '--json']);
    expect(sign.exitCode).toBe(0);
    const signPayload = JSON.parse(sign.stdout[0] ?? '{}') as CommandJsonReport<{
      signaturePath: string;
      fingerprint: string;
    }>;
    expect(signPayload.data.signaturePath).toBe(`${dir}.sig`);
    expect(signPayload.data.fingerprint).toBe(keyPayload.data.fingerprint);

    // 自动发现同级 <包>.sig
    const verify = await runCli(['verify', dir, '--json']);
    expect(verify.exitCode).toBe(0);
    const verifyPayload = JSON.parse(verify.stdout[0] ?? '{}') as CommandJsonReport<{
      signature: { present: boolean; valid: boolean; fingerprint: string };
    }>;
    expect(verifyPayload.data.signature).toMatchObject({ present: true, valid: true });
    expect(verifyPayload.data.signature.fingerprint).toBe(keyPayload.data.fingerprint);

    // 显式 --signature
    const explicit = await runCli(['verify', dir, '--signature', `${dir}.sig`, '--json']);
    expect(explicit.exitCode).toBe(0);
  });

  it('签名后改动 lock，verify 判定签名无效', async () => {
    const { root, dir } = await makePackage();
    const keyPath = path.join(root, 'signing.key');
    await runCli(['keygen', '--out', keyPath]);
    await runCli(['sign', dir, '--key', keyPath]);

    await fs.appendFile(path.join(dir, 'agentdock.lock.json'), '\n', 'utf8');

    const result = await runCli(['verify', dir, '--json']);
    expect(result.exitCode).toBe(1);
    const payload = JSON.parse(result.stdout[0] ?? '{}') as CommandJsonReport<{
      ok: boolean;
      signature: { present: boolean; valid: boolean };
    }>;
    expect(payload.data.ok).toBe(false);
    expect(payload.data.signature.present).toBe(true);
    expect(payload.data.signature.valid).toBe(false);
  });

  it('zip 包可签名并验签；私钥缺失返回稳定错误码', async () => {
    const { root, dir } = await makePackage();
    const keyPath = path.join(root, 'signing.key');
    await runCli(['keygen', '--out', keyPath]);

    const zipPath = `${dir}.zip`;
    const contents = await readPackageContents(dir);
    await writeBinaryFile(zipPath, createZip(contents.files));

    const sign = await runCli(['sign', zipPath, '--key', keyPath, '--json']);
    expect(sign.exitCode).toBe(0);
    expect((await fs.readFile(`${zipPath}.sig`, 'utf8')).length).toBeGreaterThan(0);

    const verify = await runCli(['verify', zipPath, '--json']);
    expect(verify.exitCode).toBe(0);

    const noKey = await runCli(['sign', dir, '--key', path.join(root, 'missing.key'), '--json']);
    expect(noKey.exitCode).toBe(1);
    const noKeyPayload = JSON.parse(noKey.stdout[0] ?? '{}') as CommandJsonReport<unknown>;
    expect(noKeyPayload.errors[0]?.code).toBe(COMMAND_ERROR_CODES.SIGN_KEY_MISSING);

    // 直接调用核心 API 确认 lock 本身仍一致（签名失败是独立的判定）
    const core = await verifyPackage(zipPath, false);
    expect(core.ok).toBe(true);
  });
});
