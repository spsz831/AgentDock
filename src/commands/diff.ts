import { planInstall } from '../core/installer';
import { defaultScanRoot } from '../core/scan';
import { latestSnapshot, loadSnapshot, readLiveConfig, readSnapshotContents } from '../core/snapshot';
import { buildSnapshotDiff } from '../core/snapshot-diff';
import { normalizeAgentId } from '../agents/registry';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandErrorCode } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions, SnapshotDiffData } from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { renderPlan } from '../utils/plan-render';
import { t } from '../i18n';

function renderSnapshotDiff(data: SnapshotDiffData): string[] {
  const lines = [t('diff.snapshotHeader', { from: data.from, to: data.to })];
  if (data.changes.length === 0) {
    lines.push(`  ${t('diff.noChanges')}`);
    return lines;
  }
  for (const change of data.changes) {
    const symbol = change.change === 'added' ? '+' : change.change === 'removed' ? '-' : '~';
    lines.push(`  ${symbol} ${change.path}${change.note ? ` (${change.note})` : ''}`);
    if (change.before !== undefined) {
      lines.push(`      - ${change.before}`);
    }
    if (change.after !== undefined) {
      lines.push(`      + ${change.after}`);
    }
  }
  lines.push(`  ${data.summary}`);
  return lines;
}

async function runSnapshotDiff(options: ParsedCliOptions): Promise<CommandResult> {
  const root = options.root ?? defaultScanRoot();

  try {
    const agentFilter = options.agent ? normalizeAgentId(options.agent) : undefined;
    const snapshot = options.snapshot
      ? await loadSnapshot(root, options.snapshot)
      : await latestSnapshot(root, agentFilter);

    if (!snapshot) {
      const message = t('diff.noSnapshot');
      if (options.json === true) {
        return {
          exitCode: 1,
          stdout: [toJsonLine('diff', false, { from: null, to: 'current' }, [toJsonError(COMMAND_ERROR_CODES.SNAPSHOT_NOT_FOUND, message)])],
          stderr: [],
        };
      }
      return { exitCode: 1, stdout: [], stderr: [message] };
    }

    const before = await readSnapshotContents(snapshot);
    const after = await readLiveConfig(root, snapshot.meta.agent);
    const files = new Set<string>([
      ...snapshot.meta.files.map((file) => file.relPath),
      ...after.keys(),
    ]);
    const data = buildSnapshotDiff({ from: snapshot.meta.id, to: 'current', files: [...files], before, after });
    const exitCode = options.exitCode === true && data.changes.length > 0 ? 1 : 0;

    if (options.json === true) {
      return { exitCode, stdout: [toJsonLine('diff', true, data, [])], stderr: [] };
    }
    return { exitCode, stdout: renderSnapshotDiff(data), stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      const code: CommandErrorCode = message.startsWith('SNAPSHOT_NOT_FOUND')
        ? COMMAND_ERROR_CODES.SNAPSHOT_NOT_FOUND
        : COMMAND_ERROR_CODES.SNAPSHOT_FAILED;
      return {
        exitCode: 1,
        stdout: [toJsonLine('diff', false, { from: options.snapshot ?? null, to: 'current' }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}

export async function runDiffCommand(
  packagePath?: string,
  targetPath?: string,
  options: ParsedCliOptions = {},
): Promise<CommandResult> {
  if (options.sinceLast === true || options.snapshot !== undefined) {
    return runSnapshotDiff(options);
  }

  if (!packagePath) {
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine(
          'diff',
          false,
          { packagePath: null, targetPath: targetPath ?? null, overwrite: options.overwrite === true },
          [toJsonError(COMMAND_ERROR_CODES.UNKNOWN_ERROR, 'Usage: agentdock diff <packagePath> [targetPath] [--overwrite]')],
        )],
        stderr: [],
      };
    }
    return {
      exitCode: 1,
      stdout: [],
      stderr: ['Usage: agentdock diff <packagePath> [targetPath] [--overwrite]'],
    };
  }

  try {
    const plan = await planInstall(packagePath, targetPath, options.overwrite === true);

    if (options.json === true) {
      return {
        exitCode: 0,
        stdout: [toJsonLine(
          'diff',
          true,
          {
            packagePath,
            targetPath: plan.targetPath,
            overwrite: options.overwrite === true,
            entries: plan.entries,
            conflicts: plan.conflicts.length,
          },
          [],
        )],
        stderr: [],
      };
    }

    return {
      exitCode: 0,
      stdout: renderPlan(plan, 'diff', undefined, options.verbose === true),
      stderr: [],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      let code: CommandErrorCode = COMMAND_ERROR_CODES.UNKNOWN_ERROR;
      if (message.includes('Missing package manifest snapshot')) {
        code = COMMAND_ERROR_CODES.MISSING_PACKAGE_MANIFEST;
      } else if (message.includes('Missing install plan')) {
        code = COMMAND_ERROR_CODES.MISSING_INSTALL_PLAN;
      }

      return {
        exitCode: 1,
        stdout: [toJsonLine(
          'diff',
          false,
          { packagePath, targetPath: targetPath ?? null, overwrite: options.overwrite === true },
          [toJsonError(code, message)],
        )],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
