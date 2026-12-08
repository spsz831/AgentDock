# 统一修复入口 `agentdock repair` 实施计划

## Context

用户希望把 AgentDock 的诊断和修复流程自动化、傻瓜化。目前 `doctor` / `report` 能发现多类问题，但只有未固定版本的 MCP `npx` / `uvx` 有专门修复能力。新增 `agentdock repair` 作为统一入口：一次汇总诊断和可自动修复项，默认仅预览，显式 `--apply` 才写入；首批只执行现有 fix core 明确支持的供应链修复，其他问题标记为需人工处理。

## 实施步骤

1. 新增 repair 命令编排层，限定为 live 本机环境（`--agent`、`--root`）。调用 `runDoctor` 得到诊断，再调用 `runFix(root, agent, false)` 生成供应链修复计划；不依据 finding 文本推断自动修复类型。
2. 默认只读输出：展示诊断问题、可自动修复的 npx/uvx 项及拟固定版本；doctor 发现但 fix 未覆盖的项目（包括 hooks 文本命令）清楚列为需人工处理。支持 `--json` 输出结构化诊断、修复计划和手工项目。
3. `--apply` 且存在 resolved 项时，先用 `createSnapshot({ root, agent, redact: false })` 创建快照，再调用 `applyFixPlan` 复用已解析计划，避免重复查询 registry。无 resolved 项时不创建空快照。应用后重新运行 `runDoctor`，返回修复结果、快照 ID、修复后诊断及回滚命令。
4. 在 `src/cli.ts` 注册 `repair` 命令；更新中英文命令 usage/help。仅使用已有的 `--agent`、`--root`、`--apply`、`--json` 参数。
5. 添加命令测试：默认预览不写入；apply 的快照先于配置写入；无可应用项不创建快照；离线或匹配不安全会显示需手动处理；hook 文本供应链问题不会误报为自动修复；apply 后复诊断与 JSON 输出正确。
6. 更新 README 与 CHANGELOG，说明统一入口的使用方式、自动修复边界、预览/apply/回滚流程。

## 关键文件

- 新增 `src/commands/repair.ts`：诊断与 fix 编排、中文/JSON 输出。
- `src/cli.ts`：CLI 命令注册和 help。
- `src/i18n/index.ts`：中英文命令帮助文案。
- `src/core/doctor.ts`、`src/core/fix.ts`：复用既有 `runDoctor`、`runFix`、`applyFixPlan`，原则上不改检查规则。
- 新增 `test/repair.test.ts`：命令行为与安全顺序测试。
- `test/cli-basics.test.ts`：覆盖 help 中包含 repair。
- `README.md`、`CHANGELOG.md`：用户说明。

## 验证

- 运行 repair/fix/doctor 相关 Vitest 测试及完整 `npm test -- --run`。
- 运行 `npm run build`。
- 在临时隔离 root 中运行构建后的 `repair` 预览，确认只读；apply 行为由临时目录测试覆盖，不对真实用户 HOME 执行。
- 检查 `git diff --check` 与最终工作区改动。
