import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { defaultScanRoot } from '../core/scan';
import { loadConfig } from '../core/config';
import {
  syncPull,
  syncPush,
  syncStatus,
  syncUndo,
  type SyncOptions,
  type SyncPullResult,
  type SyncPushResult,
  type SyncStatusResult,
} from '../core/sync';
import { COMMAND_ERROR_CODES } from '../constants/command-error-codes';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { toJsonError, toJsonLine } from '../utils/command-json';
import { renderPlan } from '../utils/plan-render';
import { pathExists } from '../utils/fs';
import { t } from '../i18n';

interface SyncFileConfig {
  agent?: 'claude' | 'codex' | 'all';
  mode?: 'full' | 'selective';
  include?: string[];
  exclude?: string[];
  withEnv?: boolean;
}

/** 读取 sync.yaml（--config 指定或 ./sync.yaml），CLI flag 优先于文件。 */
async function loadSyncFile(configPath?: string): Promise<SyncFileConfig> {
  const p = configPath ? path.resolve(configPath) : path.resolve('sync.yaml');
  if (!(await pathExists(p))) {
    if (configPath) {
      throw new Error(`SYNC_CONFIG_MISSING: ${p}`);
    }
    return {};
  }
  const parsed = YAML.parse(await fs.readFile(p, 'utf8')) as SyncFileConfig | null;
  return parsed ?? {};
}

const PUSH_LABELS: Record<string, string> = {
  create: 'CREATE   ',
  overwrite: 'OVERWRITE',
  skip: 'SKIP     ',
  conflict: 'CONFLICT ',
  stale: 'STALE    ',
};

function renderPush(result: SyncPushResult): string[] {
  const lines = [
    `sync push → ${result.target} (${result.applied ? t('sync.applied') : t('sync.dryRun')})`,
  ];
  for (const entry of result.entries) {
    lines.push(`  ${PUSH_LABELS[entry.action]} ${entry.path}`);
  }
  if (result.conflicts.length > 0) {
    lines.push(`  ${t('sync.conflictHint')}`);
  }
  if (result.stale.length > 0) {
    lines.push(`  ${t('sync.stale')}`);
  }
  if (result.backupPath) {
    lines.push(`  ${t('sync.backup', { path: result.backupPath })}`);
  }
  return lines;
}

function renderPull(result: SyncPullResult): string[] {
  const lines = [
    `sync pull → ${result.plan.targetPath} (${result.applied ? t('sync.applied') : t('sync.dryRun')})`,
    ...renderPlan(result.plan, 'dry-run', `  bundle: ${result.target}`),
  ];
  if (result.plan.conflicts.length > 0) {
    lines.push(`  ${t('sync.conflictHint')}`);
  }
  if (result.envWritten) {
    lines.push(`  ${t('sync.envWritten')}`);
  }
  if (result.snapshotPath) {
    lines.push(`  ${t('sync.snapshot', { path: result.snapshotPath })}`);
  }
  return lines;
}

function renderStatus(result: SyncStatusResult): string[] {
  const lines = [`sync status → ${result.target}`];
  if (result.bundleCreatedAt) {
    lines.push(`  ${t('sync.bundleTime', { time: result.bundleCreatedAt })}`);
  }
  lines.push(`  ${t('sync.statusPlan', result.plan)}`);
  lines.push(`  ${t('sync.statusLocalOnly', { count: result.localOnly.length })}`);
  for (const id of result.localOnly) {
    lines.push(`    + ${id}`);
  }
  lines.push(`  ${t('sync.statusRemoteOnly', { count: result.remoteOnly.length })}`);
  for (const id of result.remoteOnly) {
    lines.push(`    - ${id}`);
  }
  return lines;
}

export async function runSyncCommand(
  action?: string,
  target?: string,
  options: ParsedCliOptions = {},
): Promise<CommandResult> {
  const root = options.root ?? defaultScanRoot();

  try {
    if (action === '--help' || action === '-h' || action === 'help') {
      return { exitCode: 0, stdout: [t('sync.usage')], stderr: [] };
    }

    if (options.undo === true) {
      const result = await syncUndo(root);
      if (options.json === true) {
        return { exitCode: 0, stdout: [toJsonLine('sync', true, result, [])], stderr: [] };
      }
      const lines = [`sync undo ← ${result.snapshotPath}`];
      for (const rel of result.restored) {
        lines.push(`  RESTORED ${rel}`);
      }
      for (const rel of result.removed) {
        lines.push(`  REMOVED  ${rel}`);
      }
      for (const rel of result.skippedModified) {
        lines.push(`  MODIFIED ${rel} (${t('sync.undoSkipped')})`);
      }
      return { exitCode: 0, stdout: lines, stderr: [] };
    }

    if (!action || !['pull', 'push', 'status'].includes(action) || !target) {
      const message = t('sync.usage');
      if (options.json === true) {
        return {
          exitCode: 1,
          stdout: [toJsonLine('sync', false, { action: action ?? null, target: target ?? null }, [toJsonError(COMMAND_ERROR_CODES.MISSING_ARGUMENT, message)])],
          stderr: [],
        };
      }
      return { exitCode: 1, stdout: [], stderr: [message] };
    }

    const file = await loadSyncFile(options.config);
    const config = await loadConfig();
    const syncAgent = options.agent ?? file.agent ?? config.agent ?? 'all';
    if (syncAgent !== 'claude' && syncAgent !== 'codex' && syncAgent !== 'all') {
      throw new Error(
        `SYNC_AGENT_UNSUPPORTED: 同步依赖语义扫描，暂只支持 claude / codex / all；${syncAgent} 可先用 snapshot push/pull 分发配置快照`,
      );
    }
    const opts: SyncOptions = {
      target,
      root,
      agent: syncAgent,
      mode: options.mode ?? file.mode ?? 'full',
      include: options.include ?? file.include ?? [],
      exclude: options.exclude ?? file.exclude ?? [],
      apply: options.apply === true && options.dryRun !== true,
      overwrite: options.overwrite === true,
      backup: options.backup === true,
      withEnv: options.withEnv ?? file.withEnv ?? false,
      envPath: options.env,
    };

    if (action === 'push') {
      const result = await syncPush(opts);
      if (options.json === true) {
        return { exitCode: 0, stdout: [toJsonLine('sync', true, result, [])], stderr: [] };
      }
      return { exitCode: 0, stdout: renderPush(result), stderr: [] };
    }
    if (action === 'pull') {
      const result = await syncPull(opts);
      if (options.json === true) {
        return { exitCode: 0, stdout: [toJsonLine('sync', true, result, [])], stderr: [] };
      }
      return { exitCode: 0, stdout: renderPull(result), stderr: [] };
    }

    const result = await syncStatus(opts);
    if (options.json === true) {
      return { exitCode: 0, stdout: [toJsonLine('sync', true, result, [])], stderr: [] };
    }
    return { exitCode: 0, stdout: renderStatus(result), stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json === true) {
      const code = message.startsWith('SYNC_ENV') || message.startsWith('SYNC_PASSPHRASE')
        ? COMMAND_ERROR_CODES.SYNC_ENV_FAILED
        : COMMAND_ERROR_CODES.SYNC_FAILED;
      return {
        exitCode: 1,
        stdout: [toJsonLine('sync', false, { action: action ?? null, target: target ?? null }, [toJsonError(code, message)])],
        stderr: [],
      };
    }
    return { exitCode: 1, stdout: [], stderr: [message] };
  }
}
