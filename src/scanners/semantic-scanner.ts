import fs from 'node:fs/promises';
import path from 'node:path';
import {
  collectSecrets,
  maskSecret,
  secretKeyName,
  type FoundSecret,
} from './sensitive';
import type { ScanResult } from './claude-scanner';
import type { AgentDomain, DomainEntry, SecretEntry } from '../manifest/types';
import type { AgentSemanticProfile } from '../agents/semantic';
import { kindFromPath, parseStructured, type ConfigKind } from '../utils/config-format';

/**
 * 通用语义扫描器：按 `AgentSemanticProfile` 采集 MCP、全局指令、规则、
 * 技能与子代理。Claude / Codex 仍走各自的专用扫描器（保留既有语义），
 * 其余工具统一走这里。
 */

async function exists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function abs(root: string, relPath: string): string {
  return path.join(root, ...relPath.split('/'));
}

function slug(value: string): string {
  return value
    .replace(/[\\/.:]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
}

function recordSecrets(
  node: unknown,
  basePath: string,
  agent: string,
  secrets: SecretEntry[],
): void {
  const found: FoundSecret[] = [];
  collectSecrets(node, basePath, found);
  const seen = new Set<string>();
  for (const item of found) {
    if (seen.has(item.jsonPath)) {
      continue;
    }
    seen.add(item.jsonPath);
    secrets.push({
      key: secretKeyName(agent, item.jsonPath),
      source: item.jsonPath,
      sample: maskSecret(item.value),
    });
  }
}

/** 递归收集目录下的结构化配置文件（最多 `depth` 层）。 */
async function collectStructuredFiles(
  dir: string,
  depth: number,
  out: string[],
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) {
        await collectStructuredFiles(full, depth - 1, out);
      }
      continue;
    }
    if (kindFromPath(entry.name) !== 'text') {
      out.push(full);
    }
  }
}

/** 收集目录下指定扩展名的文件（单层）。 */
async function collectFilesByExt(dir: string, extensions: string[]): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && extensions.some((ext) => entry.name.toLowerCase().endsWith(ext)))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    return [];
  }
}

