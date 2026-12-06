# AgentDock 1.0 路线图

> 状态：Phase A–E 全部完成，v1.0.0 已发布至 npm（latest，provenance）与 GitHub Release（2026-12-04）。本文件保留作为 1.0 交付过程的记录；后续工作见文末「1.0 后」方向。
> 1.0 的核心标准：**稳定承诺 + 跨平台真机可用 + 真实场景可信 + 文档齐全**。

## 现状盘点（v0.9.0，基于实际仓库）

| 维度 | 现状 | 离 1.0 的差距 |
|------|------|--------------|
| 命令 | scan/export/pack/verify/attest/keygen/sign/install/validate/doctor/report/list/diff/config/uninstall/sync 已齐 | 无 |
| 测试 | 24 文件 / 138 测全绿（含 7 个 golden 样本还原一致），tsc/build 干净 | 样本库可持续扩充 |
| CI | `ci.yml` 为 `ubuntu` + `macos` + `windows` 三平台，含真机 `scan→pack→verify→install` e2e | 无（Phase B 已完成） |
| 包格式 | manifest `version: 3` 写死；交付 lock 为 `schemaVersion: 1`；包元数据 `formatVersion: 1`（旧包兼容、未来版本清晰报错）；可选 Ed25519 `.sig` | 无（Phase A 已完成） |
| 同步 | `sync pull/push/status` + `--with-env` + `--undo` 已实现（单机验证） | 缺双机真机 e2e |
| 文档 | PRD / manifest / scan-design / README（含 Quickstart）/ CHANGELOG / STABILITY / troubleshooting / security | 无（Phase D 已完成） |
| 机器输出 | `--json` 的 `schemaVersion: 1` 已常量化并写入 STABILITY 冻结 | 无（Phase A 已完成） |

## Phase A — 稳定性契约（✅ 已完成）

- ✅ 交付 `docs/STABILITY.md`：SemVer 承诺（命令/flag 冻结、升级不破坏旧包）、退出码约定、弃用流程。
- ✅ 包格式兼容：包元数据写入 `formatVersion: 1`；`install` / `diff` / `sync pull` 识别该字段，旧包缺失按 1 兼容，未来版本以 `PACKAGE_FORMAT_UNSUPPORTED` 清晰报错而非崩溃（写文件前失败）。
- ✅ `--json` 的 `schemaVersion` 提为常量 `JSON_SCHEMA_VERSION`（当前 1）并在 STABILITY 中冻结。

## Phase B — 跨平台真机 CI 补齐（✅ 已完成）

- ✅ 矩阵加 `macos-latest`（`ubuntu` + `macos` + `windows` 三件套）。
- ✅ 新增 `real-machine-e2e` job：三平台实跑 `scan → pack --zip → verify → doctor --package → keygen → sign → verify(验签) → install → 幂等重装`（`scripts/e2e.ts`），覆盖路径分隔符、临时 HOME 展开、JSON/TOML 合并与占位符打码。

## Phase C — 真实配置样本金标准测试（✅ 已完成，7 个核心样本达标）

- ✅ `test/fixtures/golden/` 样本库：Claude 全功能 / 最小 / 密钥重 + Codex 典型 / 复杂 TOML + 双 agent 混合 + 空环境边界。
- ✅ `test/golden.test.ts`：每样本锁定 scan 计数、打码不泄露、回注还原一致、幂等四条契约。
- ✅ 顺带修复自由文本打码只替换前缀、残留尾部明文的缺陷。
- 1.0 后可继续扩充样本（同名字段占位符覆盖、`.claude.json` 其他顶层键还原等已知限制见 CHANGELOG）。

## Phase D — 用户文档与上手体验（✅ 已完成）

- ✅ `README` Quickstart（3 分钟跑通）。
- ✅ `docs/troubleshooting.md`（常见坑 + 排错，含稳定错误码对照表）。
- ✅ `docs/security.md`（威胁模型：密钥打码、不覆盖、路径校验）。
- ✅ 安全自查：修复「merge 目标文件损坏时被包内容整体替换」缺陷（现为 CONFLICT 拒装，回归测试锁定）。

## Phase E — 1.0 发布（✅ 已完成）

