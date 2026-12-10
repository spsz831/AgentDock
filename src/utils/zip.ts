import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { Transform, Writable, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

/**
 * 极简 zip 读写（无第三方依赖）。
 *
 * 写入使用 deflate(6) 压缩可压缩内容，对二进制/已压缩文件回退 store(0)，
 * 并自动选取较小的那个（绝不比 store 更大）。读取支持 store(0) 与 deflate(8)。
 * 仅面向 AgentDock 同步 bundle（文本/小文件），不支持 zip64、加密与分卷。
 *
 * 注意：产出采用固定的 DOS 时间（1980-01-01），保证同内容产物字节一致，
 * 便于 lock 文件与 zip 之间做校验。
 *
 * v1.9.7 起提供 `writeZipFile`：边读文件边压缩、边写目标文件，内存占用与包体积
 * 无关（只有固定大小的读缓冲），用于 `pack --zip` 打包大包时避免 OOM。
 */

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
// 1980-01-01 00:00:00，保证同内容产物字节一致
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

const DEFLATE_LEVEL = 6;
const IO_CHUNK = 1024 * 1024;

/** 已知不可再压缩的扩展名：直接 store，省掉 deflate CPU。 */
const STORED_EXTENSIONS = new Set([
  '.ttf', '.otf', '.woff', '.woff2',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.avif',
  '.pdf', '.zip', '.gz', '.tgz', '.7z', '.rar', '.tar',
  '.i8', '.bin', '.dat', '.pack', '.idx',
  '.exe', '.dll', '.so', '.dylib', '.node', '.wasm', '.class', '.jar',
  '.mp4', '.mov', '.avi', '.mkv', '.mp3', '.wav', '.flac', '.ogg',
  '.pyc', '.pyo', '.sqlite', '.sqlite3', '.db',
]);

function shouldDeflate(name: string): boolean {
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  return !STORED_EXTENSIONS.has(ext);
}

// ===== CRC32（增量 + Node 兼容）=====

let crcTable: Uint32Array | null = null;

function table(): Uint32Array {
  if (crcTable) {
    return crcTable;
  }
  const out = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    out[n] = c >>> 0;
  }
  crcTable = out;
  return out;
}

