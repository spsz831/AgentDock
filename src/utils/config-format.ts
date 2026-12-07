/**
 * 结构化配置格式的统一解析 / 序列化（v1.4）。
 *
 * 语义化迁移需要同时处理 JSON、JSONC、YAML、TOML 四种格式：
 * - `scan` 按工具声明的格式读取 MCP / settings；
 * - `export` 脱敏后按原格式重新序列化；
 * - `install` 合并到目标文件时也按目标扩展名保留格式。
 *
 * JSONC 只支持读取（写回为标准 JSON），避免发明注释保留逻辑。
 */

import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import YAML from 'yaml';

import type { AgentConfigKind } from '../agents/registry';
export type ConfigKind = AgentConfigKind;

/** 去掉 JSONC 注释与尾随逗号，且不破坏字符串内容。 */
export function stripJsonc(text: string): string {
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

/** 按文件扩展名推断配置格式；未知扩展名视为纯文本。 */
export function kindFromPath(filePath: string): ConfigKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.jsonc')) return 'jsonc';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.toml')) return 'toml';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  return 'text';
}

/** 按格式解析文本；解析失败时抛出原始错误，由调用方决定如何处理。 */
export function parseStructured(kind: ConfigKind, text: string): unknown {
  switch (kind) {
    case 'json':
      return JSON.parse(text);
    case 'jsonc':
      return JSON.parse(stripJsonc(text));
    case 'toml':
      return parseToml(text);
    case 'yaml':
      return YAML.parse(text);
    default:
      throw new Error(`CONFIG_FORMAT_UNSUPPORTED: ${kind}`);
  }
}

/** 按格式序列化；JSONC 统一写回标准 JSON（不保留注释）。 */
export function stringifyStructured(kind: ConfigKind, data: unknown): string {
  switch (kind) {
    case 'toml':
      return stringifyToml(data as Record<string, unknown>);
    case 'yaml':
      return YAML.stringify(data);
    case 'json':
    case 'jsonc':
      return `${JSON.stringify(data, null, 2)}\n`;
    default:
      throw new Error(`CONFIG_FORMAT_UNSUPPORTED: ${kind}`);
  }
}

/** 解析失败返回 null（供快照 / 差异这类“尽力而为”场景使用）。 */
export function parseConfigObjectSafe(
  relPath: string,
  text: string,
  kindOverride?: ConfigKind,
): unknown | null {
  const kind = kindOverride ?? kindFromPath(relPath);
  if (kind === 'text') {
    return null;
  }
  try {
    return parseStructured(kind, text);
  } catch {
    return null;
  }
}
