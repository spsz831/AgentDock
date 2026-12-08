import { loadConfig } from '../core/config';

export type Lang = 'en' | 'zh-CN';

const FALLBACK: Lang = 'en';

/** User-facing strings. Machines read `--json` output, which is never localized. */
const DICTIONARIES: Record<Lang, Record<string, string>> = {
  en: {
    'cli.usage': 'Usage: agentdock <scan|export|pack|install|verify|attest|keygen|sign|validate|doctor|report|list|diff|config|uninstall|sync|snapshot|history|recover|restore|agents|fix|repair> [path]',
    'cli.help.commands': 'Commands: scan, export, pack, install, verify, attest, keygen, sign, validate, doctor, report, list, diff, config, uninstall, sync, snapshot, history, recover, restore, agents, fix, repair',
    'cli.help.docs': 'Docs: https://github.com/spsz831/AgentDock#readme',
    'cli.version': 'agentdock {version}',
    'fix.help': 'fix: preview or pin unversioned npx / uvx packages; use --apply to write and create a snapshot',
    'repair.usage': 'Usage: agentdock repair [--agent <id|all>] [--root <dir>] [--apply] [--json]',
    'repair.help': 'repair: check common problems and preview safe fixes; interactive terminals ask before changing files, non-interactive runs preview only; --apply executes directly and --json prints machine-readable output',
    'repair.prompt': 'Apply the listed safe fixes now? Type y to continue, or press Enter to cancel [y/N] ',
    'repair.previewOnly': 'No files were changed. Use --apply to execute in non-interactive mode.',
    'pack.usage': 'Usage: agentdock pack --from-scan <scan.yml> --out <dir> [--zip] [--env <file>] [--overwrite]',
    'pack.complete': 'Pack completed: {path}',
    'pack.lock': 'lock: {path} ({count} files)',
    'pack.zip': 'zip: {path}',
    'verify.usage': 'Usage: agentdock verify <packageDir|package.zip> [--strict]',
    'verify.pass': 'Verify passed: {count} file(s) match agentdock.lock.json',
    'verify.fail': 'Verify failed: {missing} missing, {modified} modified',
    'verify.extra': '{count} extra file(s) not in lock (warning; use --strict to fail)',
    'verify.lockCorrupt': 'agentdock.lock.json is corrupted (aggregate hash mismatch)',
    'verify.signaturePass': 'Signature verified (key fingerprint {fingerprint})',
    'verify.signatureFail': 'Signature verification failed: {reason}',
    'attest.usage': 'Usage: agentdock attest <packageDir|package.zip> [--strict] [--json] [--out <file>]',
    'attest.written': 'Attest report written: {path}',
    'keygen.complete': 'Signing key generated: {path}',
    'keygen.fingerprint': 'Public key fingerprint: {fingerprint}',
    'keygen.publicKey': 'Public key: {key}',
    'keygen.hint': 'Private key stays local (never printed). Sign a package with: agentdock sign <package>',
    'sign.usage': 'Usage: agentdock sign <packageDir|package.zip> [--key <file>] [--out <sigFile>]',
    'sign.complete': 'Signature written: {path}',
    'sign.fingerprint': 'Signing key fingerprint: {fingerprint}',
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
    'snapshot.usage': 'Usage: agentdock snapshot [create|list] [--agent <id|all>] [--root <dir>] [--redact] [--if-changed]\n       agentdock snapshot push <target-dir> [--snapshot <id>] [--force]\n       agentdock snapshot pull <source-dir> [--force]',
    'snapshot.pushUsage': 'Usage: agentdock snapshot push <target-dir> [--snapshot <id>] [--force]',
    'snapshot.pullUsage': 'Usage: agentdock snapshot pull <source-dir> [--force]',
    'snapshot.pushed': 'Snapshot {id} exported to {dest}',
    'snapshot.pulled': 'Imported {count} snapshot(s): {ids}',
    'snapshot.pullSkipped': '  skipped (already exists, use --force to overwrite): {ids}',
    'snapshot.pullNone': 'No snapshots imported',
    'snapshot.created': 'Snapshot created: {id}',
    'snapshot.location': '  location: {path}',
    'snapshot.files': '  files ({count}): {files}',
    'snapshot.counts': '  top-level keys: {top} / env keys: {env} / MCP: {mcp}',
    'snapshot.redacted': '  secrets: redacted',
    'snapshot.plaintext': '  secrets: stored in plaintext (local only — do not commit)',
    'snapshot.empty': 'No snapshots yet — run `agentdock snapshot` to create a baseline',
    'snapshot.unchanged': 'Configuration unchanged since snapshot {id} — skipped',
    'snapshot.listHeader': 'Snapshots ({count}) in {dir}:',
    'snapshot.listItem': '  {id}  {agent}  {files} file(s){redacted}',
    'history.usage': 'Usage: agentdock history [--agent <id|all>] [--root <dir>]',
    'agents.usage': 'Usage: agentdock agents [--root <dir>] [--json]',
    'agents.header': 'Supported AI coding tools: {supported}; detected on this machine: {installed} (root: {root})',
    'agents.item': '  {id}  {name}  {status}  [{level}]  {files} config file(s)',
    'agents.installed': '[installed]',
    'agents.notInstalled': '[not found]',
    'agents.experimental': 'experimental path — may need verification',
    'agents.verification.confirmed': 'confirmed',
    'agents.verification.documented': 'documented',
    'agents.verification.experimental': 'experimental',
    'agents.capabilities': '      capabilities: {caps}',
    'agents.capability.mcp': 'MCP',
    'agents.capability.instructions': 'instructions',
    'agents.capability.rules': 'rules',
    'agents.capability.skills': 'skills',
    'agents.capability.agents': 'subagents',
    'agents.capability.configs': 'configs',
    'agents.note': '      {note}',
    'agents.hint': 'Use `agentdock snapshot --agent <id>` / `agentdock doctor --agent <id>` for any tool above.',
    'history.header': 'Snapshot history ({count}) in {dir}:',
    'history.entry': '  {id}  {agent}  {files} file(s)  {summary}',
    'history.baseline': 'baseline',
    'history.changes': '{added} added / {removed} removed / {modified} modified',
    'history.highlight': '      {path}',
    'history.empty': 'No snapshots yet — run `agentdock snapshot` to create a baseline',
    'recover.usage': 'Usage: agentdock recover [--snapshot <id>] [--apply] [--undo] [--root <dir>]',
    'recover.header': 'Recovery candidates ({count}) in {dir} (highest score first):',
    'recover.candidate': '  {score}/100  {id}  {agent}  {files} file(s){redacted}',
    'recover.missing': '      missing: {files}',
    'recover.recommended': '  recommended: {id}',
    'recover.hint': 'Run `agentdock recover --apply` to restore the recommended snapshot, or `agentdock recover --snapshot <id> --apply` to choose another.',
    'recover.empty': 'No snapshots to recover from — run `agentdock snapshot` first',
    'recover.planLine': 'Recovery plan from snapshot {id} ({score}/100, {mode}):',
    'recover.applied': 'Recovered {count} file(s) from snapshot {id}',
    'recover.backup': '  pre-recovery snapshot: {id} (rollback: agentdock recover --undo --apply)',
    'recover.undone': 'Undo complete: restored {count} file(s) from snapshot {id}',
    'diff.snapshotHeader': 'Config diff: snapshot {from} → {to}',
    'diff.noSnapshot': 'No snapshot found — run `agentdock snapshot` first',
    'diff.noChanges': 'No configuration changes',
    'restore.usage': 'Usage: agentdock restore --snapshot <id> [--apply]; rollback: agentdock restore --undo [--apply]',
    'restore.planHeader': 'Restore plan from snapshot {id} ({mode}):',
    'restore.undoPlanHeader': 'Undo plan — restore pre-restore snapshot {id} ({mode}):',
    'restore.modeDryRun': 'dry-run — no changes written, use --apply to execute',
    'restore.modeApply': 'applied',
    'restore.applied': 'Restored {count} file(s) from snapshot {id}',
    'restore.backup': '  pre-restore snapshot: {id} (rollback: agentdock restore --undo --apply)',
    'restore.undone': 'Undo complete: restored {count} file(s) from snapshot {id}',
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
    'cli.usage': '用法：agentdock <scan|export|pack|install|verify|attest|keygen|sign|validate|doctor|report|list|diff|config|uninstall|sync|snapshot|history|recover|restore|agents|fix|repair> [path]',
    'cli.help.commands': '命令：scan、export、pack、install、verify、attest、keygen、sign、validate、doctor、report、list、diff、config、uninstall、sync、snapshot、history、recover、restore、agents、fix、repair',
    'cli.help.docs': '文档：https://github.com/spsz831/AgentDock#readme',
    'cli.version': 'agentdock {version}',
    'fix.help': 'fix：预览并固定 npx / uvx 包版本；使用 --apply 写入，写入前自动创建快照',
    'repair.usage': '用法：agentdock repair [--agent <工具id|all>] [--root <目录>] [--apply] [--json]',
    'repair.help': 'repair：用中文检查常见问题并预览可自动处理项；交互终端会先询问，非交互环境只预览；--apply 直接执行，--json 输出机器可读结果',
    'repair.prompt': '要现在自动处理上面列出的项目吗？输入 y 继续，直接回车取消 [y/N] ',
    'repair.previewOnly': '目前没有修改任何文件。确认预览内容后，可使用 --apply 执行修改。',
    'pack.usage': '用法：agentdock pack --from-scan <scan.yml> --out <目录> [--zip] [--env <文件>] [--overwrite]',
    'pack.complete': '打包完成：{path}',
    'pack.lock': 'lock：{path}（{count} 个文件）',
    'pack.zip': 'zip：{path}',
    'verify.usage': '用法：agentdock verify <包目录|包.zip> [--strict]',
    'verify.pass': '校验通过：{count} 个文件与 agentdock.lock.json 一致',
    'verify.fail': '校验失败：缺失 {missing} 个，改动 {modified} 个',
    'verify.extra': '{count} 个多余文件未登记（仅告警；--strict 时失败）',
    'verify.lockCorrupt': 'agentdock.lock.json 自身聚合哈希不一致（lock 被改动或损坏）',
    'verify.signaturePass': '签名校验通过（公钥指纹 {fingerprint}）',
    'verify.signatureFail': '签名校验失败：{reason}',
    'attest.usage': '用法：agentdock attest <包目录|包.zip> [--strict] [--json] [--out <文件>]',
    'attest.written': '审计清单已写入：{path}',
    'keygen.complete': '签名私钥已生成：{path}',
    'keygen.fingerprint': '公钥指纹：{fingerprint}',
    'keygen.publicKey': '公钥：{key}',
    'keygen.hint': '私钥只留在本机、绝不打印。签名：agentdock sign <包目录|包.zip>',
    'sign.usage': '用法：agentdock sign <包目录|包.zip> [--key <私钥>] [--out <签名文件>]',
    'sign.complete': '签名已写入：{path}',
    'sign.fingerprint': '签名私钥指纹：{fingerprint}',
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
    'snapshot.usage': '用法：agentdock snapshot [create|list] [--agent <工具id|all>] [--root <目录>] [--redact] [--if-changed]\n       agentdock snapshot push <目标目录> [--snapshot <id>] [--force]\n       agentdock snapshot pull <来源目录> [--force]',
    'snapshot.pushUsage': '用法：agentdock snapshot push <目标目录> [--snapshot <id>] [--force]',
    'snapshot.pullUsage': '用法：agentdock snapshot pull <来源目录> [--force]',
    'snapshot.pushed': '快照 {id} 已导出到 {dest}',
    'snapshot.pulled': '已导入 {count} 份快照：{ids}',
    'snapshot.pullSkipped': '  已跳过（本地已存在，--force 可覆盖）：{ids}',
    'snapshot.pullNone': '没有导入任何快照',
    'snapshot.created': '快照已创建：{id}',
    'snapshot.location': '  位置：{path}',
    'snapshot.files': '  文件（{count}）：{files}',
    'snapshot.counts': '  顶层键：{top} / env 键：{env} / MCP：{mcp}',
    'snapshot.redacted': '  敏感值：已打码',
    'snapshot.plaintext': '  敏感值：明文保存（仅本机，请勿提交）',
    'snapshot.empty': '尚无快照 —— 先运行 `agentdock snapshot` 建立基线',
    'snapshot.unchanged': '配置自快照 {id} 以来没有变化 —— 已跳过',
    'snapshot.listHeader': '快照（{count}）位于 {dir}：',
    'snapshot.listItem': '  {id}  {agent}  {files} 个文件{redacted}',
    'history.usage': '用法：agentdock history [--agent <工具id|all>] [--root <目录>]',
    'agents.usage': '用法：agentdock agents [--root <目录>] [--json]',
    'agents.header': '支持 {supported} 个 AI 编程工具；本机检测到 {installed} 个（root：{root}）',
    'agents.item': '  {id}  {name}  {status}  [{level}]  {files} 个配置文件',
    'agents.installed': '[已安装]',
    'agents.notInstalled': '[未找到]',
    'agents.experimental': '实验性路径 —— 可能需实测确认',
    'agents.verification.confirmed': '已实测',
    'agents.verification.documented': '文档确认',
    'agents.verification.experimental': '实验性',
    'agents.capabilities': '      能力：{caps}',
    'agents.capability.mcp': 'MCP',
    'agents.capability.instructions': '指令',
    'agents.capability.rules': '规则',
    'agents.capability.skills': '技能',
    'agents.capability.agents': '子代理',
    'agents.capability.configs': '配置',
    'agents.note': '      {note}',
    'agents.hint': '对以上任意工具可用 `agentdock snapshot --agent <工具id>` / `agentdock doctor --agent <工具id>`。',
    'history.header': '快照时间线（{count}）位于 {dir}：',
    'history.entry': '  {id}  {agent}  {files} 个文件  {summary}',
    'history.baseline': '基线',
    'history.changes': '{added} 新增 / {removed} 删除 / {modified} 修改',
    'history.highlight': '      {path}',
    'history.empty': '尚无快照 —— 先运行 `agentdock snapshot` 建立基线',
    'recover.usage': '用法：agentdock recover [--snapshot <id>] [--apply] [--undo] [--root <目录>]',
    'recover.header': '恢复候选（{count}）位于 {dir}（按完整度评分排序）：',
    'recover.candidate': '  {score}/100  {id}  {agent}  {files} 个文件{redacted}',
    'recover.missing': '      缺失：{files}',
    'recover.recommended': '  推荐：{id}',
    'recover.hint': '运行 `agentdock recover --apply` 恢复推荐快照，或 `agentdock recover --snapshot <id> --apply` 选择其他快照。',
    'recover.empty': '没有可恢复的快照 —— 先运行 `agentdock snapshot` 建立基线',
    'recover.planLine': '恢复计划（快照 {id}，评分 {score}/100，{mode}）：',
    'recover.applied': '已从快照 {id} 恢复 {count} 个文件',
    'recover.backup': '  写前快照：{id}（回滚：agentdock recover --undo --apply）',
    'recover.undone': '撤销完成：已从快照 {id} 恢复 {count} 个文件',
    'diff.snapshotHeader': '配置差异：快照 {from} → {to}',
    'diff.noSnapshot': '尚未找到快照 —— 先运行 `agentdock snapshot`',
    'diff.noChanges': '配置没有变化',
    'restore.usage': '用法：agentdock restore --snapshot <id> [--apply]；回滚：agentdock restore --undo [--apply]',
    'restore.planHeader': '恢复计划（快照 {id}，{mode}）：',
    'restore.undoPlanHeader': '撤销计划 —— 还原写前快照 {id}（{mode}）：',
    'restore.modeDryRun': 'dry-run — 未写入任何改动，--apply 才会执行',
    'restore.modeApply': '已执行',
    'restore.applied': '已从快照 {id} 恢复 {count} 个文件',
    'restore.backup': '  写前快照：{id}（回滚：agentdock restore --undo --apply）',
    'restore.undone': '撤销完成：已从快照 {id} 恢复 {count} 个文件',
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

/** Resolve the active language. Environment overrides config; English is the fallback. */
export async function initI18n(): Promise<void> {
  const envLang = langFromEnv();
  if (envLang) {
    currentLang = envLang;
    return;
  }
  try {
    const cfg = await loadConfig();
    const cfgLang = normalizeLang(cfg.lang);
    if (cfgLang) currentLang = cfgLang;
  } catch {
    // keep env/default
  }
}

/** Translate a key with optional `{var}` interpolation. */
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

/** Test-only: force a language. */
export function setLangForTest(lang?: Lang): void {
  currentLang = lang ?? langFromEnv() ?? FALLBACK;
}