/** 标准 CRC32；`seed` 为上一次的返回值，可分段累加。 */
export function crc32Buffer(buf: Buffer, seed = 0): number {
  const t = table();
  let c = (seed ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buf.length; i += 1) {
    c = (t[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 对整块 Buffer 求 CRC32。优先用原生 `zlib.crc32`（Node >= 22.2 / 20.15），
 * 老版本 Node（含 18）回退到纯 JS 表实现，避免 `pack --zip` 直接崩溃。
 */
export function crc32(buf: Buffer): number {
  const native = (zlib as unknown as { crc32?: (data: Buffer, value?: number) => number }).crc32;
  return typeof native === 'function' ? native(buf) : crc32Buffer(buf);
}

// ===== 结构构建 =====

function buildLocalHeader(
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
  method: number,
  nameBuf: Buffer,
): Buffer {
  const header = Buffer.alloc(30 + nameBuf.length);
  header.writeUInt32LE(LOCAL_SIG, 0);
  header.writeUInt16LE(20, 4); // version needed
  header.writeUInt16LE(method === 8 ? 8 : 0, 6); // flags: bit 3 = deflate used
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(DOS_TIME, 10);
  header.writeUInt16LE(DOS_DATE, 12);
  header.writeUInt32LE(crc >>> 0, 14);
  header.writeUInt32LE(compressedSize, 18);
  header.writeUInt32LE(uncompressedSize, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28); // extra len
  nameBuf.copy(header, 30);
  return header;
}

function buildCentralHeader(
  crc: number,
  compressedSize: number,
  uncompressedSize: number,
  method: number,
  nameBuf: Buffer,
  offset: number,
): Buffer {
  const header = Buffer.alloc(46 + nameBuf.length);
  header.writeUInt32LE(CENTRAL_SIG, 0);
  header.writeUInt16LE(20, 4); // version made by
  header.writeUInt16LE(20, 6); // version needed
  header.writeUInt16LE(method === 8 ? 8 : 0, 8); // general purpose flag bit 3
  header.writeUInt16LE(method, 10);
  header.writeUInt16LE(DOS_TIME, 12);
  header.writeUInt16LE(DOS_DATE, 14);
  header.writeUInt32LE(crc >>> 0, 16);
  header.writeUInt32LE(compressedSize, 20);
  header.writeUInt32LE(uncompressedSize, 24);
  header.writeUInt16LE(nameBuf.length, 28);
  // extra/comment/disk/intAttr/extAttr 均为 0
  header.writeUInt32LE(offset, 42);
  nameBuf.copy(header, 46);
  return header;
}

function buildEocd(count: number, centralSize: number, centralStart: number): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(count, 8);
  eocd.writeUInt16LE(count, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralStart, 16);
  return eocd;
}

// ===== 内存版写入（小数据 / 测试基准）=====

/** 把若干文件打成 zip；key 为 posix 相对路径。 */
export function createZip(entries: Map<string, Buffer>): Buffer {
  if (entries.size > 0xffff) {
    throw new Error('ZIP_TOO_MANY_FILES: 超出 zip 单卷上限');
  }
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);

    // 先尝试 deflate；若收益不足（或文件不可压缩），则回退 store，绝不比 store 更大。
    let method = 0; // store
    let payload = data;
    if (shouldDeflate(name)) {
      let compressed: Buffer;
      try {
        compressed = zlib.deflateRawSync(data, { level: DEFLATE_LEVEL });
      } catch {
        compressed = data;
      }
      if (compressed.length < data.length) {
        method = 8;
        payload = compressed;
      }
    }

    const local = buildLocalHeader(crc, payload.length, data.length, method, nameBuf);
    locals.push(local, payload);

    const central = buildCentralHeader(crc, payload.length, data.length, method, nameBuf, offset);
    centrals.push(central);

    offset += local.length + payload.length;
  }

  const centralStart = offset;
  const centralBuf = Buffer.concat(centrals);
  return Buffer.concat([...locals, centralBuf, buildEocd(entries.size, centralBuf.length, centralStart)]);
}

// ===== 流式写入（pack --zip）=====

export interface ZipFileSource {
  /** zip 内路径（posix 分隔符）。 */
  name: string;
  /** 磁盘上的源文件绝对路径。 */
  absPath: string;
}

/** 把一行内容写到指定偏移（可能分多次写完）。 */
async function writeAt(handle: FileHandle, data: Buffer, position: number): Promise<void> {
  let written = 0;
  while (written < data.length) {
    const { bytesWritten } = await handle.write(data, written, data.length - written, position + written);
    written += bytesWritten;
  }
}

/** 计算 CRC 与原始大小的透传流。 */
class CrcCounter extends Transform {
  crc = 0;
  size = 0;

  _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.crc = crc32Buffer(chunk, this.crc);
    this.size += chunk.length;
    callback(null, chunk);
  }
}

/** 从固定偏移开始顺序写文件（自己维护游标，支持与 truncate 配合）。 */
class PositionalWriter extends Writable {
  pos: number;

  constructor(private readonly handle: FileHandle, start: number) {
    super();
    this.pos = start;
  }

  _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    const position = this.pos;
    this.pos = position + chunk.length;
    this.handle.write(chunk, 0, chunk.length, position)
      .then(() => callback(), (error: Error) => callback(error));
  }
}

async function streamRaw(
  handle: FileHandle,
  absPath: string,
  start: number,
): Promise<{ crc: number; size: number; end: number }> {
  const counter = new CrcCounter();
  const writer = new PositionalWriter(handle, start);
  await pipeline(createReadStream(absPath, { highWaterMark: IO_CHUNK }), counter, writer);
  return { crc: counter.crc, size: counter.size, end: writer.pos };
}

async function streamDeflate(
  handle: FileHandle,
  absPath: string,
  start: number,
): Promise<{ crc: number; uncompressedSize: number; end: number }> {
  const counter = new CrcCounter();
  const writer = new PositionalWriter(handle, start);
  await pipeline(
    createReadStream(absPath, { highWaterMark: IO_CHUNK }),
    counter,
    zlib.createDeflateRaw({ level: DEFLATE_LEVEL }),
    writer,
  );
  return { crc: counter.crc, uncompressedSize: counter.size, end: writer.pos };
}

