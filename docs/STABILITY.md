# AgentDock 稳定性契约

> 适用范围：v0.9.0 起（目标 v1.0）。本文件定义 AgentDock 对使用者的兼容承诺，以及判断“什么算破坏性变更”的依据。
> 一句话：**命令与 flag 冻结；升级不破坏旧包；机器可读输出只增不删。**

## 1. 版本语义（SemVer）

AgentDock 遵循 [SemVer 2.0](https://semver.org/lang/zh-CN/)：

| 变更类型 | 版本位 | 示例 |
|----------|--------|------|
| 修复行为缺陷、文档、内部重构 | PATCH | `0.9.0` → `0.9.1` |
| 新增命令 / flag / 输出字段（向后兼容） | MINOR | `0.9.0` → `0.10.0` |
| 删除 / 重命名命令、flag、输出字段，或改变既有语义 | MAJOR | `0.9.0` → `1.0.0` |

**v1.0.0 之后**：已冻结的命令、flag、包格式与 `--json` schema 只在 MAJOR 版本提升时才会发生破坏性变更。

> v1.3.0 起，`snapshot` / `history` / `diff --since-last` / `doctor` 的 `--agent` 取值扩展为工具注册表中的任意 id 或 `all`（新增 `agentdock agents` 查看）。原有 `claude` / `codex` / `all` 语义不变，属于向后兼容的取值扩展。
>
> v1.4.0 起，`scan` / `export` / `report` / `list` / `sync` 的 `--agent` 同样接受任意已注册工具 id 或 `all`；manifest v3 新增可选 `scanRoot` 字段，包格式仍为 `formatVersion: 1`，旧扫描产物与旧包继续可用。

## 2. 命令与 flag 冻结清单

以下命令与 flag 在 v1.0 起视为稳定 API。新增 flag 可以出现在 MINOR 版本；已有 flag 的语义不在 MINOR / PATCH 中改变。

| 命令 | 位置参数 | 稳定 flag |
|------|----------|-----------|
| `scan` | — | `--agent <id|all>`、`--root <dir>`、`--out <dir>`、`--json` |
| `export` | `[manifest]` | `--from-scan <scan.yml>`、`--out <dir>`、`--env <file>`、`--overwrite`、`--json` |
| `pack` | — | `--from-scan <scan.yml>`、`--out <dir>`、`--env <file>`、`--overwrite`、`--zip`、`--json` |
| `verify` | `<包目录|包.zip>` | `--strict`、`--signature <file>`、`--json` |
| `attest` | `<包目录|包.zip>` | `--strict`、`--out <file>`、`--json` |
| `keygen` | — | `--out <keyfile>`、`--force`、`--json` |
| `sign` | `<包目录|包.zip>` | `--key <keyfile>`、`--out <sigfile>`、`--json` |
| `install` | `<package> [target]` | `--overwrite`、`--dry-run`、`--json` |
| `validate` | `<manifest>` | `--json` |
| `diff` | `<package> [target]`；快照模式无位置参数 | `--overwrite`、`--since-last`、`--snapshot <id|path>`、`--exit-code`、`--json` |
| `doctor` | — | `--agent`、`--root <dir>`、`--out <dir>`、`--package <目录|zip>`、`--profile <default|xinchuang>`、`--baseline <id|path>`、`--json` |
| `report` | — | `--agent`、`--root <dir>`、`--out <dir>`、`--package <目录|zip>`、`--profile <default|xinchuang>`、`--json` |
| `list` | — | `--agent`、`--out <dir>`、`--package <目录|zip>`、`--json` |
| `config` | `[show|get|set|unset] [key] [value]` | `--json` |
| `uninstall` | `<package> [target]` | `--dry-run`、`--force`、`--json` |
| `sync` | `push|pull|status [target]` | `--apply`、`--dry-run`、`--overwrite`、`--backup`、`--with-env`、`--undo`、`--root <dir>`、`--agent`、`--mode <full|selective>`、`--include <rule>`、`--exclude <rule>`、`--config <file>`、`--json` |
| `snapshot` | `[create|list|push|pull]` | `--agent <id|all>`、`--root <dir>`、`--redact`、`--if-changed`、`--snapshot <id>`、`--force`、`--json` |
| `history` | — | `--agent <id|all>`、`--root <dir>`、`--json` |
| `agents` | — | `--root <dir>`、`--json` |
| `recover` | — | `--snapshot <id>`、`--apply`、`--undo`、`--root <dir>`、`--json`、`--dry-run` |
| `restore` | — | `--snapshot <id|path>`、`--undo`、`--apply`、`--root <dir>`、`--json` |
| `--help` / `-h` | — | — |
| `--version` / `-v` | — | — |

退出码约定同样是稳定契约：

| 退出码 | 含义 |
|--------|------|
| `0` | 成功（`attest` / `doctor` 默认非阻塞） |
| `1` | 失败（参数、IO、校验、冲突等） |
| `2` | 严格模式发现高风险（`attest --strict`、`doctor` 严重问题） |

## 3. 包格式兼容

安装包根目录的 `package.json` 记录 `formatVersion`（当前为 **1**）。`install` / `diff` / `sync pull` 读取规则：

1. 没有 `package.json`、没有 `formatVersion`，或元数据无法解析 → **按 1 处理**。v0.9 及更早生成的包无需迁移，继续可装。
2. `formatVersion` 等于当前支持版本 → 正常安装。
3. `formatVersion` 高于当前支持版本 → 在写任何文件之前失败，返回稳定错误码 `PACKAGE_FORMAT_UNSUPPORTED`，并提示升级 `agentdock-cli`。**不会半装、不会崩溃。**

包的目录布局（`manifest.resolved.json`、`meta/install-plan.json`、`payload/sources/**`、`payload/templates/**`、`.env.example`）在 `formatVersion` 不变时保持稳定。

`agentdock.lock.json` 的 `schemaVersion` 当前为 **1**，属于包完整性契约：`verify` / `attest` / `sign` 依赖该结构。结构变化必须提升 `schemaVersion`，且 `verify` 对不支持的版本给出明确错误（`PACK_LOCK_INVALID`）。

## 4. 机器可读输出（`--json`）

所有支持 `--json` 的命令输出一行 JSON，结构为：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-04T00:00:00.000Z",
  "toolVersion": "0.9.0",
  "command": "install",
  "success": true,
  "data": {},
  "errors": []
}
```

承诺：

- `schemaVersion` 当前为 **1**，v1.0 起冻结。
- 字段**只增不删、语义不改**；新增字段视为 MINOR 变更。
- `errors[].code` 为稳定错误码（见 `src/constants/command-error-codes.ts`），错误文案（`message`）可能优化，**不要依赖文案做判断**，请用 `code`。
- `data` 内部字段遵循同一原则；某个命令的 `data` 新增字段不会提升 `schemaVersion`，但会记录在 `CHANGELOG`。

## 5. 弃用流程

1. MINOR 版本：标记弃用（帮助文本 / 文档 / `CHANGELOG` 注明），旧用法继续可用。
2. MAJOR 版本：移除弃用项，并在 `CHANGELOG` 的 Breaking 段落列出迁移方式。

## 6. 不在承诺范围内

- 未在本文列出的内部模块路径、内部函数签名与包内临时文件（`.agentdock*.lock`）。
- 人类可读输出（普通 stdout / stderr）的措辞与排版。
- 错误 `message` 的具体文案（稳定的是错误码）。
- 未标注为稳定的实验性 flag（会在文档中明确标注）。

## 7. 发布节奏

版本号表达兼容性，不表达开发进度。为避免“每天一个 minor”，发布遵循以下规则：

1. **master 持续合并，不在功能提交上打 tag。** 功能可以随时进 master，但只有准备发版时才创建 `vX.Y.Z` tag。
2. **MINOR 按功能域聚合。** 一个完整功能域（如“语义化迁移”“快照能力”）完成后升一次 MINOR；同一功能域内的迭代不单独占版本号。
3. **PATCH 只修缺陷。** 不夹带新功能；文档与内部重构可以随 PATCH 发布。
4. **发版前三方对齐**：`tag`、`package.json` 的 `version`、`CHANGELOG` 顶部条目必须一致；CI 的 Publish 工作流会在发布前校验 tag 与 `package.json`。
5. **不补发跳过的版本号。** 若某个计划版本未发布，直接并入下一个 MINOR，不回头补 tag / 补 npm 版本，避免 `latest` 被旧版本覆盖。
6. **npm `latest` 只指向最新稳定版**；预发布使用 `--tag next`，不得覆盖 `latest`。
7. 下一计划版本为 **1.5.0**；除非出现用户可见缺陷，1.4.x 不再新增 PATCH。
