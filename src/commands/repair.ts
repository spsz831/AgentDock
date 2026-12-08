import os from 'node:os';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { runDoctor } from '../core/doctor';
import { applyFixPlan, runFix, type FixItem } from '../core/fix';
import { doctorExitCode } from '../core/doctor';
import { createSnapshot } from '../core/snapshot';
import type { CommandResult, DoctorCheck, ParsedCliOptions } from '../manifest/types';
import { toJsonLine } from '../utils/command-json';
import { t } from '../i18n';

function isIssue(check: DoctorCheck): boolean {
  return check.status !== 'pass';
}

function fixItemLine(item: FixItem): string {
  const status = item.status === 'resolved'
    ? `${item.spec} → ${item.pinnedSpec}`
    : item.status === 'applied'
      ? `${item.spec} → ${item.pinnedSpec}（已写入）`
      : item.status === 'offline'
        ? `${item.spec}（无法查询版本，需手动处理）`
        : `${item.spec}（无法安全匹配，需手动处理）`;
  return `  ${item.displayName} / ${item.serverName}：${status}`;
}

function ignoredChecks(checks: DoctorCheck[]): DoctorCheck[] {
  return checks.filter((check) => check.id === 'config-present' && check.status === 'warn');
}

function unresolvedFindings(checks: DoctorCheck[], items: FixItem[]): DoctorCheck[] {
  return checks.filter((check) => check.id.startsWith('supply-chain') || check.id.startsWith('supply-chain:'))
    .map((check) => ({
      ...check,
      findings: check.findings.filter((finding) => !items.some((item) => (
        finding.path?.startsWith(`${item.absPath} (`)
        && finding.path.endsWith(` (${item.spec})`)
        && finding.message.includes(item.spec)
      ))),
    }))
    .filter((check) => check.findings.length > 0);
}

function actionableChecks(checks: DoctorCheck[]): DoctorCheck[] {
  const ignoredIds = new Set(ignoredChecks(checks).map((check) => check.id));
  return checks.filter((check) => isIssue(check) && !ignoredIds.has(check.id) && check.findings.some((finding) => (
    finding.severity === 'error' || finding.severity === 'warn'
  )));
}

function repairSummaryLines(checks: DoctorCheck[], items: FixItem[], applied: boolean): string[] {
  const done = items.filter((item) => item.status === 'applied');
  const pending = items.filter((item) => item.status === 'resolved');
  const failed = items.filter((item) => item.status === 'offline' || item.status === 'needs-manual');
  const ignored = ignoredChecks(checks);
  const actionChecks = actionableChecks(checks)
    .filter((check) => !check.id.startsWith('supply-chain'))
    .concat(unresolvedFindings(checks, items));
  const lines: string[] = [];

  if (done.length) {
    lines.push('已处理：', ...done.map(fixItemLine));
  }
  if (!applied && items.length) {
    lines.push('需处理（等待确认）：', ...pending.map(fixItemLine));
  }
  if (failed.length || actionChecks.length) {
    lines.push('需处理：');
    lines.push(...pending.map(fixItemLine));
    lines.push(...failed.map(fixItemLine));
    lines.push(...conciseCheckLines(actionChecks));
  }
  if (ignored.length) {
    lines.push('可忽略：');
    lines.push(...ignored.map(() => '  未检测到某些工具的配置；如果没有安装这些工具，可以忽略。'));
  }
  if (!lines.length) {
    lines.push(applied ? '已处理：没有发现需要处理的问题。' : '检查完成：没有发现需要处理的问题。');
  }
  return lines;
}

function conciseCheckLines(checks: DoctorCheck[]): string[] {
  return checks.map((check) => `  ${check.label}：${check.findings.filter((finding) => finding.severity !== 'info').length} 项需要查看`);
}

export interface RepairInteraction {
  isInteractive: boolean;
  ask: () => Promise<boolean>;
}

async function askToApply(): Promise<boolean> {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(t('repair.prompt'));
    return ['y', 'yes'].includes(answer.trim().toLowerCase());
  } finally {
    rl.close();
  }
}

