import path from 'node:path';
import { runList } from '../core/list';
import { resolveAgentAdapter } from '../agents/registry';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ListReportData, ParsedCliOptions } from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { t, pick } from '../i18n';

export async function runListCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const out = options.out ? path.resolve(options.out) : undefined;

  try {
    const report = await runList({
      fromScan: options.fromScan,
      package: options.package,
      agent: options.agent,
      out,
    });

    if (options.json === true) {
      return {
        exitCode: 0,
        stdout: [toJsonLine('list', true, report, [])],
        stderr: [],
      };
    }

    const lines: string[] = [];
    lines.push(t('list.header', { mode: report.mode, name: report.project.name || pick('未命名', 'Untitled') }));
    const agentIds = report.agents.map((info) => info.agent).join(' + ') || '—';
    const totalEntries = report.agents.reduce((sum, info) => sum + info.totals.all, 0);
    lines.push(
      report.secretsCount > 0
        ? t('list.summary', { agents: agentIds, count: totalEntries, secrets: report.secretsCount })
        : t('list.summaryNoSecrets', { agents: agentIds, count: totalEntries }),
    );
    for (const info of report.agents) {
      const title = resolveAgentAdapter(info.agent)?.displayName ?? info.agent;
      const parts = [
        info.totals.mcp ? t('list.part.mcp', { count: info.totals.mcp }) : '',
        info.totals.skills ? t('list.part.skills', { count: info.totals.skills }) : '',
        info.totals.agents ? t('list.part.agents', { count: info.totals.agents }) : '',
        info.totals.plugins ? t('list.part.plugins', { count: info.totals.plugins }) : '',
        info.totals.hooks ? t('list.part.hooks', { count: info.totals.hooks }) : '',
        info.totals.memory ? t('list.part.memory', { count: info.totals.memory }) : '',
        info.totals.settings ? t('list.part.settings', { count: info.totals.settings }) : '',
      ].filter(Boolean).join(' · ');
      lines.push(t('list.agentCounts', { name: title, total: info.totals.all, parts: parts || '—' }));
      if (options.verbose === true) {
        lines.push(`    MCP: ${info.totals.mcp ? info.mcp.join(', ') : '—'}`);
        lines.push(`    Skills: ${info.totals.skills ? info.skills.join(', ') : '—'}`);
        lines.push(`    Agents: ${info.totals.agents ? info.agents.join(', ') : '—'}`);
        lines.push(`    Plugins: ${info.totals.plugins ? info.plugins.join(', ') : '—'}`);
        lines.push(`    Hooks: ${info.totals.hooks ? info.hooks.join(', ') : '—'}`);
        lines.push(`    Memory: ${info.totals.memory ? info.memory.join(', ') : '—'}`);
        lines.push(`    Settings: ${info.totals.settings ? info.settings.join(', ') : '—'}`);
      }
    }
    // 机密数量已包含在上方 summary 中，这里不再重复。
    if (report.installPlan && report.installPlan.length > 0) {
      lines.push(t('list.installPlan', { count: report.installPlan.length }));
    }
    if (report.reportPath) {
      lines.push(t('list.reportPath', { path: report.reportPath }));
    }
    if (options.verbose !== true) {
      lines.push(t('list.verboseHint'));
    }

    return { exitCode: 0, stdout: lines, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      const data: ListReportData = {
        mode: 'scan',
        manifestPath: '',
        project: { name: '' },
        agents: [],
        secretsCount: 0,
        secrets: [],
        summary: message,
      };
      return {
        exitCode: 1,
        stdout: [toJsonLine('list', false, data, [toJsonError(COMMAND_ERROR_CODES.LIST_FAILED, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
