#!/usr/bin/env node
import { runExportCommand } from './commands/export';
import { runInstallCommand } from './commands/install';
import { runScanCommand } from './commands/scan';
import { runDoctorCommand } from './commands/doctor';
import { runReportCommand } from './commands/report';
import { runListCommand } from './commands/list';
import { runValidateCommand } from './commands/validate';
import { runDiffCommand } from './commands/diff';
import { runConfigCommand } from './commands/config';
import { runUninstallCommand } from './commands/uninstall';
import { runSyncCommand } from './commands/sync';
import { runSnapshotCommand } from './commands/snapshot';
import { runRestoreCommand } from './commands/restore';
import { runHistoryCommand } from './commands/history';
import { runRecoverCommand } from './commands/recover';
import { runAgentsCommand } from './commands/agents';
import { runFixCommand } from './commands/fix';
import { runRepairCommand } from './commands/repair';
import { runPackCommand } from './commands/pack';
import { runVerifyCommand } from './commands/verify';
import { runAttestCommand } from './commands/attest';
import { runKeygenCommand } from './commands/keygen';
import { runSignCommand } from './commands/sign';
import { initI18n, t } from './i18n';
import type { CommandResult, ParsedCliOptions } from './manifest/types';
import pkg from '../package.json';

/** 每个命令对应的用法说明 key，用于 `agentdock <命令> --help` 与 `agentdock help <命令>`。 */
const COMMAND_USAGE: Record<string, string> = {
  scan: 'scan.usage',
  export: 'export.usage',
  pack: 'pack.usage',
  install: 'install.usage',
  verify: 'verify.usage',
  attest: 'attest.usage',
  keygen: 'keygen.usage',
  sign: 'sign.usage',
  validate: 'validate.usage',
  doctor: 'doctor.usage',
  report: 'report.usage',
  list: 'list.usage',
  diff: 'diff.usage',
  config: 'config.usage',
  uninstall: 'uninstall.usage',
  sync: 'sync.usage',
  snapshot: 'snapshot.usage',
  history: 'history.usage',
  recover: 'recover.usage',
  restore: 'restore.usage',
  agents: 'agents.usage',
  fix: 'fix.usage',
  repair: 'repair.usage',
};

function parseCliOptions(args: string[]): { positionals: string[]; options: ParsedCliOptions } {
  const positionals: string[] = [];
  const options: ParsedCliOptions = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--overwrite') {
      options.overwrite = true;
      continue;
    }
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--all') {
      options.all = true;
      continue;
    }
    if (arg === '--verbose') {
      options.verbose = true;
      continue;
    }
    if (arg === '--backup') {
      options.backup = true;
      continue;
    }
    if (arg === '--force') {
      options.force = true;
      continue;
    }
    if (arg === '--apply') {
      options.apply = true;
      continue;
    }
    if (arg === '--with-env') {
      options.withEnv = true;
      continue;
    }
    if (arg === '--undo') {
      options.undo = true;
      continue;
    }
    if (arg === '--since-last') {
      options.sinceLast = true;
      continue;
    }
    if (arg === '--redact') {
      options.redact = true;
      continue;
    }
    if (arg === '--exit-code') {
      options.exitCode = true;
      continue;
    }
    if (arg === '--if-changed') {
      options.ifChanged = true;
      continue;
    }
    if (arg === '--baseline') {
      const nextArg = args[index + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        options.baseline = nextArg;
        index += 1;
      } else {
        positionals.push(arg);
      }
      continue;
    }
    if (arg === '--zip') {
      options.zip = true;
      continue;
    }
    if (arg === '--strict') {
      options.strict = true;
      continue;
    }
    if (arg === '--mode' || arg === '--include' || arg === '--exclude' || arg === '--config') {
      const nextArg = args[index + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        if (arg === '--mode') options.mode = nextArg === 'selective' ? 'selective' : 'full';
        if (arg === '--include') (options.include ??= []).push(nextArg);
        if (arg === '--exclude') (options.exclude ??= []).push(nextArg);
        if (arg === '--config') options.config = nextArg;
        index += 1;
      } else {
        positionals.push(arg);
      }
      continue;
    }
    if (arg === '--write') {
      const nextArg = args[index + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        options.writePath = nextArg;
        index += 1;
      } else {
        positionals.push(arg);
      }
      continue;
    }
    if (arg === '--agent' || arg === '--root' || arg === '--out') {
      const nextArg = args[index + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        if (arg === '--agent') options.agent = nextArg as ParsedCliOptions['agent'];
        if (arg === '--root') options.root = nextArg;
        if (arg === '--out') options.out = nextArg;
        index += 1;
      } else {
        positionals.push(arg);
      }
      continue;
    }
    if (arg === '--profile') {
      const nextArg = args[index + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        options.profile = nextArg === 'xinchuang' ? 'xinchuang' : 'default';
        index += 1;
      } else {
        positionals.push(arg);
      }
      continue;
    }
    if (arg === '--from-scan' || arg === '--env' || arg === '--package') {
      const nextArg = args[index + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        if (arg === '--from-scan') options.fromScan = nextArg;
        if (arg === '--env') options.env = nextArg;
        if (arg === '--package') options.package = nextArg;
        index += 1;
      } else {
        positionals.push(arg);
      }
      continue;
    }
    if (arg === '--key' || arg === '--signature' || arg === '--snapshot') {
      const nextArg = args[index + 1];
      if (nextArg && !nextArg.startsWith('--')) {
        if (arg === '--key') options.key = nextArg;
        if (arg === '--signature') options.signature = nextArg;
        if (arg === '--snapshot') options.snapshot = nextArg;
        index += 1;
      } else {
        positionals.push(arg);
      }
      continue;
    }
    positionals.push(arg);
  }

  return { positionals, options };
}

