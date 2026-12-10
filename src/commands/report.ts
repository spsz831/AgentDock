import path from 'node:path';
import { doctorExitCode } from '../core/doctor';
import { runReport } from '../core/report';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions, ReportData } from '../manifest/types';
import { t } from '../i18n';
import { toJsonError, toJsonLine } from '../utils/command-json';

export async function runReportCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const agent = options.agent ?? 'all';
  const out = options.out ? path.resolve(options.out) : path.resolve('agentdock-report');
  const profile = options.profile ?? 'default';

  try {
    const report = await runReport({
      agent,
      root: options.root,
      fromScan: options.fromScan,
      package: options.package,
      out,
      profile,
      noCache: options.noCache,
    });

    if (options.json === true) {
      return {
        exitCode: doctorExitCode(report),
        stdout: [toJsonLine('report', report.healthy, report, [])],
        stderr: [],
      };
    }

    const warnCount = report.checks.filter((check) => check.status === 'warn').length;
    const failCount = report.checks.filter((check) => check.status === 'fail').length;
    const passCount = report.checks.filter((check) => check.status === 'pass').length;
    const mode = t(`report.mode.${report.mode}`);
    const lines = [
      t('report.header', { mode, score: report.score, grade: report.grade }),
      t('report.summary', { passed: passCount, warns: warnCount, fails: failCount }),
      t('report.inventory', { entries: report.inventory.totalEntries, secrets: report.inventory.secretsCount }),
      ...report.checks.filter((check) => check.status !== 'pass').flatMap((check) => {
        const checkLines: string[] = [`  [${t(`report.status.${check.status}`)}] ${check.label}：${check.detail}`];
        if (check.remediation) {
          checkLines.push(t('report.remediation', { text: check.remediation }));
        }
        return checkLines;
      }),
      ...(report.htmlPath ? [t('report.html', { path: report.htmlPath }), t('report.json', { path: report.jsonPath! })] : []),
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
