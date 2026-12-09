import { defaultScanRoot } from '../core/scan';
import {
  listSnapshots,
  loadSnapshot,
  readSnapshotContents,
  snapshotsDir,
  type LoadedSnapshot,
} from '../core/snapshot';
import { buildSnapshotDiff } from '../core/snapshot-diff';
import { normalizeAgentId } from '../agents/registry';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type {
  CommandResult,
  ParsedCliOptions,
  SnapshotAgent,
  SnapshotHistoryData,
  SnapshotHistoryEntry,
} from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { t } from '../i18n';

const MAX_HIGHLIGHTS = 5;

async function diffBetween(older: LoadedSnapshot, newer: LoadedSnapshot) {
  const before = await readSnapshotContents(older);
  const after = await readSnapshotContents(newer);
  const files = new Set<string>([
    ...older.meta.files.map((file) => file.relPath),
    ...newer.meta.files.map((file) => file.relPath),
  ]);
  return buildSnapshotDiff({ from: older.meta.id, to: newer.meta.id, files: [...files], before, after });
}

function matchesAgent(entryAgent: SnapshotAgent, agent?: SnapshotAgent): boolean {
  if (!agent || agent === 'all') {
    return true;
  }
  return entryAgent === agent || entryAgent === 'all';
}

function comparableSnapshot(entryAgent: SnapshotAgent, olderAgent: SnapshotAgent): boolean {
  return entryAgent === olderAgent;
}

export async function runHistoryCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const root = options.root ?? defaultScanRoot();

  try {
    const agentFilter = options.agent ? normalizeAgentId(options.agent) : undefined;
    const all = await listSnapshots(root);
    const filtered = all.filter((entry) => matchesAgent(entry.agent, agentFilter));
    const dir = snapshotsDir(root);

    if (options.json === true) {
      const entries = await buildEntries(root, filtered);
      const data: SnapshotHistoryData = { dir, entries };
      return { exitCode: 0, stdout: [toJsonLine('history', true, data, [])], stderr: [] };
    }

    if (filtered.length === 0) {
      return { exitCode: 0, stdout: [t('history.empty')], stderr: [] };
    }

    const entries = await buildEntries(root, filtered);
    const lines = [t('history.header', { count: entries.length, dir })];
    for (const entry of entries) {
      const summary = entry.baseline
        ? t('history.baseline')
        : t('history.changes', entry.changes);
      lines.push(t('history.entry', {
        id: entry.id,
        agent: entry.agent,
        files: entry.files,
        summary,
      }));
      if (entry.baseline) {
        lines.push(t('history.baselineHint'));
      }
      for (const highlight of entry.highlights) {
        lines.push(t('history.highlight', { path: highlight }));
      }
    }
    return { exitCode: 0, stdout: lines, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      return {
        exitCode: 1,
        stdout: [toJsonLine('history', false, { dir: snapshotsDir(root), entries: [] }, [toJsonError(COMMAND_ERROR_CODES.SNAPSHOT_FAILED, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}

async function buildEntries(
  root: string,
  filtered: Awaited<ReturnType<typeof listSnapshots>>,
): Promise<SnapshotHistoryEntry[]> {
  const entries: SnapshotHistoryEntry[] = [];
  for (let index = 0; index < filtered.length; index += 1) {
    const item = filtered[index];
    const older = filtered.slice(index + 1).find((candidate) => comparableSnapshot(item.agent, candidate.agent));
    if (!older) {
      entries.push({
        id: item.id,
        createdAt: item.createdAt,
        agent: item.agent,
        files: item.files,
        redacted: item.redacted,
        baseline: true,
        changes: { added: 0, removed: 0, modified: 0 },
        highlights: [],
      });
      continue;
    }

    const newerSnapshot = await loadSnapshot(root, item.id);
    const olderSnapshot = await loadSnapshot(root, older.id);
    const diff = await diffBetween(olderSnapshot, newerSnapshot);
    const changes = { added: 0, removed: 0, modified: 0 };
    for (const change of diff.changes) {
      changes[change.change] += 1;
    }
    entries.push({
      id: item.id,
      createdAt: item.createdAt,
      agent: item.agent,
      files: item.files,
      redacted: item.redacted,
      baseline: false,
      changes,
      highlights: diff.changes.slice(0, MAX_HIGHLIGHTS).map((change) => change.path),
    });
  }
  return entries;
}