export async function runCli(args: string[]): Promise<CommandResult> {
  await initI18n();
  const [command, ...rest] = args;

  if (command === '--help' || command === '-h' || command === 'help') {
    const targetUsage = rest[0] ? COMMAND_USAGE[rest[0]] : undefined;
    if (targetUsage) {
      return { exitCode: 0, stdout: [t(targetUsage), t('cli.help.agent')], stderr: [] };
    }
    return {
      exitCode: 0,
      stdout: [t('cli.usage'), t('cli.help.commands'), t('cli.help.agent'), t('fix.help'), t('repair.help'), t('cli.help.docs')],
      stderr: [],
    };
  }

  if (command && (rest.includes('--help') || rest.includes('-h'))) {
    const usageKey = COMMAND_USAGE[command];
    if (usageKey) {
      return { exitCode: 0, stdout: [t(usageKey), t('cli.help.agent')], stderr: [] };
    }
  }

  if (command === '--version' || command === '-v' || command === 'version') {
    return {
      exitCode: 0,
      stdout: [t('cli.version', { version: pkg.version })],
      stderr: [],
    };
  }

  const { positionals, options } = parseCliOptions(rest);

  switch (command) {
    case 'validate':
      return runValidateCommand(positionals[0], options);
    case 'export':
      return runExportCommand(positionals[0], options);
    case 'pack':
      return runPackCommand(options);
    case 'install':
      return runInstallCommand(positionals[0], positionals[1], options);
    case 'verify':
      return runVerifyCommand(positionals[0], options);
    case 'attest':
      return runAttestCommand(positionals[0], options);
    case 'keygen':
      return runKeygenCommand(options);
    case 'sign':
      return runSignCommand(positionals[0], options);
    case 'scan':
      return runScanCommand(options);
    case 'doctor':
      return runDoctorCommand(options);
    case 'report':
      return runReportCommand(options);
    case 'list':
      return runListCommand(options);
    case 'diff':
      return runDiffCommand(positionals[0], positionals[1], options);
    case 'config':
      return runConfigCommand(positionals, options);
    case 'uninstall':
      return runUninstallCommand(positionals[0], positionals[1], options);
    case 'sync':
      return runSyncCommand(positionals[0], positionals[1], options);
    case 'snapshot':
      return runSnapshotCommand(positionals[0], positionals[1], options);
    case 'restore':
      return runRestoreCommand(options);
    case 'history':
      return runHistoryCommand(options);
    case 'recover':
      return runRecoverCommand(options);
    case 'agents':
      return runAgentsCommand(options);
    case 'fix':
      return runFixCommand(options);
    case 'repair':
      return runRepairCommand(options);
    default:
      return {
        exitCode: 1,
        stdout: [],
        stderr: [t('cli.usage')],
      };
  }
}

async function main() {
  const result = await runCli(process.argv.slice(2));
  for (const line of result.stdout) {
    console.log(line);
  }
  for (const line of result.stderr) {
    console.error(line);
  }
  process.exitCode = result.exitCode;
}

if (require.main === module) {
  void main();
}
