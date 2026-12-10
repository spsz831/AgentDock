#!/usr/bin/env node
import { initI18n, t } from './i18n';
import type { CommandResult, ParsedCliOptions } from './manifest/types';
import pkg from '../package.json';

/**
 * 命令实现按需加载（懒加载）。
 *
 * 一次性 CLI 的启动成本几乎全在"模块图"上：静态 import 23 个命令，等于把
 * yaml / ajv / smol-toml / diff 这些重依赖全部加载一遍，`--version` 也要 330 ms。
 * 改成运行时 require 后，`--version` / `--help` 只付 i18n 的成本，每个命令也只为
 * 自己的依赖付费。
 */
type CommandRunner = (positionals: string[], options: ParsedCliOptions) => Promise<CommandResult>;

const COMMAND_RUNNERS: Record<string, CommandRunner> = {
  validate: async (p, o) => (await import('./commands/validate')).runValidateCommand(p[0], o),
  export: async (p, o) => (await import('./commands/export')).runExportCommand(p[0], o),
  pack: async (_p, o) => (await import('./commands/pack')).runPackCommand(o),
  install: async (p, o) => (await import('./commands/install')).runInstallCommand(p[0], p[1], o),
  verify: async (p, o) => (await import('./commands/verify')).runVerifyCommand(p[0], o),
  attest: async (p, o) => (await import('./commands/attest')).runAttestCommand(p[0], o),
  keygen: async (_p, o) => (await import('./commands/keygen')).runKeygenCommand(o),
  sign: async (p, o) => (await import('./commands/sign')).runSignCommand(p[0], o),
  scan: async (_p, o) => (await import('./commands/scan')).runScanCommand(o),
  doctor: async (_p, o) => (await import('./commands/doctor')).runDoctorCommand(o),
  report: async (_p, o) => (await import('./commands/report')).runReportCommand(o),
  list: async (_p, o) => (await import('./commands/list')).runListCommand(o),
  diff: async (p, o) => (await import('./commands/diff')).runDiffCommand(p[0], p[1], o),
  config: async (p, o) => (await import('./commands/config')).runConfigCommand(p, o),
  uninstall: async (p, o) => (await import('./commands/uninstall')).runUninstallCommand(p[0], p[1], o),
  sync: async (p, o) => (await import('./commands/sync')).runSyncCommand(p[0], p[1], o),
  snapshot: async (p, o) => (await import('./commands/snapshot')).runSnapshotCommand(p[0], p[1], o),
  restore: async (_p, o) => (await import('./commands/restore')).runRestoreCommand(o),
  history: async (_p, o) => (await import('./commands/history')).runHistoryCommand(o),
  recover: async (_p, o) => (await import('./commands/recover')).runRecoverCommand(o),
  agents: async (_p, o) => (await import('./commands/agents')).runAgentsCommand(o),
  fix: async (_p, o) => (await import('./commands/fix')).runFixCommand(o),
  repair: async (_p, o) => (await import('./commands/repair')).runRepairCommand(o),
};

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
    if (arg === '--no-cache') {
      options.noCache = true;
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
      stdout: [
        t('cli.usage'),
        '',
        ...Object.keys(COMMAND_USAGE).map((name) => t(`cli.cmd.${name}`)),
        '',
        t('cli.help.agent'),
        t('cli.help.docs'),
      ],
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

  const runner = COMMAND_RUNNERS[command];
  if (!runner) {
    return {
      exitCode: 1,
      stdout: [],
      stderr: [t('cli.usage')],
    };
  }
  return runner(positionals, options);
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
