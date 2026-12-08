# `repair` 新手引导交互实施计划

## Context

当前 `agentdock repair` 能诊断并预览自动修复，但默认不会询问确认；输出仍有较多专业术语。目标是让交互终端先用通俗中文说明发现的问题、可能影响和准备修改项，再询问用户是否继续。用户确认后沿用已有快照、修复、复诊断流程；拒绝时不改文件。自动修复范围保持现状。

## 实施步骤

1. 在 `src/commands/repair.ts` 将 `--apply` 与本次实际是否应用分开管理。只有普通交互 TTY 且未指定 `--json`、`--apply` 时询问；明确输入 `y/yes` 才执行。拒绝、空输入或其他输入都只预览，不创建快照、不写入。
2. 使用 Node 内置 `readline` 实现确认，不加依赖。`--json` 不交互；非 TTY 默认预览；显式 `--apply` 直接执行以兼容脚本。
3. 将默认终端预览改成小白可读摘要：说明发现项的大意及可能影响、会自动修改的具体包和固定版本、哪些本次不会处理及原因。避免把“供应链”等专业词单独作为解释；保留必要配置路径和技术细节作为补充。拒绝时明确说明“未修改任何文件”。
4. 确认应用后，沿用当前快照创建、`applyFixPlan` 和复诊断逻辑；无 resolved 项时不建空快照。最后以简单成功/跳过/仍需处理摘要收尾，并提供回滚命令。
5. 更新 `src/i18n/index.ts` 中英文 usage/help，说明交互确认、非交互预览、`--apply` 和 `--json` 行为。
6. 在 `test/repair.test.ts` 覆盖 TTY 确认后应用、拒绝不写且无快照、非 TTY 预览、JSON TTY 不询问、`--apply` 不询问、无可修复项不建快照，以及手工项说明；测试只操作临时目录。

## 关键文件

- `src/commands/repair.ts`：交互门控、通俗摘要、结果状态。
- `src/i18n/index.ts`：中英文帮助文案。
- `test/repair.test.ts`：交互路径和安全边界回归。
- `test/cli-basics.test.ts`：如需验证 help 显示新说明则补充断言。

复用现有 `runDoctor`、`runFix`、`createSnapshot`、`applyFixPlan`；不扩展当前自动修复类型。

## 验证

- 运行 repair、doctor、fix 与 CLI help 相关测试，再运行全量 `npm test -- --run`。
- 运行 `npm run build` 和 `git diff --check`。
- 在隔离临时目录验证默认非交互预览；确认/拒绝路径在临时目录测试覆盖，不对真实用户 HOME 执行 `--apply`。
