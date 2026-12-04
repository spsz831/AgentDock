import { describe, expect, it } from 'vitest';
import { findSecretLeaks, maskSecretsInText } from '../src/scanners/sensitive';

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
