import path from 'node:path';
import { doctorExitCode } from '../core/doctor';
import { runReport } from '../core/report';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions, ReportData } from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';

export async function runReportCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const agent = options.agent ?? 'all';
  const out = options.out ? path.resolve(options.out) : path.resolve('agentdock-report');
  const profile = options.profile ?? 'default';

  try {
    if (agent !== 'claude' && agent !== 'codex' && agent !== 'all') {
      throw new Error(
        `REPORT_AGENT_UNSUPPORTED: 语义报告暂只支持 claude / codex / all；${agent} 可先用 snapshot / doctor 做文件级体检`,
      );
    }
    const report = await runReport({
      agent,
      root: options.root,
      fromScan: options.fromScan,
      package: options.package,
      out,
      profile,
    });

    if (options.json === true) {
      return {
        exitCode: doctorExitCode(report),
        stdout: [toJsonLine('report', report.healthy, report, [])],
        stderr: [],
      };
    }

    const lines = [
      `Report (${report.mode})${report.agent ? ` agent=${report.agent}` : ''} — ${report.score}/100 (${report.grade})`,
      report.summary,
      `可迁移定义: ${report.inventory.totalEntries} 项 · 隔离机密: ${report.inventory.secretsCount} 个`,
      ...report.checks.flatMap((check) => {
        const checkLines: string[] = [`  [${check.status.toUpperCase()}] ${check.label} — ${check.detail}`];
        if (check.remediation && check.status !== 'pass') {
          checkLines.push(`    → 建议: ${check.remediation}`);
        }
        return checkLines;
      }),
      ...(report.htmlPath ? [`html: ${report.htmlPath}`, `json: ${report.jsonPath}`] : []),
    ];

    return { exitCode: doctorExitCode(report), stdout: lines, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      const data: ReportData = {
        mode: 'live',
        agent,
        target: '',
        healthy: false,
        checks: [],
        summary: message,
        profile,
        score: 0,
        grade: 'D',
        inventory: { agents: [], totalEntries: 0, secretsCount: 0 },
      };
      return {
        exitCode: 2,
        stdout: [toJsonLine('report', false, data, [toJsonError(COMMAND_ERROR_CODES.REPORT_FAILED, message)])],
        stderr: [],
      };
    }
    return { exitCode: 2, stdout: [], stderr: [message] };
  }
}
