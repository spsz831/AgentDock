import { describe, expect, it } from 'vitest';
import {
  allocateSecretKey,
  collectSecrets,
  createSecretKeyRegistry,
  findSecretLeaks,
  isSensitiveEntry,
  maskSecretsInPlace,
  maskSecretsInText,
  type FoundSecret,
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

  it('ignores short sk- code identifiers and env-var placeholders', () => {
    expect(findSecretLeaks('sk-stack sk-usage sk-label sk-value sk-chart')).toEqual([]);
    expect(findSecretLeaks('Authorization: Bearer AGNES_API_KEY')).toEqual([]);
    expect(findSecretLeaks('Authorization: Bearer YOUR_TOKEN_HERE')).toEqual([]);
  });

  it('still flags long sk- tokens and real bearer values', () => {
    expect(findSecretLeaks('sk-ABCDEFGHIJKLMNOPQrstuvwxyz')).toHaveLength(1);
    expect(findSecretLeaks('Authorization: Bearer fixbearertoken000099')).toHaveLength(1);
  });
});

describe('numeric / boolean config values are not secrets', () => {
  it('skips token-named keys whose value is a plain number or boolean', () => {
    expect(isSensitiveEntry('CLAUDE_CODE_MAX_CONTEXT_TOKENS', '272000000000')).toBe(false);
    expect(isSensitiveEntry('CLAUDE_CODE_MAX_OUTPUT_TOKENS', '32000')).toBe(false);
    expect(isSensitiveEntry('DISABLE_TOKEN_REFRESH', 'true')).toBe(false);
    expect(isSensitiveEntry('API_KEY', '')).toBe(false);
    // 真实令牌仍然识别
    expect(isSensitiveEntry('GITHUB_TOKEN', 'ghp_REALVALUE1234567890')).toBe(true);
    expect(isSensitiveEntry('ANTHROPIC_AUTH_TOKEN', 'magpie-custom-secret-123')).toBe(true);
  });

  it('collectSecrets / maskSecretsInPlace keep numeric token settings intact', () => {
    const payload = {
      env: {
        CLAUDE_CODE_MAX_CONTEXT_TOKENS: '272000000000',
        CLAUDE_CODE_MAX_OUTPUT_TOKENS: '320000000000',
        ANTHROPIC_AUTH_TOKEN: 'magpie-custom-secret-123',
        GITHUB_TOKEN: 'ghp_REALVALUE1234567890',
      },
    };
    const found: FoundSecret[] = [];
    collectSecrets(payload, 'settings.json', found);
    expect(found.map((item) => item.key)).toEqual(['ANTHROPIC_AUTH_TOKEN', 'GITHUB_TOKEN']);

    const allocated = maskSecretsInPlace(payload, 'settings.json', 'claude');
    expect(allocated.map((item) => item.key)).toEqual([
      'AGENTDOCK_CLAUDE_ANTHROPIC_AUTH_TOKEN',
      'AGENTDOCK_CLAUDE_GITHUB_TOKEN',
    ]);
    expect(payload.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe('272000000000');
    expect(payload.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('320000000000');
    expect(payload.env.ANTHROPIC_AUTH_TOKEN).toBe('{{AGENTDOCK_CLAUDE_ANTHROPIC_AUTH_TOKEN}}');
    expect(payload.env.GITHUB_TOKEN).toBe('{{AGENTDOCK_CLAUDE_GITHUB_TOKEN}}');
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
