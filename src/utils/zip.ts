import zlib from 'node:zlib';

/**
 * 极简 zip 读写（无第三方依赖）。
 *
 * 写入使用 deflate(8) 压缩可压缩内容，对二进制/已压缩文件回退 store(0)，
 * 并自动选取较小的那个（绝不比 store 更大）。读取支持 store(0) 与 deflate(8)。
 * 仅面向 AgentDock 同步 bundle（文本/小文件），不支持 zip64、加密与分卷。
 *
 * 注意：产出采用固定的 DOS 时间（1980-01-01），保证同内容产物字节一致，
 * 便于 lock 文件与 zip 之间做校验。
 */

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
// 1980-01-01 00:00:00，保证同内容产物字节一致
const DOS_TIME = 0;
const DOS_DATE = 0x0021;

const DEFLATE_LEVEL = 6;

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

export function crc32(buf: Buffer): number {
  return zlib.crc32(buf);
}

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

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(method === 8 ? 8 : 0, 6); // flags: bit 3 = deflate used
    local.writeUInt16LE(method, 8); // method
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18); // compressed size
    local.writeUInt32LE(data.length, 22);   // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra len
    locals.push(local, nameBuf, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIG, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(method === 8 ? 8 : 0, 8); // general purpose flag bit 3
    central.writeUInt16LE(method, 10); // method
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(payload.length, 20); // compressed size
    central.writeUInt32LE(data.length, 24);   // uncompressed size
    central.writeUInt16LE(nameBuf.length, 28);
    // extra/comment/disk/intAttr/extAttr 均为 0
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += 30 + nameBuf.length + payload.length;
  }

  const centralStart = offset;
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(entries.size, 8);
  eocd.writeUInt16LE(entries.size, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(centralStart, 16);

  return Buffer.concat([...locals, centralBuf, eocd]);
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