export async function runRepairCommand(
  options: ParsedCliOptions = {},
  interaction: RepairInteraction = {
    isInteractive: Boolean(stdin.isTTY && stdout.isTTY),
    ask: askToApply,
  },
): Promise<CommandResult> {
  const agent = options.agent ?? 'all';
  const root = options.root ?? os.homedir();
  let apply = options.apply === true;
  let cancelled = false;

  try {
    const before = await runDoctor({ agent, root });
    let fixPlan = await runFix(root, agent, false);
    let snapshotId: string | undefined;

    if (!apply && options.json !== true && interaction.isInteractive
      && fixPlan.items.some((item) => item.status === 'resolved')) {
      const preview = [
        '检查完成。',
        ...repairSummaryLines(before.checks, fixPlan.items, false),
        '这些改动只会把启动时自动下载的软件版本固定下来。',
      ];
      stdout.write(`${preview.join('\n')}\n`);
      apply = await interaction.ask();
      cancelled = !apply;
    }

    if (apply && fixPlan.items.some((item) => item.status === 'resolved')) {
      const snapshot = await createSnapshot({ root, agent, redact: false });
      snapshotId = snapshot.id;
      fixPlan = await applyFixPlan(fixPlan.items);
    }

    const after = apply ? await runDoctor({ agent, root }) : undefined;
    const issueChecks = (after ?? before).checks.filter(isIssue);
    const manualChecks = issueChecks.filter((check) => check.id !== 'supply-chain' && !check.id.startsWith('supply-chain:'));
    const remainingSupplyChainChecks = issueChecks
      .filter((check) => check.id === 'supply-chain' || check.id.startsWith('supply-chain:'))
      .map((check) => ({
        ...check,
        findings: check.findings.filter((finding) => !fixPlan.items.some((item) => (
          finding.path?.startsWith(`${item.absPath} (`)
          && finding.path.endsWith(` (${item.spec})`)
          && finding.message.includes(item.spec)
        ))),
      }))
      .filter((check) => check.findings.length > 0);
    const manualItems = fixPlan.items.filter((item) => item.status === 'offline' || item.status === 'needs-manual');

    const data = {
      agent,
      root,
      applied: apply,
      cancelled,
      before,
      autoFixes: fixPlan.items,
      after,
      snapshotId,
      rollbackCommand: snapshotId ? `agentdock restore --snapshot ${snapshotId} --apply` : undefined,
      manual: {
        checks: manualChecks,
        supplyChainChecks: remainingSupplyChainChecks,
        fixItems: manualItems,
      },
    };

    if (options.json === true) {
      return {
        exitCode: apply ? doctorExitCode(after!) : doctorExitCode(before),
        stdout: [toJsonLine('repair', true, data, [])],
        stderr: [],
      };
    }

    const lines = [apply ? '处理结果：' : '检查结果：'];
    const activeChecks = (after ?? before).checks;
    lines.push(...repairSummaryLines(activeChecks, fixPlan.items, apply));
    if (!apply) {
      lines.push('', cancelled ? '你选择了暂不处理，目前没有修改任何文件。' : '目前没有修改任何文件。');
      if (fixPlan.items.some((item) => item.status === 'resolved')) {
        lines.push(cancelled ? '之后可再次运行此命令。' : t('repair.previewOnly'));
      }
    } else if (snapshotId) {
      lines.push('', `已完成自动处理。修改前的备份编号：${snapshotId}。`);
      lines.push(`如需恢复，运行：${data.rollbackCommand}`);
    } else if (apply) {
      lines.push('', '没有可以安全自动处理的项目，因此没有修改文件。');
    }
    if (after) {
      const remainingActionChecks = actionableChecks(after.checks);
      lines.push('', `处理后复查：${after.summary}`);
      if (remainingActionChecks.length || ignoredChecks(after.checks).length) {
        lines.push(`另外还有 ${remainingActionChecks.length + ignoredChecks(after.checks).length} 项提醒；不影响本次已完成的修改。`);
      }
      if (fixPlan.items.some((item) => item.status === 'applied')) {
        lines.push('本次自动处理成功。');
      }
    }
    return { exitCode: apply ? doctorExitCode(after!) : doctorExitCode(before), stdout: lines, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { exitCode: 2, stdout: [], stderr: [message] };
  }
}
