import { loadConfig } from '../core/config';

export type Lang = 'en' | 'zh-CN';

const FALLBACK: Lang = 'en';

/** User-facing strings. Machines read `--json` output, which is never localized. */
const DICTIONARIES: Record<Lang, Record<string, string>> = {
  en: {
    'cli.usage': 'Usage: agentdock <scan|export|install|validate|doctor|report|list|diff|config|uninstall|sync> [path]',
    'cli.help.commands': 'Commands: scan, export, install, validate, doctor, report, list, diff, config, uninstall, sync',
    'cli.help.docs': 'Docs: https://github.com/spsz831/AgentDock#readme',
    'cli.version': 'agentdock {version}',
    'sync.usage': 'Usage: agentdock sync <pull|push|status> <targetDir|target.zip> [--apply] [--mode full|selective] [--include rule] [--exclude rule] [--with-env] [--overwrite|--backup]; rollback: agentdock sync --undo',
    'sync.dryRun': 'dry-run — no changes written, use --apply to execute',
    'sync.applied': 'applied',
    'sync.conflictHint': 'conflicts skipped — use --overwrite to replace, or --backup to back up before overwriting',
    'sync.stale': 'stale files on target were kept (not deleted)',
    'sync.backup': 'backup: {path}',
    'sync.envWritten': '.env decrypted and restored with mode 0600',
    'sync.snapshot': 'snapshot: {path} (rollback: agentdock sync --undo)',
    'sync.bundleTime': 'bundle created at: {time}',
    'sync.statusPlan': 'if pulled now: {create} create / {merge} merge / {skip} unchanged / {conflict} drift',
    'sync.statusLocalOnly': 'local only ({count}):',
    'sync.statusRemoteOnly': 'bundle only ({count}):',
    'sync.undoSkipped': 'modified since sync — left untouched',
    'install.complete': 'Install completed: {path}',
    'uninstall.complete': 'Uninstall complete: {path}',
    'uninstall.dryRunHeader': 'Uninstall plan (dry-run — no changes made): {path}',
    'dryrun.header': 'Install plan (dry-run — no changes written):',
    'diff.header': 'Diff vs current target:',
    'plan.summaryDryRun': '{total} entries, {conflicts} conflict(s){hint}',
    'plan.summaryDiff': '{total} entries, {conflicts} would conflict{hint}',
    'plan.forceHint': ' — use --overwrite to force',
    'plan.conflictHint': ' (install would refuse without --overwrite)',
    'config.title': 'Configuration:',
    'config.set': 'set {key} = {value}',
    'config.unknownKey': 'Unknown config key: {key} (valid: {valid})',
    'config.invalidValue': 'Invalid value for {key}: {reason}',
    'config.usage': 'Usage: agentdock config <list|get|set> [key] [value]',
    'config.unset': 'unset {key}',
    'config.file': 'config file: {path}',
    'config.noSettings': '(no settings — command defaults apply)',
    'config.unsetValue': '(unset)',
  },
  'zh-CN': {
    'cli.usage': '用法：agentdock <scan|export|install|validate|doctor|report|list|diff|config|uninstall|sync> [path]',
    'cli.help.commands': '命令：scan、export、install、validate、doctor、report、list、diff、config、uninstall、sync',
    'cli.help.docs': '文档：https://github.com/spsz831/AgentDock#readme',
    'cli.version': 'agentdock {version}',
    'sync.usage': '用法：agentdock sync <pull|push|status> <目标目录|目标.zip> [--apply] [--mode full|selective] [--include 规则] [--exclude 规则] [--with-env] [--overwrite|--backup]；回滚：agentdock sync --undo',
    'sync.dryRun': 'dry-run — 未写入任何改动，--apply 才会执行',
    'sync.applied': '已执行',
    'sync.conflictHint': '冲突项已跳过 —— --overwrite 覆盖，或 --backup 先备份再覆盖',
    'sync.stale': '目标端多余旧文件已保留（未删除）',
    'sync.backup': '备份：{path}',
    'sync.envWritten': '.env 已解密还原（权限 0600）',
    'sync.snapshot': '快照：{path}（回滚：agentdock sync --undo）',
    'sync.bundleTime': 'bundle 生成时间：{time}',
    'sync.statusPlan': '若现在 pull：{create} 新增 / {merge} 合并 / {skip} 一致 / {conflict} 有差异',
    'sync.statusLocalOnly': '仅本机有（{count}）：',
    'sync.statusRemoteOnly': '仅 bundle 有（{count}）：',
    'sync.undoSkipped': '同步后被修改过，保持不动',
    'install.complete': '安装完成：{path}',
    'uninstall.complete': '卸载完成：{path}',
    'uninstall.dryRunHeader': '卸载计划（dry-run — 未做任何改动）：{path}',
    'dryrun.header': '安装计划（dry-run — 未写入任何文件）：',
    'diff.header': '与当前目标机的差异：',
    'plan.summaryDryRun': '{total} 项，{conflicts} 处冲突{hint}',
    'plan.summaryDiff': '{total} 项，{conflicts} 处会冲突{hint}',
    'plan.forceHint': ' — 使用 --overwrite 强制覆盖',
    'plan.conflictHint': '（不使用 --overwrite 安装会拒绝）',
    'config.title': '当前配置：',
    'config.set': '已设置 {key} = {value}',
    'config.unknownKey': '未知配置项：{key}（合法值：{valid}）',
    'config.invalidValue': '配置项 {key} 的值无效：{reason}',
    'config.usage': '用法：agentdock config <list|get|set> [key] [value]',
    'config.unset': '已清除 {key}',
    'config.file': '配置文件：{path}',
    'config.noSettings': '（暂无设置 — 使用命令默认值）',
    'config.unsetValue': '（未设置）',
  },
};

/** Normalize a raw locale string to a supported Lang, or null if unsupported. */
export function normalizeLang(value?: string): Lang | null {
  if (!value) return null;
  const v = value.toLowerCase();
  if (v === 'en' || v === 'english') return 'en';
  if (v === 'zh' || v === 'zh-cn' || v === 'zh_cn' || v === 'cn' || v === 'chinese') return 'zh-CN';
  return null;
}

function langFromEnv(): Lang | null {
  return normalizeLang(typeof process !== 'undefined' ? process.env.AGENTDOCK_LANG : undefined);
}

let currentLang: Lang = langFromEnv() ?? FALLBACK;

export function getLang(): Lang {
  return currentLang;
}

/**
 * Resolve the active language. Precedence: `AGENTDOCK_LANG` env > `lang` in
 * AgentDock config > English fallback. Call once at CLI startup.
 */
export async function initI18n(): Promise<void> {
  const envLang = langFromEnv();
  if (envLang) {
    currentLang = envLang;
    return;
  }
  try {
    const cfg = await loadConfig();
    const cfgLang = normalizeLang(cfg.lang);
    if (cfgLang) {
      currentLang = cfgLang;
    }
  } catch {
    // keep env/default
  }
}

/** Translate a key with optional `{var}` interpolation. Falls back to English, then the key itself. */
export function t(key: string, vars?: Record<string, string | number>): string {
  const dict = DICTIONARIES[currentLang] ?? DICTIONARIES[FALLBACK];
  let str = dict[key] ?? DICTIONARIES[FALLBACK][key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      str = str.replace(new RegExp(`\\{${name}\\}`, 'g'), String(value));
    }
  }
  return str;
}

/** Test-only: force a language. Pass `undefined` to reset to env/default. */
export function setLangForTest(lang?: Lang): void {
  currentLang = lang ?? langFromEnv() ?? FALLBACK;
}
