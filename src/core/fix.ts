/**
 * `agentdock fix`（v1.9）—— 一条命令修复供应链警告（小白友好）。
 *
 * doctor / report 只「报」未固定版本的 npx -y / uvx；本模块负责「修」：
 * 1. 按适配器注册表读取已存在的 MCP 配置文件，找出未固定版本的远程包；
 * 2. 联网查询 npm / PyPI 的最新版本；
 * 3. 对原文做精确 token 替换（不重排 JSONC 注释 / TOML / YAML 格式）。
 *
 * 安全约定：默认只预览；`--apply` 写入前由调用方先创建快照（可 restore 回滚）；
 * 替换次数与预期不符的文件标记「需手工处理」，绝不盲目全文替换。
 */

import fs from 'node:fs/promises';
import type { AgentConfigKind } from '../agents/registry';
import { AGENT_ADAPTERS, resolveAgentAdapter } from '../agents/registry';
import { isPinnedSpec } from './supply-chain';
import { parseStructured } from '../utils/config-format';
import { safeResolveWithin, pathExists, writeTextFile } from '../utils/fs';

export type FixTargetType = 'npx' | 'uvx';

export interface FixCandidate {
  agent: string;
  displayName: string;
  absPath: string;
  kind: AgentConfigKind;
  serverName: string;
  /** 未固定版本的包名，如 `@modelcontextprotocol/server-memory`。 */
  spec: string;
  type: FixTargetType;
}

export type FixItemStatus = 'resolved' | 'offline' | 'needs-manual' | 'applied';

export interface FixItem extends FixCandidate {
  status: FixItemStatus;
  /** 查到的最新版本（offline / needs-manual 时为空）。 */
  version?: string;
  /** 固定后的完整 spec，如 `pkg@1.2.3` 或 `pkg==1.2.3`。 */
  pinnedSpec?: string;
  /** 原文中的实际替换次数（0 表示没有匹配）。 */
  replacementCount?: number;
}

export interface FixPlan {
  items: FixItem[];
}

// ===== 收集 =====

function mcpDefs(value: unknown, out: Array<{ name: string; def: Record<string, unknown> }>): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return;
  }
  for (const key of ['mcpServers', 'mcp_servers']) {
    const servers = (value as Record<string, unknown>)[key];
    if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
      for (const [name, def] of Object.entries(servers as Record<string, unknown>)) {
        if (def && typeof def === 'object' && !Array.isArray(def)) {
          out.push({ name, def: def as Record<string, unknown> });
        }
      }
    }
  }
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child && typeof child === 'object') {
      mcpDefs(child, out);
    }
  }
}

/** npx -y <spec>：取 -y/--yes 后第一个非 flag 参数。 */
function unpinnedSpecFromArgs(args: string[], type: FixTargetType): string | undefined {
  const index = type === 'npx' ? args.findIndex((arg) => arg === '-y' || arg === '--yes') : -1;
  if (type === 'npx' && index >= 0) {
    const spec = args.slice(index + 1).find((arg) => !arg.startsWith('-'));
    if (spec && !isPinnedSpec(spec)) {
      return spec;
    }
  }
  if (type === 'uvx') {
    const spec = args.find((arg) => !arg.startsWith('-'));
    if (spec && !isPinnedSpec(spec)) {
      return spec;
    }
  }
  return undefined;
}

function commandAndArgs(command: string, args: string[]): { type: FixTargetType; args: string[] } | undefined {
  const executable = /(^|[\\/])npx(\.cmd|\.exe)?$/i.test(command)
    ? 'npx'
    : /(^|[\\/])uvx(\.exe)?$/i.test(command)
      ? 'uvx'
      : undefined;
  if (executable) {
    return { type: executable, args };
  }

  if (/^(cmd|cmd\.exe)$/i.test(command) && args[0]?.toLowerCase() === '/c'
    && /(^|[\\/])npx(\.cmd|\.exe)?$/i.test(args[1] ?? '')) {
    return { type: 'npx', args: args.slice(2) };
  }
  return undefined;
}

