import { describe, expect, it } from 'vitest';
import pkg from '../package.json';
import { runCli } from '../src/cli';

describe('cli basics', () => {
  it('prints usage and exits 0 for --help', async () => {
    const result = await runCli(['--help']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toHaveLength(0);
    expect(result.stdout.join('\n')).toContain('agentdock');
    expect(result.stdout.join('\n')).toContain('fix');
    expect(result.stdout.join('\n')).toContain('repair');
  });

  it('prints the package version for --version', async () => {
    const result = await runCli(['--version']);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toHaveLength(0);
    expect(result.stdout.join('\n')).toContain(pkg.version);
  });

  it('keeps a non-zero exit code for unknown commands', async () => {
    const result = await runCli(['does-not-exist']);

    expect(result.exitCode).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
  });
});
