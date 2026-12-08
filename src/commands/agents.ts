import path from 'node:path';
import { defaultScanRoot } from '../core/scan';
import { agentVerification, listAgentAdapters, type AgentVerification } from '../agents/registry';
import { agentSemanticProfile, semanticPaths } from '../agents/semantic';
import { pathExists } from '../utils/fs';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import { t } from '../i18n';

export interface AgentCapabilities {
  mcp: boolean;
  instructions: boolean;
  rules: boolean;
  skills: boolean;
  agents: boolean;
  configs: boolean;
}

export interface AgentCatalogEntry {
  id: string;
  displayName: string;
  aliases: string[];
  installed: boolean;
  experimental: boolean;
  /** 路径可信度：confirmed / documented / experimental。 */
  verification: AgentVerification;
  /** 官方文档 / 来源链接。 */
  docs?: string;
  /** 语义迁移能力：MCP / 指令 / 规则 / 技能 / 子代理 / 配置文件。 */
  capabilities: AgentCapabilities;
  /** 已存在的配置文件 / 语义目录（相对主目录）。 */
  configFiles: string[];
  /** 声明支持但当前不存在的配置文件 / 语义目录。 */
  missingFiles: string[];
  note?: string;
}

export interface AgentCatalogData {
  root: string;
  supported: number;
  installed: number;
  agents: AgentCatalogEntry[];
}

/** Claude / Codex 走专用扫描器，没有语义 profile，需要单独声明能力。 */
const CAPABILITY_OVERRIDES: Record<string, Partial<AgentCapabilities>> = {
  claude: { instructions: true, rules: false, skills: true, agents: true },
  codex: { instructions: true, rules: false, skills: false, agents: false, configs: true },
};

function agentCapabilities(
  adapter: { id: string; mcpKeys: string[]; configFiles: () => unknown[] },
): AgentCapabilities {
  const profile = agentSemanticProfile(adapter.id);
  return {
    mcp: adapter.mcpKeys.length > 0,
    instructions: (profile?.instructions?.length ?? 0) > 0,
    rules: (profile?.ruleDirs?.length ?? 0) > 0,
    skills: (profile?.skillDirs?.length ?? 0) > 0,
    agents: (profile?.agentDirs?.length ?? 0) + (profile?.agentJsonDirs?.length ?? 0) > 0,
    configs: adapter.configFiles().length > 0,
    ...CAPABILITY_OVERRIDES[adapter.id],
  };
}

/**
 * `agentdock agents`：列出注册表支持的全部 AI 编程工具与检测结果。
 * 用于确认「自动支持」覆盖到哪些工具，以及本机实际存在哪些配置。
 */
export async function runAgentsCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const root = options.root ?? defaultScanRoot();

  try {
    const agents: AgentCatalogEntry[] = [];
    for (const adapter of listAgentAdapters()) {
      const declared = [...new Set([
        ...adapter.configFiles().map((file) => file.relPath),
        ...semanticPaths(agentSemanticProfile(adapter.id)),
      ])];
      const existing: string[] = [];
      const missing: string[] = [];
      for (const relPath of declared) {
        const abs = path.join(root, ...relPath.split('/'));
        if (await pathExists(abs)) {
          existing.push(relPath);
        } else {
          missing.push(relPath);
        }
      }
      agents.push({
        id: adapter.id,
        displayName: adapter.displayName,
        aliases: adapter.aliases,
        installed: existing.length > 0,
        experimental: adapter.experimental === true,
        verification: agentVerification(adapter),
        ...(adapter.docs ? { docs: adapter.docs } : {}),
        capabilities: agentCapabilities(adapter),
        configFiles: existing,
        missingFiles: missing,
        ...(adapter.note ? { note: adapter.note } : {}),
      });
    }

    const data: AgentCatalogData = {
      root,
      supported: agents.length,
      installed: agents.filter((agent) => agent.installed).length,
      agents,
    };

    if (options.json === true) {
      return { exitCode: 0, stdout: [toJsonLine('agents', true, data, [])], stderr: [] };
    }

    const lines = [t('agents.header', { supported: data.supported, installed: data.installed, root })];
    for (const agent of agents) {
      lines.push(t('agents.item', {
        id: agent.id,
        name: agent.displayName,
        status: agent.installed ? t('agents.installed') : t('agents.notInstalled'),
        level: t(`agents.verification.${agent.verification}`),
        files: agent.configFiles.length,
      }));
      const caps = (Object.keys(agent.capabilities) as (keyof AgentCapabilities)[])
        .filter((key) => agent.capabilities[key])
        .map((key) => t(`agents.capability.${key}`))
        .join(', ');
      if (caps) {
        lines.push(t('agents.capabilities', { caps }));
      }
      if (agent.experimental) {
        lines.push(t('agents.note', { note: t('agents.experimental') }));
      }
      if (agent.note) {
        lines.push(t('agents.note', { note: agent.note }));
      }
    }
    lines.push(t('agents.hint'));
    return { exitCode: 0, stdout: lines, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('agents', false, { root, supported: 0, installed: 0, agents: [] }, [toJsonError(COMMAND_ERROR_CODES.UNKNOWN_ERROR, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
