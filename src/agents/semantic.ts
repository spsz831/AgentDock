/**
 * 语义化适配层（v1.4）。
 *
 * 文件级适配（snapshot / diff / restore）只关心「哪些文件」；语义化迁移还要
 * 知道每个工具把 MCP、规则 / 指令、技能、子代理放在什么位置、用什么格式。
 * 本文件按工具 id 声明这些语义位置，扫描器与导出器据此读写。
 *
 * 约定：
 * - `mcp`：一个配置文件 + 顶层 MCP 容器键（如 `mcpServers` / `mcp` /
 *   `context_servers` / `extensions` / `amp.mcpServers`）。
 * - `configs`：需要整文件迁移的普通配置（模型、供应商等）。
 * - `instructions`：单文件形式的全局指令（CLAUDE.md / AGENTS.md / GEMINI.md ...）。
 * - `ruleDirs`：规则目录，目录下的 md / mdc / txt 作为 memory 采集。
 * - `skillDirs`：技能目录，含 SKILL.md 的一级目录或目录链接视为技能。
 * - `agentDirs` / `agentJsonDirs`：子代理目录（md / json）。
 * - `configDirs`：目录下的结构化配置文件（profile / 补丁）。
 *
 * 路径均为相对用户主目录、`/` 分隔，与注册表保持一致。
 */

import type { ConfigKind } from '../utils/config-format';
import { appDataDir, vsCodeUser } from './paths';

export interface SemanticFile {
  relPath: string;
  kind: ConfigKind;
}

export interface SemanticMcpFile extends SemanticFile {
  /** 顶层 MCP 容器键；`amp.mcpServers` 这类带点键按字面量处理。 */
  key: string;
  /** V2 嵌套结构：server 位于 `<key>.<serversKey>`（如 OpenCode 的 `mcp.servers`）。 */
  serversKey?: string;
}

export interface AgentSemanticProfile {
  mcp?: SemanticMcpFile[];
  configs?: SemanticFile[];
  instructions?: SemanticFile[];
  ruleDirs?: string[];
  skillDirs?: string[];
  agentDirs?: string[];
  agentJsonDirs?: string[];
  configDirs?: string[];
}

function mcp(relPath: string, kind: ConfigKind, key: string, serversKey?: string): SemanticMcpFile {
  return { relPath, kind, key, ...(serversKey ? { serversKey } : {}) };
}

function file(relPath: string, kind: ConfigKind): SemanticFile {
  return { relPath, kind };
}

function user(appName: string, rel: string): string {
  return `${vsCodeUser(appName)}/${rel}`;
}


