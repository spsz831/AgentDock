# AgentDock

> 你的 AI 编码助手（Claude Code / Codex）的**诊断 · 迁移 · 交付**工具。
> 一条命令体检环境，生成中文 HTML 报告与修复建议；再把 MCP Server、Skill、Agent、Plugin、Hook、记忆**原样、安全、可复现**地搬到另一台机器 —— **而且绝不把 token 一起带走。**

[![npm version](https://img.shields.io/npm/v/agentdock-cli)](https://www.npmjs.com/package/agentdock-cli)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

## 为什么需要 AgentDock

你花几周调好的 AI 编码环境，换台机器就归零。现有办法都不靠谱：

- **chezmoi / dotbot / yadm** —— 只搬文件、做模板，**不懂** Claude 的 `settings.json` 与 `.claude.json` 区别，不知道 `settings.env` 里混着 token，更不会自动跳过 `auth.json`。
- **git + 手动提交** —— 容易把 `auth.json`、真实 token 一起提交；跨机器绝对路径失效。
- **rsync / 云盘** —— 全量复制，`sqlite`/`cache` 也跟着走，机密与定义混在一起无法审计。

AgentDock 要做的：让「重建一套顺手的 AI 编码环境」从「半天手工拷贝 + 祈祷别漏别泄密」，变成「一条命令 + 一份填好的 `.env`」。

> 产品定位、边界与路线图见 **[PRD](./docs/PRD.md)**，本文档对外口径一律以 PRD 为准。

## 安装

```bash
# 全局安装，获得 agentdock 命令
npm install -g agentdock-cli

# 或免安装直接运行（npx 会临时拉取）
npx agentdock-cli --help
```

要求 Node.js >= 18。安装后所有命令以 `agentdock` 调用，例如 `agentdock scan --agent claude`。

## 30 秒上手

```bash
# 0. 先体检：生成中文 HTML 报告（健康分 + 检查明细 + 修复建议 + 可分享卡片）
agentdock report --agent all --out ./report

# 1. 扫描当前机器的 AI 助手环境（自动隔离敏感信息）
agentdock scan --agent all --root ~ --out ./my-env

# 2. 打包成可迁移包（敏感值替换为占位符，绝不写入真实 token）
agentdock export --from-scan ./my-env/agentdock.scan.yml --out ./my-env-pkg

# 3. 还原到目标机（填好 .env 后可用 --env 回注真实值）
agentdock install ./my-env-pkg ~
```

## 完整迁移：旧机 → 新机

```bash
# 在旧机：扫描并隔离敏感信息（产出 agentdock.scan.yml + .env.example + scan-report.md）
agentdock scan --agent all --root ~ --out ./scan-out

# 打包成可迁移包
agentdock export --from-scan ./scan-out/agentdock.scan.yml --out ./pkg

# 把 ./pkg 拷到新机后，先体检：无真实令牌泄露、无运行态文件混入
agentdock doctor --package ./pkg

# 还原到新机
agentdock install ./pkg ~

# 查看本次捕获了什么
agentdock list --package ./pkg
```

`scan` 永不读取 `auth.json` / `logs.sqlite` 等运行态文件；真实 token 值不会写入任何产物。`doctor --package` 会二次校验包内无真实令牌泄露。

## 真实示例：一次迁移到底发生了什么

下面是用 AgentDock 迁移**一台真实 Windows 机器**的记录（Claude Code + Codex 双助手环境），数字均为实测：

**第 1 步 · `scan` 捕获了什么**

| 助手 | 类型 | 数量 |
|---|---|---|
| Claude Code | MCP Server | 9 |
| | Skill | 95 |
| | Agent | 4 |
| | Plugin | 2 |
| | Hook | 5 |
| | 记忆文件 / `settings.json` | 1 / 1 |
| Codex | `config.toml` / `AGENTS.md` | 1 / 1 |
| | MCP（含在 `config.toml` 内）| 9 |

同时自动隔离出 **7 个密钥**；运行态文件（`.codex/auth.json`、`cache`、`sessions`）被强制跳过，连读都不读。

**第 2 步 · 密钥是怎么被保护的（真实片段）**

扫描前 `.claude.json` 里长这样（真实 token 已打码显示）：

```json
"jimeng": {
  "env": { "JIMENG_API_KEY": "cded****77b2" }
}
```

`export` 打包后，落盘的只有占位符 —— **真实值从未写入任何产物**：

```json
"jimeng": {
  "env": { "JIMENG_API_KEY": "{{AGENTDOCK_CLAUDE_JIMENG_API_KEY}}" }
}
```

原值进了 `.env.example`，等你在新机填好 `.env` 后，再 `export --from-scan <scan> --env <你的.env>` 回注即可。

**第 3 步 · `install` 还原出了什么**

```
restore/
├── .claude/
│   ├── skills/       (95 个，原样还原)
│   ├── agents/       (4 个)
│   ├── plugins/      (2 个)
│   └── settings.json
├── .claude.json      (9 个 MCP 合并写入，token 为占位符)
└── .codex/
    └── config.toml
```

7 个密钥在还原产物里全部以 `{{占位符}}` 形式存在，**真实值 0 落盘**。

> 一句话：你的整套环境（9 MCP / 95 Skill / 4 Agent / 2 Plugin / 5 Hook + Codex 配置）完整搬到了新目录，而 7 把钥匙始终攥在你自己手里的 `.env` 中。

## 命令速查

| 命令 | 作用 | 典型用法 |
|---|---|---|
| `scan` | 发现并提取 AI 助手环境，隔离敏感信息，产出 v3 manifest | `agentdock scan --agent all --root ~ --out ./out` |
| `export` | 把扫描产物打包成可迁移包（默认打码，`--env` 回注） | `agentdock export --from-scan ./out/agentdock.scan.yml --out ./pkg` |
| `install` | 从包安全还原到目标机（越界校验 / 锁 / 原子写 / 幂等）；`--dry-run` 只预览不落盘 | `agentdock install ./pkg ~` |
| `validate` | 校验 manifest 合法性 | `agentdock validate ./pkg/manifest.resolved.json` |
| `doctor` | 体检环境 / 包：配置健康度、可迁移性、是否泄密（每项附**修复建议**） | `agentdock doctor --agent all --root ~` |
| `report` | 生成可分享的环境健康报告（评分 / 清单 / 检查 / 修复建议，HTML + JSON）；`--profile xinchuang` 追加信创适配启发式检查（需人工确认） | `agentdock report --agent all --out ./report` |
| `list` | 列出已捕获的 MCP / Skill / Agent 等定义清单 | `agentdock list --package ./pkg` |
| `diff` | 对比「包内容」与「目标机现状」：哪些新增 / 相同 / 变更 / 需合并 / 会冲突（不落盘） | `agentdock diff ./pkg ~` |
| `config` | 管理 AgentDock 自身配置（`agent` / `out` / `env` 默认值），存于 `~/.agentdock/config.json` | `agentdock config set agent codex` |
| `uninstall` | 反向卸载：移除包安装的文件/目录，按「与包内容是否一致」安全删除，merge 条目精确摘回包贡献的键（不动用户改动） | `agentdock uninstall ./pkg ~` |
| `sync` | 多机可控同步：`pull` / `push` / `status`，目标为目录或 zip（内网 Git clone 后按目录处理）；默认 dry-run，冲突显式列出，`sync --undo` 回滚 | `agentdock sync push /mnt/share/ai-env --apply` |

`doctor` 退出码已量化，便于 CI / 自动化区分严重度：**0** = 全通过、**1** = 仅有警告（可迁移但有隐患）、**2** = 存在失败（需处理）。加 `--json` 可机读，remediation 字段随报告一同返回。

支持的双助手：**Claude Code**（JSON：`settings.json` + `.claude.json`）与 **Codex**（TOML：`config.toml` + `AGENTS.md`）。

**Codex 配置合并（与 Claude 同权）**：`config.toml` 以 `merge` 方式安装——目标机若已存在 `config.toml`，只深度合并包内的 `mcp_servers`，**保留其原有的 `model` / `provider` 等设置**，绝不整体覆盖；全新目标机则整文件还原。卸载时同样只精确摘回包贡献的 `mcp_servers`，不动用户既有配置。这与 Claude `.claude.json` 仅合并 `mcpServers` 的语义完全对齐。

**多语言输出（i18n）**：人类可读的命令行输出支持 `en`（默认）与 `zh-CN`，通过环境变量 `AGENTDOCK_LANG` 或 `agentdock config set lang <en|zh-CN>` 切换。`--json` 输出始终为英文（机器按 key 解析，不本地化）。

## 多机同步（sync）

在自有目录 / 内网共享盘 / zip 之间做**显式、可预览、可回滚**的同步。不绑云、不要账号、不做后台自动同步；内网 Git 仓库 clone 到本地后按普通目录处理（commit / push 由你自己控制）。

```bash
# 推送本机环境到同步目标（默认 dry-run，只预览；--apply 才写入）
agentdock sync push /mnt/share/ai-env
agentdock sync push /mnt/share/ai-env --apply

# 另一台机器：先预览差异，再拉取还原
agentdock sync pull /mnt/share/ai-env --root ~
agentdock sync pull /mnt/share/ai-env --root ~ --apply

# 查看本机与远端 bundle 的差异（仅本机有 / 仅远端有 / 若现在 pull 会怎样）
agentdock sync status /mnt/share/ai-env

# zip 目标同样支持（适合拷进内网）
agentdock sync push ./ai-env.zip --apply
agentdock sync pull ./ai-env.zip --root ~ --apply
```

**可控同步（selective）**：`--include` / `--exclude` 接受裸 agent 名（`claude` / `codex`）、类别（`mcp` / `skills` / `agents` / `plugins` / `hooks` / `memory` / `settings`，可带 `claude:` 前缀）或路径 glob。规则可写进 `./sync.yaml`（或用 `--config` 指定），CLI flag 优先于文件。

```bash
agentdock sync push /mnt/share/ai-env --mode selective --include claude:skills --include codex --exclude 'agents' --apply
```

```yaml
# sync.yaml
agent: all
mode: selective
include:
  - claude:skills
  - claude:settings
exclude:
  - '**/node_modules/**'
```

**冲突与回滚**：默认 dry-run；`--apply` 执行时冲突项跳过并显式列出，`--overwrite` 覆盖，`--backup` 覆盖前先备份。每次 `pull --apply` 会在 `~/.agentdock/sync-backups/` 留下快照，`agentdock sync --undo` 按「内容是否仍是同步时写入的」做一致性校验后回滚，同步后被你改过的文件保持不动。

**加密 .env 通道（`--with-env`）**：默认只同步定义（密钥保持 `{{占位符}}`，真实值不过网）。确需携带 `.env` 时，`--with-env` 用 AES-256-GCM + scrypt 加密为 `.env.agentdock.enc` 一并同步；口令来自交互输入（不回显）或环境变量 `AGENTDOCK_SYNC_PASSPHRASE`，不写入任何文件；pull 侧解密后以 `0600` 权限原子写入，旧 `.env` 自动纳入快照可回滚。

```bash
# 推送时加密携带 .env（默认读 <root>/.env，可用 --env 指定）
AGENTDOCK_SYNC_PASSPHRASE='你的口令' agentdock sync push /mnt/share/ai-env --with-env --apply
# 拉取时解密还原 .env
AGENTDOCK_SYNC_PASSPHRASE='你的口令' agentdock sync pull /mnt/share/ai-env --with-env --apply
```

## 安全承诺

- **敏感三层隔离**：字段名 + 值形态双重识别，命中即替换为 `{{AGENTDOCK_<AGENT>_<KEY>}}`，原值进 `.env.example`，绝不下盘。
- **运行态强制跳过**：`auth.json` / `.credentials.json` / `logs.sqlite` / `cache/` 等纯凭据 / 运行产物，即使用户强制也拦下（连读都不读）。
- **引擎防御**：`install` 对每目标路径做越界校验（阻止 `../../` 穿越）；输出 / 目标目录持排他锁防并发交错；所有写为 tmp+rename 原子写；已存在且内容相同的文件自动跳过（幂等）。

> 安全 KPI：敏感泄露事故数 = 0（硬性目标）。

## 文档

- [产品需求文档 PRD](./docs/PRD.md) —— 定位、用户、场景、边界、路线图
- [Changelog](./CHANGELOG.md) —— 版本变更
- [Release Guide](./docs/release.md) —— 发布与版本维护

## License

[MIT](./LICENSE)