- ✅ 版本号 `1.0.0`、`CHANGELOG` 收口、GitHub Release 标记 Latest、release notes 强调"稳定承诺"。
- ✅ npm Trusted Publishing（OIDC）发布 `agentdock-cli@1.0.0`，附 provenance。

## 1.1 / 1.2 — 加固与可回滚（✅ 已完成）

- ✅ 1.1.0：双机 sync 真机 e2e、golden 样本扩充、`doctor` / `report` 供应链风险检查、报告「下一步」引导。
- ✅ 1.2.0：`snapshot` / `history` / `diff --since-last` / `restore --undo` + `doctor` 配置基线与 MCP 重复定义检查——针对「配置被大面积改写」提供留基线、看差异、可回滚的闭环。

## 1.3 / 1.4 / 1.5 / 1.6 / 1.7 / 1.8 — 全工具自动覆盖（1.3–1.8 ✅ 已完成）

- ✅ 1.3.0：适配器注册表；`snapshot` / `diff` / `restore` / `history` / `recover` / `doctor` 配置基线自动覆盖 14 款工具；新增 `agentdock agents`；JSONC / YAML 解析。
- ✅ 1.3.1：第一档扩展至 25 款——Roo Code、Kilo Code、Continue、Goose、Qwen Code、Kiro、Aider、Zed、Crush、Claude Desktop、LM Studio，并让 Copilot 覆盖 CLI。
- ✅ 1.3.2：第二档路径实测后扩展至 37 款——CodeBuddy、Kimi、iFlow、Junie、Amazon Q、Amp、Droid、Warp、Comate、gptme、Void、PearAI；Qoder 覆盖 Qoder CN / 通义灵码。
- ✅ 1.4.0：语义化 `scan` / `export` / `install` 扩展到全部 37 款工具——MCP、rules / instructions、skills / agents 的识别与迁移；新增 JSONC / YAML / TOML 统一读写、整文件深合并与 `scanRoot` 记录；`DeepSeek Harness` 的 `profiles/**`、Amazon Q `cli-agents/`、CodeBuddy `rules/` / `skills/` 目录通配。
- ✅ 1.5.0：omp / DeepSeek Harness 的 YAML / profile 语义、Gemini CLI 与 Antigravity 共用目录的精确归属、Pi 路径实测确认；语义 golden 样本（Gemini / Continue / Amp / Kimi / CodeBuddy）与卸载回滚验证；新增路径可信度分级与 `docs/verification.md`。
- ✅ 1.6.0（2026-12-06）：Factory Droid 用户级 MCP 探针与 `confirmed`、OpenCode V2 `mcp.servers` 嵌套语义、Pi `SYSTEM.md` / `APPEND_SYSTEM.md` 迁移、全量官方来源审计收口。
- ✅ 1.7.0（2026-12-06）：omp 通过 RPC `/mcp add` 实测升级 `confirmed`；Factory Droid 探针限定 ubuntu，Windows path-probe 从约 20 分钟降到 4.3 分钟。
- ✅ 1.8.0（2026-12-06）：新增 macOS `GUI path probe`（VS Code 用户目录 + Copilot CLI `mcp add`）、droid npm 缓存、3 分钟快速上手演示 GIF。

## 1.0 后（候选方向，未排期）

- ✅ 扩充 golden 样本库：已新增 `multi-format-semantic` 与 `codebuddy-skills`，覆盖 JSON / JSONC / YAML / TOML、技能 / 规则 / 子代理目录。
- 按 PRD §12 跑验证计划（传播内容、访谈、采用信号）。

## 排期（单人维护节奏）

```
第 1 周：   Phase A（契约）        ✅ 已完成
第 2 周：   Phase B（CI 三平台 + e2e） ✅ 已完成
第 2-3 周： Phase C（样本）        ✅ 已完成（7 个核心样本）
第 3-4 周： Phase D（文档，与 C 重叠）
第 4 周末： Phase E（发 1.0）
```

乐观 **4 周** / 留缓冲 **5–6 周** 到 1.0。

## 1.0 硬门槛（砍项清单）

1. **Phase A 兼容契约** —— 没它就不叫"稳定产品"。
2. **Phase B macOS + 真机 e2e** —— 没它不敢说跨平台可用。
3. **Phase C 5–8 核心样本** —— 覆盖 Claude 全功能 + Codex 典型形态即可。

Phase D 文档与完整样本库可在 1.0 之后持续补。
