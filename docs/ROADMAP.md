# AgentDock 1.0 路线图

> 状态：v0.9.0 已完成（未发布）；npm `latest` 仍为 v0.6.0。本文件定义从当前代码到 v1.0 的所需工作。
> 1.0 的核心标准：**稳定承诺 + 跨平台真机可用 + 真实场景可信 + 文档齐全**。

## 现状盘点（v0.9.0，基于实际仓库）

| 维度 | 现状 | 离 1.0 的差距 |
|------|------|--------------|
| 命令 | scan/export/pack/verify/attest/keygen/sign/install/validate/doctor/report/list/diff/config/uninstall/sync 已齐 | 无 |
| 测试 | 23 文件 / 127 测全绿，tsc/build 干净 | 均为合成 fixture，缺真实配置样本 |
| CI | `ci.yml` 仅 `ubuntu` + `windows`，只跑单测 | 缺 **macOS**；无真机 `scan→pack→verify→install` e2e |
| 包格式 | manifest `version: 3` 写死；交付 lock 为 `schemaVersion: 1`；可选 Ed25519 `.sig` | 无向前兼容 / 不兼容时清晰报错逻辑 |
| 同步 | `sync pull/push/status` + `--with-env` + `--undo` 已实现（单机验证） | 缺双机真机 e2e |
| 文档 | PRD / manifest / scan-design / README / CHANGELOG | 缺用户向 Quickstart / FAQ / 安全模型 |
| 机器输出 | `--json` 有 schemaVersion | 未版本化 / schema 未锁定 |

## Phase A — 稳定性契约（约 1 周）

- 交付 `docs/STABILITY.md`：声明 1.0 的 SemVer 承诺（命令/flag 冻结、升级不破坏旧包）。
- 包格式兼容：install 时识别 `formatVersion`，旧包前向兼容、不兼容新包给清晰报错而非崩溃。
- `--json` 输出加 schema 版本字段并钉死。

## Phase B — 跨平台真机 CI 补齐（约 2–3 天）

- 矩阵加 `macos-latest`（变 `ubuntu` + `macos` + `windows` 三件套）。
- 新增真机 e2e job：在每台机器上实跑 `scan → pack → verify → install`，重点验证路径分隔符、`~` 展开、TOML/JSON 在三个 OS 的表现。

## Phase C — 真实配置样本金标准测试（约 1–1.5 周，价值最高）

- 收集/构造 10–20 种真实 Claude/Codex 配置样本（不同 MCP 组合、skills、hooks、Codex 各种 `config.toml` 形态）。
- 每个样本做 golden test：扫描 → 导出 → 安装 → 还原一致。
- **最低门槛**：先 5–8 个核心样本（覆盖 Claude 全功能 + Codex 典型形态）达标即可发 1.0。

## Phase D — 用户文档与上手体验（约 3–5 天）

- `README` Quickstart（3 分钟跑通）。
- `docs/troubleshooting.md`（常见坑 + 排错）。
- `docs/security.md`（威胁模型：密钥打码、不覆盖、路径校验）。
- 顺带做一次安全自查（往 home 写文件、跑 merge 逻辑，值得独立过一遍）。

## Phase E — 1.0 发布（约 1–2 天）

- 版本号 `1.0.0`、`CHANGELOG` 收口、GitHub Release 标记 Latest、release notes 强调"稳定承诺"。

## 排期（单人维护节奏）

```
第 1 周：   Phase A（契约）
第 2 周：   Phase B（CI，与 A 后半并行）
第 2-3 周： Phase C（样本）
第 3-4 周： Phase D（文档，与 C 重叠）
第 4 周末： Phase E（发 1.0）
```

乐观 **4 周** / 留缓冲 **5–6 周** 到 1.0。

## 1.0 硬门槛（砍项清单）

1. **Phase A 兼容契约** —— 没它就不叫"稳定产品"。
2. **Phase B macOS + 真机 e2e** —— 没它不敢说跨平台可用。
3. **Phase C 5–8 核心样本** —— 覆盖 Claude 全功能 + Codex 典型形态即可。

Phase D 文档与完整样本库可在 1.0 之后持续补。
