import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { assertTempPath, isTempPath } from '../scripts/e2e-guard';

describe('e2e 写路径守卫', () => {
  it('允许临时目录，拒绝仓库等真实目录', () => {
    const temp = path.join(os.tmpdir(), 'agentdock-guard');
    expect(isTempPath(temp)).toBe(true);
    expect(() => assertTempPath(temp, 'temp')).not.toThrow();

    const repo = path.resolve(__dirname, '..');
    expect(isTempPath(repo)).toBe(false);
    expect(() => assertTempPath(repo, 'repo')).toThrow(/不在临时目录/);
  });
});