/** 按适配器注册表收集「本机已存在配置」中的未固定版本条目。 */
export async function collectFixCandidates(root: string, agentFilter: string): Promise<FixCandidate[]> {
  const resolvedAdapter = agentFilter === 'all' ? undefined : resolveAgentAdapter(agentFilter);
  const adapters = agentFilter === 'all'
    ? AGENT_ADAPTERS
    : resolvedAdapter ? [resolvedAdapter] : [];
  const candidates: FixCandidate[] = [];
  const seen = new Set<string>();

  for (const adapter of adapters) {
    for (const file of adapter.configFiles()) {
      if (file.kind === 'text') {
        continue;
      }
      const abs = safeResolveWithin(root, file.relPath, 'config file');
      if (!(await pathExists(abs))) {
        continue;
      }
      let text: string;
      try {
        text = await fs.readFile(abs, 'utf8');
      } catch {
        continue;
      }
      // 用注册表声明的格式解析（如 .copilot/config.json 实为 JSONC）。
      // 解析失败时跳过——fix 不与无法解析的文件打交道，doctor 已单独报告。
      let parsed: unknown;
      try {
        parsed = parseStructured(file.kind, text);
      } catch {
        continue;
      }
      const defs: Array<{ name: string; def: Record<string, unknown> }> = [];
      mcpDefs(parsed, defs);
      for (const { name, def } of defs) {
        const command = typeof def.command === 'string' ? def.command : '';
        const args = Array.isArray(def.args)
          ? def.args.filter((arg): arg is string => typeof arg === 'string')
          : [];
        const invocation = commandAndArgs(command, args);
        if (!invocation) {
          continue;
        }
        const { type } = invocation;
        const spec = unpinnedSpecFromArgs(invocation.args, type);
        if (!spec) {
          continue;
        }
        const key = `${abs}#${name}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        candidates.push({
          agent: adapter.id,
          displayName: adapter.displayName,
          absPath: abs,
          kind: file.kind,
          serverName: name,
          spec,
          type,
        });
      }
    }
  }
  return candidates;
}

// ===== 查版本 =====

/** 查询最新版本；失败返回 undefined（offline 语义）。 */
export async function resolveLatestVersion(type: FixTargetType, spec: string): Promise<string | undefined> {
  try {
    if (type === 'npx') {
      const url = `https://registry.npmjs.org/${spec.split('/').map(encodeURIComponent).join('/')}/latest`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        return undefined;
      }
      const json = (await res.json()) as { version?: string };
      return typeof json.version === 'string' ? json.version : undefined;
    }
    const url = `https://pypi.org/pypi/${encodeURIComponent(spec)}/json`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) {
      return undefined;
    }
    const json = (await res.json()) as { info?: { version?: string } };
    return typeof json.info?.version === 'string' ? json.info.version : undefined;
  } catch {
    return undefined;
  }
}

// ===== 原文精确替换 =====

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 整词匹配 spec（前后不能是包名合法字符），避免命中注释里的相似文本。 */
function specTokenRegExp(spec: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9_@/.\\-])${escapeRegExp(spec)}(?![A-Za-z0-9_@/.\\-])`, 'g');
}

/** 固定后的 spec：npx 用 `@version`，uvx（Python）用 `==version`。 */
export function pinnedSpecOf(type: FixTargetType, spec: string, version: string): string {
  return type === 'npx' ? `${spec}@${version}` : `${spec}==${version}`;
}

async function applyFileGroup(absPath: string, group: FixItem[]): Promise<FixItem[]> {
  const text = await fs.readFile(absPath, 'utf8');
  const expected = new Map<string, number>();
  for (const item of group) {
    expected.set(item.spec, (expected.get(item.spec) ?? 0) + 1);
  }
  const counts = new Map<string, number>();
  let hasMismatch = false;
  for (const [spec, expectedCount] of expected) {
    const actual = (text.match(specTokenRegExp(spec)) ?? []).length;
    counts.set(spec, actual);
    if (actual === 0 || actual !== expectedCount) {
      hasMismatch = true;
    }
  }
  if (hasMismatch) {
    return group.map((item) => ({
      ...item,
      status: 'needs-manual',
      replacementCount: counts.get(item.spec),
    }));
  }

  // Validate the fully replaced content before any write; this protects user configs
  // from accidental edits if the source changed between preview and apply.
  let updated = text;
  for (const item of group) {
    updated = updated.replace(specTokenRegExp(item.spec), item.pinnedSpec!);
  }
  try {
    parseStructured(group[0].kind, updated);
  } catch {
    return group.map((item) => ({ ...item, status: 'needs-manual', replacementCount: counts.get(item.spec) }));
  }
  await writeTextFile(absPath, updated);
  return group.map((item) => ({
    ...item,
    status: 'applied',
    replacementCount: counts.get(item.spec),
  }));
}

/**
 * 生成修复计划（并按 apply 标志写入）。
 * @param root 用户主目录
 * @param agentFilter 工具 id 或 `all`
 * @param apply true = 写入文件；false = 只解析与查版本
 */
export async function runFix(root: string, agentFilter: string, apply: boolean): Promise<FixPlan> {
  const candidates = await collectFixCandidates(root, agentFilter);
  if (candidates.length === 0) {
    return { items: [] };
  }

  const versionCache = new Map<string, string | undefined>();
  const items: FixItem[] = [];
  for (const candidate of candidates) {
    const cacheKey = `${candidate.type}:${candidate.spec}`;
    if (!versionCache.has(cacheKey)) {
      versionCache.set(cacheKey, await resolveLatestVersion(candidate.type, candidate.spec));
    }
    const version = versionCache.get(cacheKey);
    if (!version) {
      items.push({ ...candidate, status: 'offline' });
      continue;
    }
    items.push({
      ...candidate,
      status: 'resolved',
      version,
      pinnedSpec: pinnedSpecOf(candidate.type, candidate.spec, version),
    });
  }

  if (!apply) {
    return { items };
  }

  return applyFixPlan(items);
}

/** Apply an already resolved plan without repeating registry requests. */
export async function applyFixPlan(items: FixItem[]): Promise<FixPlan> {
  // Group and validate each file independently; a mismatch in one file must not block safe files elsewhere.
  const byFile = new Map<string, FixItem[]>();
  for (const item of items) {
    if (item.status === 'resolved') {
      const list = byFile.get(item.absPath) ?? [];
      list.push(item);
      byFile.set(item.absPath, list);
    }
  }
  for (const [absPath, group] of byFile) {
    const outcomes = await applyFileGroup(absPath, group);
    for (const outcome of outcomes) {
      const index = items.findIndex((item) => item.absPath === absPath && item.serverName === outcome.serverName);
      if (index >= 0) {
        items[index] = outcome;
      }
    }
  }
  return { items };
}
