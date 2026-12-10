import { describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createZip, readZip, writeZipFile } from '../src/utils/zip';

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

  it('writeZipFile 流式产出与 createZip 逐字节一致', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdock-zip-'));
    try {
      const files: [string, Buffer][] = [
        ['a.txt', Buffer.from('hello 世界\n'.repeat(100))],
        ['empty.txt', Buffer.alloc(0)],
        // .dat 属于已知不可压缩扩展名，走 store
        ['bin.dat', Buffer.from([0, 1, 2, 3, 255, 254, 0, 0])],
        // .txt 会先尝试 deflate，但随机内容无收益 → 回退 store（truncate + 重写）
        ['random.txt', Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 2654435761) % 256))],
        ['nested/中文.md', Buffer.from('# 标题\n')],
      ];
      const entries = new Map<string, Buffer>(files);
      for (const [rel, data] of files) {
        const abs = path.join(dir, ...rel.split('/'));
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, data);
      }

      const out = path.join(dir, 'out.zip');
      await writeZipFile(out, files.map(([rel]) => ({ name: rel, absPath: path.join(dir, ...rel.split('/')) })));
      const streamed = await fs.readFile(out);

      // 与内存版 createZip 逐字节一致（固定时间戳 + 相同的 deflate/store 规则）
      expect(streamed.equals(createZip(entries))).toBe(true);

      const back = readZip(streamed);
      expect([...back.keys()].sort()).toEqual([...entries.keys()].sort());
      for (const [rel, data] of files) {
        expect(back.get(rel)!.equals(data), rel).toBe(true);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
