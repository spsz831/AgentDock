import { defaultScanRoot } from '../core/scan';
import {
  applyRestore,
  applyUndo,
  loadSnapshot,
  planRestore,
  prepareUndo,
  type LoadedSnapshot,
} from '../core/snapshot';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions, RestorePlanEntry, RestoreResultData } from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { t } from '../i18n';

function actionLabel(action: RestorePlanEntry['action']): string {
  if (action === 'create') return t('restore.actionCreate');
  if (action === 'overwrite') return t('restore.actionOverwrite');
  return t('restore.actionSkip');
}

function renderPlan(snapshot: LoadedSnapshot, entries: RestorePlanEntry[], applied: boolean, undo: boolean): string[] {
  const mode = applied ? t('restore.modeApply') : t('restore.modeDryRun');
  const lines = [
    undo
      ? t('restore.undoPlanHeader', { id: snapshot.meta.id, mode })
      : t('restore.planHeader', { id: snapshot.meta.id, mode }),
    ...(!applied ? [t('restore.planHint')] : []),
  ];
  for (const entry of entries) {
    lines.push(`  ${actionLabel(entry.action)} ${entry.relPath}`);
  }
  if (entries.some((entry) => entry.action === 'skip')) {
    lines.push(t('restore.skipHint'));
  }
  return lines;
}

export async function runRestoreCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const root = options.root ?? defaultScanRoot();

  try {
    if (options.undo === true) {
      const { snapshot, entries } = await prepareUndo(root);
      const apply = options.apply === true && options.dryRun !== true;
      let result: RestoreResultData | undefined;
      if (apply) {
        result = await applyUndo(root, snapshot, entries);
      }

      if (options.json === true) {
        const data = result ?? {
          snapshotId: snapshot.meta.id,
          applied: false,
          entries,
          undo: true,
        };
        return { exitCode: 0, stdout: [toJsonLine('restore', true, data, [])], stderr: [] };
      }

      const lines = renderPlan(snapshot, entries, apply, true);
      if (result) {
        lines.push(t('restore.undone', { count: result.entries.filter((entry) => entry.action !== 'skip').length, id: snapshot.meta.id }));
      }
      return { exitCode: 0, stdout: lines, stderr: [] };
    }

    if (!options.snapshot) {
      if (options.json === true) {
        return {
          exitCode: 1,
          stdout: [toJsonLine('restore', false, { snapshot: null, undo: false }, [toJsonError(COMMAND_ERROR_CODES.MISSING_ARGUMENT, t('restore.usage'))])],
          stderr: [],
        };
      }
      return { exitCode: 1, stdout: [], stderr: [t('restore.usage')] };
    }

    const snapshot = await loadSnapshot(root, options.snapshot);
    const entries = await planRestore(root, snapshot);
    const apply = options.apply === true && options.dryRun !== true;
    let result: RestoreResultData | undefined;
    if (apply) {
      result = await applyRestore(root, snapshot, entries);
    }

    if (options.json === true) {
      const data = result ?? {
        snapshotId: snapshot.meta.id,
        applied: false,
        entries,
        undo: false,
      };
      return { exitCode: 0, stdout: [toJsonLine('restore', true, data, [])], stderr: [] };
    }

    const lines = renderPlan(snapshot, entries, apply, false);
    if (result) {
      const changed = result.entries.filter((entry) => entry.action !== 'skip').length;
      lines.push(t('restore.applied', { count: changed, id: snapshot.meta.id }));
      if (result.backupSnapshotId) {
        lines.push(t('restore.backup', { id: result.backupSnapshotId }));
      }
    }
    return { exitCode: 0, stdout: lines, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      const code = message.startsWith('RESTORE_NO_UNDO')
        ? COMMAND_ERROR_CODES.RESTORE_NO_UNDO
        : message.startsWith('SNAPSHOT_NOT_FOUND')
          ? COMMAND_ERROR_CODES.SNAPSHOT_NOT_FOUND
          : COMMAND_ERROR_CODES.RESTORE_FAILED;
      return {
        exitCode: 1,
        stdout: [toJsonLine('restore', false, { snapshot: options.snapshot ?? null, undo: options.undo === true }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
