import { defaultScanRoot } from '../core/scan';
import {
  createSnapshot,
  exportSnapshot,
  findUnchangedSnapshot,
  importSnapshots,
  listSnapshots,
  snapshotsDir,
} from '../core/snapshot';
import { normalizeAgentId } from '../agents/registry';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { t } from '../i18n';

type SnapshotAction = 'create' | 'list' | 'push' | 'pull' | 'help';

function assertAction(action: string | undefined): SnapshotAction | null {
  if (!action || action === 'create') return 'create';
  if (action === 'list' || action === '--list') return 'list';
  if (action === 'push') return 'push';
  if (action === 'pull') return 'pull';
  if (action === 'help' || action === '--help' || action === '-h') return 'help';
  return null;
}

export async function runSnapshotCommand(
  action?: string,
  target?: string,
  options: ParsedCliOptions = {},
): Promise<CommandResult> {
  const root = options.root ?? defaultScanRoot();
  const resolved = assertAction(action);

  if (resolved === null) {
    return {
      exitCode: 1,
      stdout: [],
      stderr: [t('snapshot.usage')],
    };
  }

  if (resolved === 'help') {
    return { exitCode: 0, stdout: [t('snapshot.usage')], stderr: [] };
  }

  try {
    if (resolved === 'push' || resolved === 'pull') {
      if (!target) {
        return { exitCode: 1, stdout: [], stderr: [t(`snapshot.${resolved}Usage`)] };
      }

      if (resolved === 'push') {
        const result = await exportSnapshot(root, target, options.snapshot, options.force === true);
        if (options.json === true) {
          return {
            exitCode: 0,
            stdout: [toJsonLine('snapshot', true, { action: 'push', ...result }, [])],
            stderr: [],
          };
        }
        return { exitCode: 0, stdout: [t('snapshot.pushed', { id: result.id, dest: result.dest })], stderr: [] };
      }

      const result = await importSnapshots(root, target, options.force === true);
      if (options.json === true) {
        return {
          exitCode: 0,
          stdout: [toJsonLine('snapshot', true, { action: 'pull', ...result }, [])],
          stderr: [],
        };
      }
      const lines: string[] = [];
      if (result.imported.length > 0) {
        lines.push(t('snapshot.pulled', { count: result.imported.length, ids: result.imported.join(', ') }));
      }
      if (result.skipped.length > 0) {
        lines.push(t('snapshot.pullSkipped', { ids: result.skipped.join(', ') }));
      }
      if (lines.length === 0) {
        lines.push(t('snapshot.pullNone'));
      }
      return { exitCode: 0, stdout: lines, stderr: [] };
    }

    if (resolved === 'list') {
      const snapshots = await listSnapshots(root);
      const dir = snapshotsDir(root);
      if (options.json === true) {
        return {
          exitCode: 0,
          stdout: [toJsonLine('snapshot', true, { action: 'list', dir, snapshots }, [])],
          stderr: [],
        };
      }
      if (snapshots.length === 0) {
        return { exitCode: 0, stdout: [t('snapshot.empty')], stderr: [] };
      }
      const lines = [t('snapshot.listHeader', { count: snapshots.length, dir })];
      for (const item of snapshots) {
        lines.push(t('snapshot.listItem', {
          id: item.id,
          agent: item.agent,
          files: item.files,
          redacted: item.redacted ? ' [redacted]' : '',
        }));
      }
      return { exitCode: 0, stdout: lines, stderr: [] };
    }

    const agent = normalizeAgentId(options.agent ?? 'all');

    if (options.ifChanged === true) {
      const unchanged = await findUnchangedSnapshot(root, agent);
      if (unchanged) {
        if (options.json === true) {
          return {
            exitCode: 0,
            stdout: [toJsonLine('snapshot', true, {
              action: 'create',
              created: false,
              skipped: true,
              snapshotId: unchanged.id,
              agent,
              root,
            }, [])],
            stderr: [],
          };
        }
        return { exitCode: 0, stdout: [t('snapshot.unchanged', { id: unchanged.id })], stderr: [] };
      }
    }

    const meta = await createSnapshot({ root, agent, redact: options.redact === true });

    if (options.json === true) {
      return {
        exitCode: 0,
        stdout: [toJsonLine('snapshot', true, { action: 'create', created: true, ...meta }, [])],
        stderr: [],
      };
    }

    return {
      exitCode: 0,
      stdout: [
        t('snapshot.created', { id: meta.id }),
        t('snapshot.location', { path: snapshotsDir(root) }),
        t('snapshot.files', {
          count: meta.files.length,
          files: meta.files.map((file) => file.relPath).join(', '),
        }),
        t('snapshot.counts', {
          top: meta.counts.topLevelKeys,
          env: meta.counts.envKeys,
          mcp: meta.counts.mcpCount,
        }),
        meta.redacted ? t('snapshot.redacted') : t('snapshot.plaintext'),
      ],
      stderr: [],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('snapshot', false, { action: resolved }, [toJsonError(COMMAND_ERROR_CODES.SNAPSHOT_FAILED, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