export const AGENT_SEMANTICS: Record<string, AgentSemanticProfile> = {
  gemini: {
    mcp: [mcp('.gemini/settings.json', 'json', 'mcpServers')],
    instructions: [file('.gemini/GEMINI.md', 'text')],
  },
  antigravity: {
    mcp: [mcp('.gemini/config/mcp_config.json', 'json', 'mcpServers')],
  },
  opencode: {
    mcp: [
      mcp('.config/opencode/opencode.json', 'jsonc', 'mcp', 'servers'),
      mcp('.config/opencode/opencode.jsonc', 'jsonc', 'mcp', 'servers'),
    ],
    instructions: [file('.config/opencode/AGENTS.md', 'text')],
  },
  'grok-build': {
    mcp: [mcp('.cursor/mcp.json', 'json', 'mcpServers')],
    ruleDirs: ['.cursor/rules'],
  },
  trae: {
    mcp: [
      mcp(user('Trae CN', 'mcp.json'), 'json', 'mcpServers'),
      mcp(user('Trae', 'mcp.json'), 'json', 'mcpServers'),
    ],
  },
  qoder: {
    mcp: [
      mcp(user('Qoder', 'mcp.json'), 'json', 'mcpServers'),
      mcp(user('Qoder CN', 'mcp.json'), 'json', 'mcpServers'),
    ],
  },
  cline: {
    mcp: [
      mcp(user('Code', 'globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json'), 'json', 'mcpServers'),
      mcp(user('Code - Insiders', 'globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json'), 'json', 'mcpServers'),
    ],
  },
  windsurf: {
    mcp: [mcp('.codeium/windsurf/mcp_config.json', 'json', 'mcpServers')],
    instructions: [file('.codeium/windsurf/memories/global_rules.md', 'text')],
  },
  copilot: {
    mcp: [
      mcp(user('Code', 'mcp.json'), 'json', 'mcpServers'),
      mcp(user('Code - Insiders', 'mcp.json'), 'json', 'mcpServers'),
      mcp('.copilot/mcp-config.json', 'json', 'mcpServers'),
    ],
  },
  'kilo-code': {
    mcp: [
      mcp(user('Code', 'globalStorage/kilocode.kilo-code/settings/mcp_settings.json'), 'json', 'mcpServers'),
      mcp(user('Code - Insiders', 'globalStorage/kilocode.kilo-code/settings/mcp_settings.json'), 'json', 'mcpServers'),
    ],
  },
  qwen: {
    mcp: [mcp('.qwen/settings.json', 'json', 'mcpServers')],
    instructions: [file('.qwen/QWEN.md', 'text')],
  },
  kiro: {
    mcp: [mcp('.kiro/settings/mcp.json', 'json', 'mcpServers')],
  },
  'claude-desktop': {
    mcp: [mcp(`${appDataDir()}/Claude/claude_desktop_config.json`, 'json', 'mcpServers')],
  },
  'lm-studio': {
    mcp: [mcp('.lmstudio/mcp.json', 'json', 'mcpServers')],
  },
  workbuddy: {
    mcp: [mcp('.workbuddy/mcp.json', 'json', 'mcpServers')],
    configs: [file('.workbuddy/settings.json', 'json')],
    instructions: [
      file('.workbuddy/USER.md', 'text'),
      file('.workbuddy/MEMORY.md', 'text'),
    ],
    skillDirs: ['.workbuddy/skills'],
  },
  kimi: {
    mcp: [
      mcp('.kimi-code/mcp.json', 'json', 'mcpServers'),
      mcp('.kimi/mcp.json', 'json', 'mcpServers'),
    ],
    configs: [
      file('.kimi-code/config.toml', 'toml'),
      file('.kimi/config.toml', 'toml'),
      file('.kimi/config.json', 'json'),
    ],
  },
  comate: {
    mcp: [mcp('.comate/mcp.json', 'json', 'mcpServers')],
  },
  omp: {
    mcp: [
      mcp('.omp/agent/mcp.json', 'json', 'mcpServers'),
      mcp('.omp/agent/config.yml', 'yaml', 'mcp'),
    ],
    configs: [
      file('.omp/agent/config.yml', 'yaml'),
      file('.omp/agent/models.yml', 'yaml'),
    ],
  },
  'deepseek-harness': {
    mcp: [mcp('.dsh/settings.yaml', 'yaml', 'mcp')],
    configDirs: ['.dsh/profiles'],
  },
  pi: {
    mcp: [mcp('.pi/agent/mcp.json', 'json', 'mcpServers')],
    configs: [
      file('.pi/agent/settings.json', 'json'),
      file('.pi/agent/models.json', 'json'),
    ],
    instructions: [
      file('.pi/agent/AGENTS.md', 'text'),
      file('.pi/agent/CLAUDE.md', 'text'),
      file('.pi/agent/SYSTEM.md', 'text'),
      file('.pi/agent/APPEND_SYSTEM.md', 'text'),
    ],
    ruleDirs: ['.pi/agent/prompts'],
    skillDirs: ['.pi/agent/skills'],
  },
};

export function agentSemanticProfile(agentId: string): AgentSemanticProfile | undefined {
  return AGENT_SEMANTICS[agentId];
}

/**
 * 语义层声明的全部文件 / 目录（相对主目录）。
 * 用于安装检测：只有 skills/ 等目录存在时也应视为「本机有该工具」。
 */
export function semanticPaths(profile: AgentSemanticProfile | undefined): string[] {
  if (!profile) {
    return [];
  }
  const paths = new Set<string>();
  for (const item of profile.mcp ?? []) paths.add(item.relPath);
  for (const item of profile.configs ?? []) paths.add(item.relPath);
  for (const item of profile.instructions ?? []) paths.add(item.relPath);
  for (const dir of profile.ruleDirs ?? []) paths.add(dir);
  for (const dir of profile.skillDirs ?? []) paths.add(dir);
  for (const dir of profile.agentDirs ?? []) paths.add(dir);
  for (const dir of profile.agentJsonDirs ?? []) paths.add(dir);
  for (const dir of profile.configDirs ?? []) paths.add(dir);
  return [...paths];
}
