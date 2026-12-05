import { defaultScanRoot } from '../core/scan';
import {
  applyRestore,
  applyUndo,
  configFilesFor,
  listSnapshots,
  loadSnapshot,
  planRestore,
  prepareUndo,
  snapshotsDir,
} from '../core/snapshot';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type {
  CommandResult,
  ParsedCliOptions,
  RecoverCandidate,
  RecoverData,
  RestorePlanEntry,
  RestoreResultData,
  SnapshotMeta,
} from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { t } from '../i18n';

const ACTION_LABELS: Record<RestorePlanEntry['action'], string> = {
  create: 'CREATE   ',
  overwrite: 'OVERWRITE',
  skip: 'SKIP     ',
};

/**
 * 完整度评分：文件齐全度 60 + 顶层键 20 + env 10 + MCP 10，
 * 脱敏快照无法还原真实密钥，扣 20 分。
 */
function scoreSnapshot(meta: SnapshotMeta, knownFiles?: Set<string>): RecoverCandidate {
  // `all` 快照覆盖多个工具，缺失文件应以"历史快照里出现过的文件"为参照，
  // 否则会把这台机器没装的工具配置全部算成缺失，评分失真。
  const expected = meta.agent === 'all'
    ? [...(knownFiles ?? new Set(meta.files.map((file) => file.relPath)))]
    : configFilesFor(meta.agent);
  const present = new Set(meta.files.map((file) => file.relPath));
  const missingFiles = expected.filter((relPath) => !present.has(relPath));
  const fileRatio = expected.length === 0 ? 1 : (expected.length - missingFiles.length) / expected.length;

  const breakdown = {
    files: Math.round(fileRatio * 60),
    keys: Math.min(20, meta.counts.topLevelKeys),
    env: Math.min(10, meta.counts.envKeys),
    mcp: Math.min(10, meta.counts.mcpCount * 5),
    redactedPenalty: meta.redacted ? -20 : 0,
  };
  const raw = breakdown.files + breakdown.keys + breakdown.env + breakdown.mcp + breakdown.redactedPenalty;

  return {
    id: meta.id,
    createdAt: meta.createdAt,
    agent: meta.agent,
    files: meta.files.length,
    redacted: meta.redacted,
    score: Math.max(0, Math.min(100, raw)),
    breakdown,
    missingFiles,
  };
}

async function buildCandidates(root: string): Promise<RecoverCandidate[]> {
  const list = await listSnapshots(root);
  const snapshots = [];
  for (const item of list) {
    snapshots.push(await loadSnapshot(root, item.id));
  }
  const knownFiles = new Set(snapshots.flatMap((snapshot) => (
    snapshot.meta.files.map((file) => file.relPath)
  )));

  const candidates = snapshots.map((snapshot) => scoreSnapshot(snapshot.meta, knownFiles));
  return candidates.sort((a, b) => b.score - a.score || b.id.localeCompare(a.id));
}

function renderCandidates(candidates: RecoverCandidate[], dir: string): string[] {
  const lines = [t('recover.header', { count: candidates.length, dir })];
  for (const candidate of candidates) {
    lines.push(t('recover.candidate', {
      score: candidate.score,
      id: candidate.id,
      agent: candidate.agent,
      files: candidate.files,
      redacted: candidate.redacted ? ' [redacted]' : '',
    }));
    if (candidate.missingFiles.length > 0) {
      lines.push(t('recover.missing', { files: candidate.missingFiles.join(', ') }));
    }
  }
  return lines;
}

function renderPlan(candidate: RecoverCandidate, entries: RestorePlanEntry[], applied: boolean): string[] {
  const mode = applied ? t('restore.modeApply') : t('restore.modeDryRun');
  const lines = [t('recover.planLine', { id: candidate.id, score: candidate.score, mode })];
  for (const entry of entries) {
    lines.push(`  ${ACTION_LABELS[entry.action]} ${entry.relPath}`);
  }
  return lines;
}

async function runUndo(root: string, options: ParsedCliOptions): Promise<CommandResult> {
  const { snapshot, entries } = await prepareUndo(root);
  const apply = options.apply === true && options.dryRun !== true;
  const result = apply ? await applyUndo(root, snapshot, entries) : undefined;

  if (options.json === true) {
    const data: RecoverData = {
      dir: snapshotsDir(root),
      candidates: [],
      restored: result ?? {
        snapshotId: snapshot.meta.id,
        applied: false,
        entries,
        undo: true,
      },
    };
    return { exitCode: 0, stdout: [toJsonLine('recover', true, data, [])], stderr: [] };
  }

  const mode = apply ? t('restore.modeApply') : t('restore.modeDryRun');
  const lines = [t('restore.undoPlanHeader', { id: snapshot.meta.id, mode })];
  for (const entry of entries) {
    lines.push(`  ${ACTION_LABELS[entry.action]} ${entry.relPath}`);
  }
  if (result) {
    lines.push(t('recover.undone', {
      count: result.entries.filter((entry) => entry.action !== 'skip').length,
      id: snapshot.meta.id,
    }));
  }
  return { exitCode: 0, stdout: lines, stderr: [] };
}

export async function runRecoverCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const root = options.root ?? defaultScanRoot();

  try {
    if (options.undo === true) {
      return await runUndo(root, options);
    }

    const candidates = await buildCandidates(root);
    if (candidates.length === 0) {
      if (options.json === true) {
        const data: RecoverData = { dir: snapshotsDir(root), candidates: [] };
        return { exitCode: 0, stdout: [toJsonLine('recover', true, data, [])], stderr: [] };
      }
      return { exitCode: 0, stdout: [t('recover.empty')], stderr: [] };
    }

    const recommended = candidates[0].id;
    const chosen = options.snapshot
      ? candidates.find((candidate) => candidate.id === options.snapshot)
        ?? scoreSnapshot((await loadSnapshot(root, options.snapshot)).meta)
      : candidates[0];

    const apply = options.apply === true && options.dryRun !== true;
    let result: RestoreResultData | undefined;
    let planEntries: RestorePlanEntry[] | undefined;

    if (apply) {
      const snapshot = await loadSnapshot(root, chosen.id);
      const entries = await planRestore(root, snapshot);
      result = await applyRestore(root, snapshot, entries);
      planEntries = result.entries;
    } else if (options.snapshot) {
      planEntries = await planRestore(root, await loadSnapshot(root, chosen.id));
    }

    if (options.json === true) {
      const data: RecoverData = {
        dir: snapshotsDir(root),
        candidates,
        recommended,
        restored: result,
      };
      return { exitCode: 0, stdout: [toJsonLine('recover', true, data, [])], stderr: [] };
    }

    const lines = renderCandidates(candidates, snapshotsDir(root));
    lines.push(t('recover.recommended', { id: recommended }));
    if (planEntries) {
      lines.push(...renderPlan(chosen, planEntries, apply));
    }
    if (result) {
      lines.push(t('recover.applied', {
        count: result.entries.filter((entry) => entry.action !== 'skip').length,
        id: chosen.id,
      }));
      if (result.backupSnapshotId) {
        lines.push(t('recover.backup', { id: result.backupSnapshotId }));
      }
    } else if (!options.snapshot) {
      lines.push(t('recover.hint'));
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
        stdout: [toJsonLine('recover', false, { snapshot: options.snapshot ?? null, undo: options.undo === true }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
