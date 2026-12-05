import { parse as parseToml } from 'smol-toml';
import YAML from 'yaml';
import type { SnapshotDiffData, SnapshotDiffEntry } from '../manifest/types';

/**
 * 快照比对（v1.2）。
 * 按 JSON / TOML 路径展开后逐键比较，值统一脱敏且截断，
 * 避免把令牌原文打印到终端或 CI 日志。
 */

const SENSITIVE_PATH = /(token|secret|passw|api[_-]?key|auth|credential|cookie)/i;
const MAX_VALUE_LENGTH = 120;

/** 去掉 JSONC 注释与尾随逗号，且不破坏字符串内容。 */
function stripJsonc(text: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const next = text[index + 1];

    if (lineComment) {
      if (char === '\n') {
        lineComment = false;
        out += char;
      }
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      out += char;
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      index += 1;
      continue;
    }
    out += char;
  }

  // 去尾随逗号（同样跳过字符串）
  let cleaned = '';
  inString = false;
  escaped = false;
  for (let index = 0; index < out.length; index += 1) {
    const char = out[index];
    if (inString) {
      cleaned += char;
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      cleaned += char;
      continue;
    }
    if (char === ',') {
      let lookahead = index + 1;
      while (lookahead < out.length && /\s/.test(out[lookahead])) {
        lookahead += 1;
      }
      if (out[lookahead] === '}' || out[lookahead] === ']') {
        continue;
      }
    }
    cleaned += char;
  }
  return cleaned;
}

/** 解析配置文件为对象；解析失败或非结构化格式返回 null。 */
export function parseConfigObject(relPath: string, text: string): unknown | null {
  try {
    if (relPath.endsWith('.jsonc')) {
      return JSON.parse(stripJsonc(text));
    }
    if (relPath.endsWith('.json')) {
      return JSON.parse(text);
    }
    if (relPath.endsWith('.toml')) {
      return parseToml(text);
    }
    if (relPath.endsWith('.yml') || relPath.endsWith('.yaml')) {
      return YAML.parse(text);
    }
  } catch {
    return null;
  }
  return null;
}

function flatten(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (Array.isArray(value)) {
    if (value.length === 0) {
      out.set(prefix, []);
    }
    value.forEach((item, index) => flatten(item, `${prefix}[${index}]`, out));
    return;
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length === 0) {
      out.set(prefix, {});
    }
    for (const key of keys) {
      const child = (value as Record<string, unknown>)[key];
      flatten(child, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  out.set(prefix, value);
}

function mask(text: string): string {
  if (text.length <= 8) {
    return '****';
  }
  return `${text.slice(0, 4)}****${text.slice(-4)}`;
}

function renderValue(pathKey: string, value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  if (SENSITIVE_PATH.test(pathKey)) {
    return mask(text);
  }
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH - 3)}...` : text;
}

export interface BuildSnapshotDiffParams {
  /** 快照标识（展示用）。 */
  from: string;
  /** 目标标识（展示用），通常为 current。 */
  to: string;
  files: string[];
  before: Map<string, Buffer>;
  after: Map<string, Buffer>;
}

export function buildSnapshotDiff(params: BuildSnapshotDiffParams): SnapshotDiffData {
  const changes: SnapshotDiffEntry[] = [];

  for (const relPath of [...params.files].sort()) {
    const beforeText = params.before.get(relPath)?.toString('utf8');
    const afterText = params.after.get(relPath)?.toString('utf8');
    const beforeObj = beforeText === undefined ? undefined : parseConfigObject(relPath, beforeText);
    const afterObj = afterText === undefined ? undefined : parseConfigObject(relPath, afterText);

    if ((beforeText !== undefined && beforeObj === null) || (afterText !== undefined && afterObj === null)) {
      if (beforeText !== afterText) {
        changes.push({
          path: relPath,
          change: beforeText === undefined ? 'added' : afterText === undefined ? 'removed' : 'modified',
          note: '配置解析失败，按整文件比较',
        });
      }
      continue;
    }

    const flatBefore = new Map<string, unknown>();
    const flatAfter = new Map<string, unknown>();
    if (beforeObj !== undefined) {
      flatten(beforeObj, '', flatBefore);
    }
    if (afterObj !== undefined) {
      flatten(afterObj, '', flatAfter);
    }

    const keys = [...new Set([...flatBefore.keys(), ...flatAfter.keys()])].sort();
    for (const key of keys) {
      const hasBefore = flatBefore.has(key);
      const hasAfter = flatAfter.has(key);
      const pathKey = key ? `${relPath}#${key}` : relPath;

      if (hasBefore && !hasAfter) {
        changes.push({ path: pathKey, change: 'removed', before: renderValue(key, flatBefore.get(key)) });
        continue;
      }
      if (!hasBefore && hasAfter) {
        changes.push({ path: pathKey, change: 'added', after: renderValue(key, flatAfter.get(key)) });
        continue;
      }
      const beforeValue = flatBefore.get(key);
      const afterValue = flatAfter.get(key);
      if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
        changes.push({
          path: pathKey,
          change: 'modified',
          before: renderValue(key, beforeValue),
          after: renderValue(key, afterValue),
        });
      }
    }
  }

  const added = changes.filter((item) => item.change === 'added').length;
  const removed = changes.filter((item) => item.change === 'removed').length;
  const modified = changes.filter((item) => item.change === 'modified').length;

  return {
    from: params.from,
    to: params.to,
    files: [...params.files].sort(),
    changes,
    summary: `${added} 新增 / ${removed} 删除 / ${modified} 修改`,
  };
}