/**
 * 流式把源文件打成 zip：逐一读取、压缩、写入目标文件，内存占用只与 IO 缓冲
 * 有关，与包体积无关。产出与 `createZip` 逐字节一致（同样的固定时间戳、
 * 同样的 deflate/store 选择规则）。
 */
export async function writeZipFile(outPath: string, sources: ZipFileSource[]): Promise<void> {
  if (sources.length > 0xffff) {
    throw new Error('ZIP_TOO_MANY_FILES: 超出 zip 单卷上限');
  }

  const handle = await fs.open(outPath, 'w');
  try {
    const centrals: Buffer[] = [];
    let offset = 0;

    for (const source of sources) {
      const nameBuf = Buffer.from(source.name, 'utf8');
      const headerOffset = offset;
      // 先占位写本地头，拿到 CRC/大小后再回填（保持无 data descriptor 的旧格式）。
      const placeholder = buildLocalHeader(0, 0, 0, 0, nameBuf);
      await writeAt(handle, placeholder, headerOffset);
      const dataStart = headerOffset + placeholder.length;

      let crc: number;
      let uncompressedSize: number;
      let compressedSize: number;
      let endPos: number;
      let method: number;

      if (shouldDeflate(source.name)) {
        const deflated = await streamDeflate(handle, source.absPath, dataStart);
        crc = deflated.crc;
        uncompressedSize = deflated.uncompressedSize;
        const deflatedSize = deflated.end - dataStart;
        if (deflatedSize < uncompressedSize) {
          method = 8;
          compressedSize = deflatedSize;
          endPos = deflated.end;
        } else {
          // 压缩没有收益：丢掉已写的 deflate 数据，改写原始内容。
          await handle.truncate(dataStart);
          const raw = await streamRaw(handle, source.absPath, dataStart);
          crc = raw.crc;
          uncompressedSize = raw.size;
          compressedSize = raw.size;
          endPos = raw.end;
          method = 0;
        }
      } else {
        const raw = await streamRaw(handle, source.absPath, dataStart);
        crc = raw.crc;
        uncompressedSize = raw.size;
        compressedSize = raw.size;
        endPos = raw.end;
        method = 0;
      }

      const local = buildLocalHeader(crc, compressedSize, uncompressedSize, method, nameBuf);
      await writeAt(handle, local, headerOffset);
      centrals.push(buildCentralHeader(crc, compressedSize, uncompressedSize, method, nameBuf, headerOffset));

      offset = endPos;
    }

    const centralStart = offset;
    const centralBuf = Buffer.concat(centrals);
    await writeAt(handle, centralBuf, centralStart);
    await writeAt(handle, buildEocd(sources.length, centralBuf.length, centralStart), centralStart + centralBuf.length);
  } finally {
    await handle.close();
  }
}

/** 读取 zip 为 文件映射（posix 相对路径 → 内容），目录项自动跳过。 */
export function readZip(buffer: Buffer): Map<string, Buffer> {
  // EOCD 至少 22 字节，注释最长 65535
  const scanStart = Math.max(0, buffer.length - 22 - 65535);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= scanStart; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error('ZIP_INVALID: 未找到 zip 结尾记录（文件损坏或不是 zip）');
  }

  const total = buffer.readUInt16LE(eocd + 10);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  const out = new Map<string, Buffer>();
  let cursor = cdOffset;

  for (let index = 0; index < total; index += 1) {
    if (buffer.readUInt32LE(cursor) !== CENTRAL_SIG) {
      throw new Error('ZIP_INVALID: 中央目录损坏');
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');

    if (!name.endsWith('/')) {
      if (buffer.readUInt32LE(localOffset) !== LOCAL_SIG) {
        throw new Error(`ZIP_INVALID: ${name} 的本地文件头损坏`);
      }
      const localNameLen = buffer.readUInt16LE(localOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const raw = buffer.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) {
        out.set(name, Buffer.from(raw));
      } else if (method === 8) {
        out.set(name, zlib.inflateRawSync(raw));
      } else {
        throw new Error(`ZIP_UNSUPPORTED: ${name} 使用了不支持的压缩方式 ${method}`);
      }
    }

    cursor += 46 + nameLen + extraLen + commentLen;
  }

  return out;
}
