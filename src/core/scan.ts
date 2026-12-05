import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { scanClaude } from '../scanners/claude-scanner';
import { scanCodex } from '../scanners/codex-scanner';
import { scanAgentSemantic } from '../scanners/semantic-scanner';
import { renderEnvExample } from '../scanners/sensitive';
import { AGENT_ADAPTERS, normalizeAgentId, resolveAgentAdapter } from '../agents/registry';
import { agentSemanticProfile } from '../agents/semantic';
import type { AgentDockManifestV3, AgentDomain, SecretEntry } from '../manifest/types';
import { ensureDirectory, writeTextFile } from '../utils/fs';

/** 任意已注册工具 id 或 `all`。 */
export type ScanAgent = string;

export interface ScanOptions {
  agent: ScanAgent;
  /** Home directory to scan (defaults to os.homedir()). */
  root: string;
  /** Output directory for generated artifacts. */
  out: string;
}

export interface ScanReportData {
  agent: string;
  manifestPath: string;
  envExamplePath: string;
  reportPath: string;
  /** 工具 id → 各域条目数。 */
  counts: Record<string, Record<string, number>>;
  secretsCount: number;
  skipped: string[];
  notes: string[];
}

function countDomain(domain: AgentDomain): Record<string, number> {
  return {
    mcp: domain.mcp.length,
    skills: domain.skills.length,
    agents: domain.agents.length,
    plugins: domain.plugins.length,
    hooks: domain.hooks.length,
    memory: domain.memory.length,
    settings: domain.settings.length,
  };
}

function domainTotal(domain: AgentDomain): number {
  return Object.values(domain).reduce((sum, entries) => sum + entries.length, 0);
}

function emptyDomain(): AgentDomain {
  return {
    mcp: [],
    skills: [],
    agents: [],
    plugins: [],
    hooks: [],
    memory: [],
    settings: [],
  };
}

function renderReport(
  manifest: AgentDockManifestV3,
  reportData: ScanReportData,
): string {
  const lines: string[] = ['# AgentDock Scan Report', ''];
  lines.push(`- Agent: \`${reportData.agent}\``);
  lines.push(`- Secrets isolated: **${reportData.secretsCount}**`);
  lines.push('');

  for (const [agentId, domain] of Object.entries(manifest.agents)) {
    if (!domain) {
      continue;
    }
    const adapter = resolveAgentAdapter(agentId);
    lines.push(`## ${adapter?.displayName ?? agentId} (\`${agentId}\`)`, '');
    lines.push(`- MCP servers: ${domain.mcp.length}`);
    lines.push(`- Skills: ${domain.skills.length}`);
    lines.push(`- Agents: ${domain.agents.length}`);
    lines.push(`- Plugins: ${domain.plugins.length}`);
    lines.push(`- Hooks: ${domain.hooks.length}`);
    lines.push(`- Memory / instructions: ${domain.memory.length}`);
    lines.push(`- Config files: ${domain.settings.length}`);
    if (adapter?.experimental) {
      lines.push('- 状态：实验性路径（未完全实测）');
    }
    lines.push('');
  }

  if (reportData.secretsCount > 0) {
    lines.push('## Isolated secrets', '');
    for (const secret of manifest.secrets) {
      lines.push(`- \`${secret.key}\` — from \`${secret.source}\`${secret.sample ? ` (sample ${secret.sample})` : ''}`);
    }
    lines.push('');
    lines.push('> These values were NOT written to disk. Fill `.env.example` on the target machine.');
    lines.push('');
  }

  if (reportData.skipped.length > 0) {
    lines.push('## Run-state skipped (never exported)', '');
    for (const item of reportData.skipped) {
      lines.push(`- \`${item}\``);
    }
    lines.push('');
  }

  if (reportData.notes.length > 0) {
    lines.push('## Notes', '');
    for (const note of reportData.notes) {
      lines.push(`- ${note}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export interface ScanOutput {
  manifest: AgentDockManifestV3;
  report: ScanReportData;
}

async function scanOne(agentId: string, root: string): Promise<{
  domain: AgentDomain;
  secrets: SecretEntry[];
  skipped: string[];
  notes: string[];
}> {
  if (agentId === 'claude') {
    return scanClaude(root);
  }
  if (agentId === 'codex') {
    return scanCodex(root);
  }
  const profile = agentSemanticProfile(agentId);
  if (!profile) {
    return { domain: emptyDomain(), secrets: [], skipped: [], notes: [`${agentId} 暂无语义化配置`] };
  }
  return scanAgentSemantic(root, profile, agentId);
}

export async function runScan(options: ScanOptions): Promise<ScanOutput> {
  const agents: AgentDockManifestV3['agents'] = {};
  const secrets: SecretEntry[] = [];
  const skipped: string[] = [];
  const notes: string[] = [];
  const counts: ScanReportData['counts'] = {};

  const agentIds = options.agent === 'all'
    ? AGENT_ADAPTERS.map((adapter) => adapter.id)
    : [normalizeAgentId(options.agent, false)];

  for (const agentId of agentIds) {
    const result = await scanOne(agentId, options.root);
    const total = domainTotal(result.domain);
    // `all` 模式下跳过本机未安装 / 无定义的工具，避免产出 30 多个空域。
    if (options.agent === 'all' && total === 0) {
      continue;
    }
    agents[agentId] = result.domain;
    secrets.push(...result.secrets);
    skipped.push(...result.skipped);
    notes.push(...result.notes);
    counts[agentId] = countDomain(result.domain);
  }

  const manifest: AgentDockManifestV3 = {
    version: 3,
    project: { name: `${path.basename(options.root) || 'local'}-ai-env` },
    agents,
    scanRoot: options.root,
    secrets,
    outputs: { type: 'directory', path: options.out },
  };

  await ensureDirectory(options.out);
  const manifestPath = path.join(options.out, 'agentdock.scan.yml');
  await writeTextFile(manifestPath, YAML.stringify(manifest, null, 2));

  const envExamplePath = path.join(options.out, '.env.example');
  await writeTextFile(envExamplePath, renderEnvExample(secrets));

  const report: ScanReportData = {
    agent: options.agent,
    manifestPath,
    envExamplePath,
    reportPath: path.join(options.out, 'scan-report.md'),
    counts,
    secretsCount: secrets.length,
    skipped,
    notes,
  };

  await writeTextFile(report.reportPath, renderReport(manifest, report));

  return { manifest, report };
}

export function defaultScanRoot(): string {
  return os.homedir();
}
