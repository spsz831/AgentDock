import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli';
import { COMMAND_ERROR_CODES } from '../src/constants/command-error-codes';
import type { PackageLock } from '../src/core/package-lock';
import type { CommandJsonReport } from '../src/types/command-report';
import { readZip } from '../src/utils/zip';

/** YAML 单引号字符串保留 Windows 反斜杠，避免转义问题。 */
function yamlPath(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function makeFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-pack-'));
  const home = path.join(root, 'home');
  await fs.mkdir(path.join(home, '.claude', 'skills', 'demo'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude', 'skills', 'demo', 'SKILL.md'), '# demo skill\n', 'utf8');
  await fs.writeFile(path.join(home, '.claude', 'CLAUDE.md'), '# memory\n', 'utf8');
  await fs.writeFile(
    path.join(home, '.claude.json'),
    JSON.stringify(
      {
        mcpServers: {
          demo: {
            command: 'npx',
            args: ['-y', 'some-unpinned-pkg'],
            env: { GITHUB_TOKEN: 'ghp_REALVALUE1234567890' },
          },
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  const scanPath = path.join(root, 'agentdock.scan.yml');
  const out = path.join(root, 'pkg');
  await fs.writeFile(
    scanPath,
    [
      'version: 3',
      'project:',
      '  name: pack-demo',
      'agents:',
      '  claude:',
      '    mcp:',
      '      - id: claude-mcp-demo',
      '        kind: mcp',
      `        path: ${yamlPath(path.join(home, '.claude.json'))}`,
      '        ref: mcpServers.demo',
      '    skills:',
      '      - id: claude-skill-demo',
      '        kind: skill',
      `        path: ${yamlPath(path.join(home, '.claude', 'skills', 'demo'))}`,
      '    agents: []',
      '    plugins: []',
      '    hooks: []',
      '    memory:',
      '      - id: claude-memory',
      '        kind: memory',
      `        path: ${yamlPath(path.join(home, '.claude', 'CLAUDE.md'))}`,
      '    settings: []',
      'secrets: []',
      'outputs:',
      '  type: directory',
      `  path: ${yamlPath(out)}`,
    ].join('\n'),
    'utf8',
  );

  return { root, scanPath, out };
}

async function readLock(out: string): Promise<PackageLock> {
  return JSON.parse(await fs.readFile(path.join(out, 'agentdock.lock.json'), 'utf8')) as PackageLock;
}

describe('cli pack / verify / attest', () => {
  it('pack 产出 lock 与 zip，zip 可直接 verify', async () => {
    const { scanPath, out } = await makeFixture();

    const packed = await runCli(['pack', '--from-scan', scanPath, '--out', out, '--zip', '--json']);
    expect(packed.exitCode).toBe(0);
    expect(packed.stderr).toEqual([]);

    const payload = JSON.parse(packed.stdout[0] ?? '{}') as CommandJsonReport<{
      outputPath: string;
      lockPath: string;
      zipPath: string | null;
      fileCount: number;
      zipEntryCount: number | null;
    }>;
    expect(payload.command).toBe('pack');
    expect(payload.success).toBe(true);
    expect(payload.data.fileCount).toBeGreaterThan(0);
    expect(payload.data.zipEntryCount).toBe(payload.data.fileCount + 1);

    const lock = await readLock(out);
    expect(lock.schemaVersion).toBe(1);
    expect(lock.aggregateSha256).toMatch(/^[a-f0-9]{64}$/);
    const paths = lock.files.map((file) => file.path);
    expect(paths).toEqual(
      expect.arrayContaining(['manifest.resolved.json', 'meta/install-plan.json', '.env.example']),
    );
    expect(paths.some((file) => file.startsWith('payload/'))).toBe(true);

    const zip = readZip(await fs.readFile(`${out}.zip`));
    expect(zip.has('agentdock.lock.json')).toBe(true);
    const mcpPayload = zip.get('payload/sources/.agentdock-mcp.json')?.toString('utf8') ?? '';
    expect(mcpPayload).toContain('{{AGENTDOCK_');
    expect(mcpPayload).not.toContain('ghp_REALVALUE');

    const verified = await runCli(['verify', `${out}.zip`, '--json']);
    expect(verified.exitCode).toBe(0);
    const verifyPayload = JSON.parse(verified.stdout[0] ?? '{}') as CommandJsonReport<{
      ok: boolean;
      checked: number;
      extra: string[];
    }>;
    expect(verifyPayload.data.ok).toBe(true);
    expect(verifyPayload.data.checked).toBe(lock.files.length);
    expect(verifyPayload.data.extra).toEqual([]);
  });

  it('verify：改动/缺失失败，多余文件默认告警、--strict 失败', async () => {
    const { scanPath, out } = await makeFixture();
    await runCli(['pack', '--from-scan', scanPath, '--out', out]);

    const clean = await runCli(['verify', out, '--json']);
    expect(clean.exitCode).toBe(0);

    await fs.writeFile(path.join(out, 'extra.txt'), 'not-in-lock\n', 'utf8');
    const extra = await runCli(['verify', out, '--json']);
    expect(extra.exitCode).toBe(0);
    const extraPayload = JSON.parse(extra.stdout[0] ?? '{}') as CommandJsonReport<{ extra: string[] }>;
    expect(extraPayload.data.extra).toEqual(['extra.txt']);

    const strict = await runCli(['verify', out, '--strict', '--json']);
    expect(strict.exitCode).toBe(1);
    await fs.unlink(path.join(out, 'extra.txt'));

    const lock = await readLock(out);
    const memoryRel = lock.files.find((file) => file.path.endsWith('CLAUDE.md'))?.path;
    expect(memoryRel).toBeTruthy();
    const memoryAbs = path.join(out, ...(memoryRel as string).split('/'));
    await fs.appendFile(memoryAbs, 'tampered\n', 'utf8');

    const modified = await runCli(['verify', out, '--json']);
    expect(modified.exitCode).toBe(1);
    const modifiedPayload = JSON.parse(modified.stdout[0] ?? '{}') as CommandJsonReport<{
      modified: string[];
    }>;
    expect(modifiedPayload.data.modified).toContain(memoryRel);

    await fs.unlink(memoryAbs);
    const missing = await runCli(['verify', out, '--json']);
    expect(missing.exitCode).toBe(1);
    const missingPayload = JSON.parse(missing.stdout[0] ?? '{}') as CommandJsonReport<{
      missing: string[];
    }>;
    expect(missingPayload.data.missing).toContain(memoryRel);
  });

  it('verify：缺少 lock 时给出稳定错误码', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-nolock-'));
    const result = await runCli(['verify', dir, '--json']);
    expect(result.exitCode).toBe(1);
    const payload = JSON.parse(result.stdout[0] ?? '{}') as CommandJsonReport<unknown>;
    expect(payload.errors[0]?.code).toBe(COMMAND_ERROR_CODES.VERIFY_LOCK_MISSING);
  });

  it('attest：资产 / 密钥 / 供应链风险，--strict 在高风险时退出 2', async () => {
    const { root, scanPath, out } = await makeFixture();
    await runCli(['pack', '--from-scan', scanPath, '--out', out]);

    const result = await runCli(['attest', out, '--json']);
    expect(result.exitCode).toBe(0);
    const payload = JSON.parse(result.stdout[0] ?? '{}') as CommandJsonReport<{
      assets: { agent: string; counts: Record<string, number>; total: number }[];
      secrets: { placeholders: number; envExample: boolean; leaks: unknown[] };
      integrity: { lockPresent: boolean; verified: boolean };
      risks: { id: string; level: string }[];
      summary: { high: number; medium: number; low: number };
    }>;
    expect(payload.data.assets).toHaveLength(1);
    expect(payload.data.assets[0].agent).toBe('claude');
    expect(payload.data.assets[0].counts.memory).toBe(1);
    expect(payload.data.assets[0].counts.skills).toBe(1);
    expect(payload.data.assets[0].counts.mcp).toBe(1);
    expect(payload.data.secrets.placeholders).toBeGreaterThan(0);
    expect(payload.data.secrets.envExample).toBe(true);
    expect(payload.data.secrets.leaks).toEqual([]);
    expect(payload.data.integrity.lockPresent).toBe(true);
    expect(payload.data.integrity.verified).toBe(true);
    expect(payload.data.risks.some((risk) => risk.id === 'unpinned-npx' && risk.level === 'high')).toBe(true);

    const strict = await runCli(['attest', out, '--strict', '--json']);
    expect(strict.exitCode).toBe(2);

    const markdown = await runCli(['attest', out]);
    const text = markdown.stdout.join('\n');
    expect(markdown.exitCode).toBe(0);
    expect(text).toContain('资产清单');
    expect(text).toContain('unpinned-npx');
    expect(text).toContain('密钥处理');

    const mdPath = path.join(root, 'attest.md');
    const written = await runCli(['attest', out, '--out', mdPath]);
    expect(written.exitCode).toBe(0);
    expect(await fs.readFile(mdPath, 'utf8')).toContain('资产清单');

    const jsonPath = path.join(root, 'attest.json');
    const writtenJson = await runCli(['attest', out, '--json', '--out', jsonPath]);
    expect(writtenJson.exitCode).toBe(0);
    const saved = JSON.parse(await fs.readFile(jsonPath, 'utf8')) as CommandJsonReport<{ summary: unknown }>;
    expect(saved.command).toBe('attest');
    expect(saved.success).toBe(true);
  });
});