export async function scanAgentSemantic(
  root: string,
  profile: AgentSemanticProfile,
  agentId: string,
): Promise<ScanResult> {
  const domain: AgentDomain = {
    mcp: [],
    skills: [],
    agents: [],
    plugins: [],
    hooks: [],
    memory: [],
    settings: [],
  };
  const secrets: SecretEntry[] = [];
  const skipped: string[] = [];
  const notes: string[] = [];

  const settingsSeen = new Set<string>();
  const memorySeen = new Set<string>();
  const skillSeen = new Set<string>();

  /** 把一个结构化配置文件登记为 settings，并顺带提取其中的机密。 */
  async function addSettings(relPath: string, kind: ConfigKind): Promise<void> {
    const full = abs(root, relPath);
    if (settingsSeen.has(relPath) || !(await exists(full))) {
      return;
    }
    settingsSeen.add(relPath);
    domain.settings.push({
      id: `${agentId}-settings-${slug(relPath)}`,
      kind: 'settings',
      path: full,
      ref: relPath,
    });
    if (kind === 'text') {
      return;
    }
    try {
      const parsed = parseStructured(kind, await fs.readFile(full, 'utf8'));
      recordSecrets(parsed, full, agentId, secrets);
    } catch {
      notes.push(`${relPath} 解析失败（${kind}），仅记录路径`);
    }
  }

  /** 指令 / 规则文件 → memory。 */
  async function addMemory(full: string, ref: string): Promise<void> {
    if (memorySeen.has(full)) {
      return;
    }
    memorySeen.add(full);
    domain.memory.push({
      id: `${agentId}-memory-${slug(ref)}`,
      kind: 'memory',
      path: full,
      ref,
    });
  }

  // --- MCP（同时把承载它的配置文件登记为 settings，导出时整文件合并） ---
  for (const source of profile.mcp ?? []) {
    const full = abs(root, source.relPath);
    if (!(await exists(full))) {
      continue;
    }
    await addSettings(source.relPath, source.kind);

    let parsed: unknown;
    try {
      parsed = parseStructured(source.kind, await fs.readFile(full, 'utf8'));
    } catch {
      notes.push(`${source.relPath} 解析失败，跳过 MCP 提取`);
      continue;
    }
    let container = (parsed as Record<string, unknown> | null)?.[source.key];
    let containerRef = source.key;
    if (source.serversKey) {
      const nested = (container as Record<string, unknown> | undefined)?.[source.serversKey];
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        container = nested;
        containerRef = `${source.key}.${source.serversKey}`;
      }
    }
    if (!container || typeof container !== 'object' || Array.isArray(container)) {
      continue;
    }
    for (const name of Object.keys(container as Record<string, unknown>)) {
      domain.mcp.push({
        id: `mcp-${name}`,
        kind: 'mcp',
        path: full,
        ref: `${source.relPath}#${containerRef}.${name}`,
      });
    }
    const count = Object.keys(container as Record<string, unknown>).length;
    if (count === 0) {
      notes.push(`${source.relPath} 中未定义 MCP server`);
    }
  }

  // --- 普通配置（整文件迁移） ---
  for (const config of profile.configs ?? []) {
    await addSettings(config.relPath, config.kind);
  }

  // --- 目录型配置（profile / 补丁） ---
  // 除整文件迁移外，也尝试从补丁文件里提取 MCP（DeepSeek Harness 的
  // `.dsh/profiles/*/cordis.patch.yml` 可能携带 `mcp:` 定义）。
  const profileMcpKeys = [...new Set((profile.mcp ?? []).map((source) => source.key))];
  for (const dirRel of profile.configDirs ?? []) {
    const dirFull = abs(root, dirRel);
    const files: string[] = [];
    await collectStructuredFiles(dirFull, 2, files);
    for (const full of files) {
      const rel = path.relative(root, full).split(path.sep).join('/');
      const kind = kindFromPath(full);
      await addSettings(rel, kind);
      if (profileMcpKeys.length === 0) {
        continue;
      }
      let parsed: unknown;
      try {
        parsed = parseStructured(kind, await fs.readFile(full, 'utf8'));
      } catch {
        continue;
      }
      for (const key of profileMcpKeys) {
        const container = (parsed as Record<string, unknown> | null)?.[key];
        if (!container || typeof container !== 'object' || Array.isArray(container)) {
          continue;
        }
        for (const name of Object.keys(container as Record<string, unknown>)) {
          domain.mcp.push({
            id: `mcp-${name}`,
            kind: 'mcp',
            path: full,
            ref: `${rel}#${key}.${name}`,
          });
        }
      }
    }
  }

  // --- 全局指令 ---
  for (const instruction of profile.instructions ?? []) {
    const full = abs(root, instruction.relPath);
    if (await exists(full)) {
      await addMemory(full, instruction.relPath);
    }
  }

  // --- 规则目录（md / mdc / txt → memory） ---
  for (const dirRel of profile.ruleDirs ?? []) {
    const dirFull = abs(root, dirRel);
    const files = await collectFilesByExt(dirFull, ['.md', '.mdc', '.txt']);
    for (const full of files) {
      const rel = path.relative(root, full).split(path.sep).join('/');
      await addMemory(full, rel);
    }
  }

  // --- 技能目录（每个子目录一个技能） ---
  for (const dirRel of profile.skillDirs ?? []) {
    const dirFull = abs(root, dirRel);
    let entries;
    try {
      entries = await fs.readdir(dirFull, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      const full = path.join(dirFull, entry.name);
      if (skillSeen.has(full)) {
        continue;
      }
      skillSeen.add(full);
      domain.skills.push({
        id: `skill-${entry.name}`,
        kind: 'skill',
        path: full,
      });
    }
  }

  // --- 子代理（md / json） ---
  for (const dirRel of profile.agentDirs ?? []) {
    const files = await collectFilesByExt(abs(root, dirRel), ['.md']);
    for (const full of files) {
      domain.agents.push({
        id: `agent-${path.basename(full).replace(/\.md$/i, '')}`,
        kind: 'agent',
        path: full,
        ref: path.relative(root, full).split(path.sep).join('/'),
      });
    }
  }
  for (const dirRel of profile.agentJsonDirs ?? []) {
    const files = await collectFilesByExt(abs(root, dirRel), ['.json']);
    for (const full of files) {
      domain.agents.push({
        id: `agent-${path.basename(full).replace(/\.json$/i, '')}`,
        kind: 'agent',
        path: full,
        ref: path.relative(root, full).split(path.sep).join('/'),
      });
    }
  }

  const total = Object.values(domain).reduce((sum, entries) => sum + entries.length, 0);
  if (total === 0) {
    notes.push(`未找到 ${agentId} 的语义配置（可先用 snapshot 做文件级备份）`);
  }

  // 去重：同一 MCP server 出现在多个候选文件时按 path + ref 保留一条。
  const dedup = (entries: DomainEntry[]): DomainEntry[] => {
    const seen = new Set<string>();
    return entries.filter((entry) => {
      const key = `${entry.kind}:${entry.path}:${entry.ref ?? ''}`;
      if (seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  };
  domain.mcp = dedup(domain.mcp);
  domain.settings = dedup(domain.settings);
  domain.memory = dedup(domain.memory);
  domain.skills = dedup(domain.skills);
  domain.agents = dedup(domain.agents);

  return { domain, secrets, skipped, notes };
}
