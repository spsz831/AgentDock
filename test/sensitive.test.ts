import { describe, expect, it } from 'vitest';
import {
  allocateSecretKey,
  createSecretKeyRegistry,
  findSecretLeaks,
  maskSecretsInPlace,
  maskSecretsInText,
} from '../src/scanners/sensitive';

describe('sensitive free-text detection', () => {
  it('ignores documentation phrases like "bearer token(s)"', () => {
    expect(findSecretLeaks('commit bearer tokens\nor bearer token if configured')).toEqual([]);
  });

  it('masks lowercase bearer tokens using the original text match', () => {
    const out = maskSecretsInText('Authorization: bearer abcdefgh12345', 'claude', []);

    expect(out).not.toContain('abcdefgh12345');
    expect(findSecretLeaks(out)).toEqual([]);
  });
});

describe('secret placeholder key allocation (duplicate leaf keys)', () => {
  it('shares one key for identical values and disambiguates conflicting values', () => {
    const registry = createSecretKeyRegistry();

    expect(allocateSecretKey(registry, 'AGENTDOCK_CLAUDE_GITHUB_TOKEN', 'ghp_aaaaaaaaaaaa1')).toBe('AGENTDOCK_CLAUDE_GITHUB_TOKEN');
    // 同值 → 复用同一占位符（一处填写，处处生效）。
    expect(allocateSecretKey(registry, 'AGENTDOCK_CLAUDE_GITHUB_TOKEN', 'ghp_aaaaaaaaaaaa1')).toBe('AGENTDOCK_CLAUDE_GITHUB_TOKEN');
    // 异值 → _2 消歧；再遇同值也复用 _2。
    expect(allocateSecretKey(registry, 'AGENTDOCK_CLAUDE_GITHUB_TOKEN', 'ghp_bbbbbbbbbbbb2')).toBe('AGENTDOCK_CLAUDE_GITHUB_TOKEN_2');
    expect(allocateSecretKey(registry, 'AGENTDOCK_CLAUDE_GITHUB_TOKEN', 'ghp_bbbbbbbbbbbb2')).toBe('AGENTDOCK_CLAUDE_GITHUB_TOKEN_2');
    // 第三个不同值 → _3。
    expect(allocateSecretKey(registry, 'AGENTDOCK_CLAUDE_GITHUB_TOKEN', 'ghp_cccccccccccc3')).toBe('AGENTDOCK_CLAUDE_GITHUB_TOKEN_3');
  });

  it('disambiguates same-leaf tokens across MCP servers in one shared registry run', () => {
    // 两个 MCP 各带同名 env 键但值不同：跨调用共享 registry 时必须得到不同占位符。
    const registry = createSecretKeyRegistry();
    const serverA = { env: { GITHUB_TOKEN: 'ghp_aaaaaaaaaaaaaaaaaaaaaaaa1' } };
    const serverB = { env: { GITHUB_TOKEN: 'ghp_bbbbbbbbbbbbbbbbbbbbbbbb2' } };

    const first = maskSecretsInPlace(serverA, 'home/.claude.json#mcpServers.github', 'claude', undefined, undefined, registry);
    const second = maskSecretsInPlace(serverB, 'home/.claude.json#mcpServers.slack', 'claude', undefined, undefined, registry);

    expect((serverA as { env: { GITHUB_TOKEN: string } }).env.GITHUB_TOKEN).toBe('{{AGENTDOCK_CLAUDE_GITHUB_TOKEN}}');
    expect((serverB as { env: { GITHUB_TOKEN: string } }).env.GITHUB_TOKEN).toBe('{{AGENTDOCK_CLAUDE_GITHUB_TOKEN_2}}');
    expect(first.map((item) => item.key)).toEqual(['AGENTDOCK_CLAUDE_GITHUB_TOKEN']);
    expect(second.map((item) => item.key)).toEqual(['AGENTDOCK_CLAUDE_GITHUB_TOKEN_2']);
  });

  it('returns allocated keys so callers can rebuild .env.example consistently', () => {
    const allocated = maskSecretsInPlace({ env: { API_KEY: 'sk-ant-aaaaaaaaaaaaaaaa1' } }, 'p#mcpServers.jimeng', 'claude');
    expect(allocated).toEqual([
      { key: 'AGENTDOCK_CLAUDE_API_KEY', sample: 'sk-a****aaa1', source: 'p#mcpServers.jimeng.env.API_KEY' },
    ]);
  });
});
