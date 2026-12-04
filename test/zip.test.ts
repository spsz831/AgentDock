import { describe, expect, it } from 'vitest';
import { createZip, readZip } from '../src/utils/zip';

describe('zip utils', () => {
  it('多文件 roundtrip（含中文、空文件、子目录）', () => {
    const entries = new Map<string, Buffer>([
      ['manifest.resolved.json', Buffer.from('{"version":3}', 'utf8')],
      ['payload/sources/.claude/技能/SKILL.md', Buffer.from('# 技能 内容', 'utf8')],
      ['empty.txt', Buffer.alloc(0)],
    ]);

    const zip = createZip(entries);
    const back = readZip(zip);

    expect([...back.keys()].sort()).toEqual([...entries.keys()].sort());
    for (const [name, data] of entries) {
      expect(back.get(name)!.equals(data)).toBe(true);
    }
  });

  it('同内容产物字节一致（固定时间戳）', () => {
    const entries = new Map<string, Buffer>([['a.txt', Buffer.from('a')]]);
    expect(createZip(entries).equals(createZip(entries))).toBe(true);
  });

  it('非 zip 输入报错', () => {
    expect(() => readZip(Buffer.from('not a zip file at all'))).toThrow('ZIP_INVALID');
  });
});
