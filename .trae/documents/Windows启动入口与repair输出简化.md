# Windows 启动入口与 `repair` 输出简化

## Context

用户希望日常运行 AgentDock 时不必输入 `node ...\dist\src\cli.js` 完整路径，并希望 `repair` 输出更直观，能区分已处理、仍需处理和可忽略提醒。全局 npm CLI 已通过 `package.json` 的 `bin.agentdock` 声明，但当前工作区改动尚未发布；本地 Windows 使用需要仓库内启动入口。

## 实施步骤

1. 新增根目录 `agentdock.cmd`，使用当前仓库安装的 `tsx` 启动 `src/cli.ts` 并透传全部参数；避免依赖全局 PATH。新增 npm script `agentdock` 作为等价入口，并在 README 安装章节说明先安装依赖，再在 PowerShell 使用 `.agentdock.cmd repair`（实际文件名 `agentdock.cmd`）。明确该方式运行本地 checkout；全局 `agentdock` 仍需全局安装或发布更新。
2. 简化 `src/commands/repair.ts` 的终端输出，不再重复展开 doctor 原始 detail、finding 和长 remediation。按状态呈现：
   - 已处理：仅列 `FixItem.status === 'applied'`；
   - 需处理：预览中待确认的 resolved 项、offline/needs-manual 项，以及复查后仍需要行动的问题；
   - 可忽略：窄范围归入未安装工具配置等可明确忽略的提示，不把所有 warning 混为可忽略。
3. 将修复成功和环境残留提醒分开表达。即使 doctor 仍返回 warning，也清楚显示已应用项目成功，并说明仍有其他提醒；退出码继续保持 doctor 整体状态语义。JSON 输出保留现有完整 `before` / `after` 诊断和结构，不改机器接口。
4. 更新 `src/i18n/index.ts` 和 README 对启动方式、输出分组的说明。
5. 扩展 `test/repair.test.ts`：启动器/输出边界、预览待确认、已应用但仍有 warning、人工项目与可忽略提醒分组、终端输出不含冗长原始 finding；启动器参数转发用 npm script/CLI 冒烟验证。

## 关键文件

- 新增 `agentdock.cmd`：仓库内 Windows 启动入口。
- `package.json`：添加本地 npm script。
- `README.md`：说明本地启动与全局安装的区别。
- `src/commands/repair.ts`：简化并分组终端结果，保留完整 JSON。
- `src/i18n/index.ts`：同步帮助提示。
- `test/repair.test.ts`：回归测试。

## 验证

- 运行 repair/CLI 相关 Vitest 和完整 `npm test -- --run`。
- 运行 `npm run build`。
- 在仓库目录运行 `.agentdock.cmd --help`、`.agentdock.cmd repair --root <临时目录>` 验证启动和参数传递，不执行真实环境 apply。
- 检查 `git diff --check`。
