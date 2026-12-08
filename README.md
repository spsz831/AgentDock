# AgentDock

> 你的 AI 编码环境（Claude Code、Codex、Gemini CLI、TRAE、Cursor / Grok Build、Cline、Roo Code、Continue、Goose、Windsurf、GitHub Copilot、OpenCode 等 38 款工具）的**诊断 · 迁移 · 交付**工具。
> 一条命令体检环境，生成中文 HTML 报告与修复建议；再把 MCP Server、Skill、Agent、Plugin、Hook、记忆**原样、安全、可复现**地搬到另一台机器 —— **而且绝不把 token 一起带走。**

[![npm version](https://img.shields.io/npm/v/agentdock-cli)](https://www.npmjs.com/package/agentdock-cli)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

![AgentDock 3 分钟快速上手](https://raw.githubusercontent.com/spsz831/AgentDock/master/docs/assets/demo.gif)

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

要求 Node.js >= 18。如果你是在本地项目仓库里试用，先运行 `npm install`，然后在 PowerShell 中执行 `.\\agentdock.cmd repair`；此入口使用当前工作区代码，无需全局安装。全局安装后可直接运行 `agentdock`，例如 `agentdock scan --agent claude`。本地工作区尚未发布的功能不会自动出现在 npm 全局版本中。

## Quickstart：3 分钟跑通

目标：不碰任何真实密钥，把本机 AI 编码环境完整搬运到一个演练目录，走完「扫描 → 打包 → 校验 → 还原」闭环。以下示例假定已全局安装；未安装时把 `agentdock` 换成 `npx agentdock-cli` 即可。

```bash
# 0. 体检（可选但推荐）：生成中文 HTML 报告，先看清环境现状
agentdock report --agent all --out ./report

# 1. 扫描：提取环境定义，密钥自动隔离为占位符
agentdock scan --agent all --root ~ --out ./scan-out
#    产出：agentdock.scan.yml（资产清单）、.env.example（待填密钥列表）、scan-report.md

# 2. 打包：生成离线交付包 + 完整性 lock（--zip 同时产出压缩包）
agentdock pack --from-scan ./scan-out/agentdock.scan.yml --out ./pkg --zip
#    产出：pkg/ 或 pkg.zip + agentdock.lock.json（逐文件 SHA-256）

# 3. 校验：确认包完整、未被改动（目录或 zip 均可）
agentdock verify ./pkg.zip

# 4. 还原：先预览要动什么，再真正写入演练目录
agentdock install --dry-run ./pkg ./try-restore
agentdock install ./pkg ./try-restore
#    还原产物里所有密钥都是 {{占位符}}；真实值始终在你手里的 .env 中
```

两分钟检查结果：`agentdock list --package ./pkg` 看搬了什么；确认无误后 `agentdock uninstall ./pkg ./try-restore` 可一键摘除演练目录。真实迁移只是把 `./pkg.zip` 拷到目标机重复第 3–4 步；需要真实密钥时用 `pack --env <你的.env>`（或 `export --env`）重新打包含值的包。

遇到报错先看 [常见问题排查](./docs/troubleshooting.md)；关心密钥与安全机制 → [安全说明](./docs/security.md)。

## 完整迁移：旧机 → 新机

```bash
# 在旧机：扫描并隔离敏感信息（产出 agentdock.scan.yml + .env.example + scan-report.md）
agentdock scan --agent all --root ~ --out ./scan-out

# 打包成可交付包（带 agentdock.lock.json；--zip 额外产出压缩包）
agentdock pack --from-scan ./scan-out/agentdock.scan.yml --out ./pkg --zip

# 把 ./pkg 或 ./pkg.zip 拷到新机后，先校验完整性与体检
agentdock verify ./pkg.zip
agentdock doctor --package ./pkg

# 交付前生成审计清单（资产 / 密钥处理 / 供应链风险）
agentdock attest ./pkg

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
| `pack` | 交付打包：`export --from-scan` + `agentdock.lock.json`（逐文件 SHA-256 + 聚合哈希）；`--zip` 额外产出压缩包 | `agentdock pack --from-scan ./out/agentdock.scan.yml --out ./pkg --zip` |
| `verify` | 按 lock 校验包（目录或 zip）：缺失/改动失败，多余文件默认告警，`--strict` 时失败 | `agentdock verify ./pkg.zip` |
| `attest` | 生成中文审计清单：资产清单、密钥处理、完整性、供应链风险；`--json` 机读，`--out` 落盘，`--strict` 有高风险退出 2 | `agentdock attest ./pkg --out audit.md` |
| `keygen` | 生成 Ed25519 签名密钥（默认 `~/.agentdock/signing.key`，0600；只打印公钥与指纹） | `agentdock keygen` |
| `sign` | 对包的 `agentdock.lock.json` 做 detached 签名，默认写出 `<包>.sig`；目录与 zip 均支持 | `agentdock sign ./pkg.zip` |
| `install` | 从包安全还原到目标机（越界校验 / 锁 / 原子写 / 幂等）；`--dry-run` 只预览不落盘 | `agentdock install ./pkg ~` |
| `validate` | 校验 manifest 合法性 | `agentdock validate ./pkg/manifest.resolved.json` |
| `doctor` | 体检环境 / 包：配置健康度、可迁移性、是否泄密、MCP 重复定义（每项附**修复建议**）；`--baseline` 与指定团队基线比对 | `agentdock doctor --baseline <id>` |
| `report` | 生成可分享的环境健康报告（评分 / 清单 / 检查 / 修复建议，HTML + JSON）；`--profile xinchuang` 追加信创适配启发式检查（需人工确认） | `agentdock report --agent all --out ./report` |
| `list` | 列出已捕获的 MCP / Skill / Agent 等定义清单 | `agentdock list --package ./pkg` |
| `agents` | 列出自动支持的全部 AI 编程工具、本机检测结果与配置文件 | `agentdock agents` |
| `diff` | 对比「包内容」与「目标机现状」（不落盘）；`--since-last` / `--snapshot <id>` 改为比对配置快照与当前配置 | `agentdock diff ./pkg ~` · `agentdock diff --since-last` |
| `snapshot` | 采集关键配置文件为本地快照；`list` 查看历史，`--redact` 打码，`--if-changed` 无变化跳过；`push` / `pull` 经共享目录（如内网 Git）分发快照 | `agentdock snapshot --redact` · `agentdock snapshot push ./git-repo` |
| `history` | 快照时间线：每次变化一行摘要（新增 / 删除 / 修改数量 + 关键路径） | `agentdock history` |
| `repair` | 汇总本机诊断与可安全自动修复项；默认预览，`--apply` 写入并复诊断 | `agentdock repair --apply` |
| `recover` | 按完整度评分列出快照候选并恢复最完整的一份；默认 dry-run，`--apply` 写入，支持 `--undo` | `agentdock recover --apply` |
| `restore` | 从快照恢复配置：默认 dry-run，`--apply` 才写入；写前自动生成写前快照，`--undo --apply` 可回滚 | `agentdock restore --snapshot latest --apply` |
| `config` | 管理 AgentDock 自身配置（`agent` / `out` / `env` 默认值），存于 `~/.agentdock/config.json` | `agentdock config set agent codex` |
| `uninstall` | 反向卸载：移除包安装的文件/目录，按「与包内容是否一致」安全删除，merge 条目精确摘回包贡献的键（不动用户改动） | `agentdock uninstall ./pkg ~` |
| `sync` | 多机可控同步：`pull` / `push` / `status`，目标为目录或 zip（内网 Git clone 后按目录处理）；默认 dry-run，冲突显式列出，`sync --undo` 回滚 | `agentdock sync push /mnt/share/ai-env --apply` |

`doctor` 退出码已量化，便于 CI / 自动化区分严重度：**0** = 全通过、**1** = 仅有警告（可迁移但有隐患）、**2** = 存在失败（需处理）。加 `--json` 可机读，remediation 字段随报告一同返回。

统一检查和修复可运行 `agentdock repair`：默认汇总本机诊断结果，预览可安全自动处理的 MCP `npx -y` / `uvx` 版本固定项，不会修改文件；确认后运行 `agentdock repair --apply`，工具先创建配置快照，再写入并复跑诊断。输出会列出快照 ID 和回滚命令。其他诊断问题、hook 脚本文本中的命令、离线或无法安全精确匹配的项目会明确列为需人工处理。也可单独使用 `agentdock fix` 只处理供应链版本固定。

## 支持的 AI 编程工具

文件级能力（`snapshot` / `diff` / `restore` / `history` / `recover` / `doctor` 配置基线）由适配器注册表自动覆盖以下 38 款工具，`--agent` 接受工具 id 或别名（如 `cursor` → `grok-build`、`roo` → `roo-code`），`--agent all` 自动采集全部已安装工具：

| 工具 id | 显示名 | 关键配置 |
|---|---|---|
| `claude` | Claude Code | `.claude.json`、`.claude/settings*.json` |
| `codex` | OpenAI Codex | `.codex/config.toml` |
| `gemini` | Gemini CLI | `.gemini/settings.json`、`GEMINI.md` |
| `antigravity` | Antigravity | `.gemini/config/mcp_config.json` |
| `opencode` | OpenCode | `.config/opencode/opencode.json(c)`、`AGENTS.md` |
| `grok-build` | Grok Build（原 Cursor） | `.cursor/mcp.json`、Cursor 用户设置 |
| `trae` | TRAE | `Trae CN` / `Trae` 用户设置与 `mcp.json` |
| `qoder` | Qoder（含 Qoder CN / 通义灵码） | `Qoder` / `Qoder CN` 用户设置与 `mcp.json`、Lingma 扩展目录 |
| `cline` | Cline | VS Code `globalStorage/.../cline_mcp_settings.json` |
| `windsurf` | Windsurf | `.codeium/windsurf/mcp_config.json` |
| `copilot` | GitHub Copilot | VS Code 用户 `settings.json`、`mcp.json`、`~/.copilot/mcp-config.json` |
| `roo-code` | Roo Code | VS Code `globalStorage/rooveterinaryinc.roo-cline/` 的 MCP 与自定义模式 |
| `kilo-code` | Kilo Code | VS Code `globalStorage/kilocode.kilo-code/` 的 MCP 与自定义模式 |
| `continue` | Continue | `.continue/config.yaml`（兼容旧 `config.json`） |
| `goose` | Goose（Block） | `.config/goose/config.yaml`（Windows `AppData/Roaming/Block/goose/`） |
| `qwen` | Qwen Code | `.qwen/settings.json`、`QWEN.md` |
| `kiro` | Kiro（AWS） | `.kiro/settings/mcp.json` |
| `aider` | Aider | `.aider.conf.yml` / `.aider.conf.yaml` |
| `zed` | Zed | `.config/zed/settings.json`（`context_servers`） |
| `crush` | Crush（Charm） | `.config/crush/crush.json` |
| `claude-desktop` | Claude Desktop | `claude_desktop_config.json`（MCP 宿主） |
| `lm-studio` | LM Studio | `.lmstudio/mcp.json`（MCP 宿主） |
| `codebuddy` | CodeBuddy（腾讯） | `.codebuddy/settings.json`、`settings.local.json`、`mcp.json`、`CODEBUDDY.md` |
| `kimi` | Kimi Code CLI | `.kimi-code/config.toml`、`.kimi-code/mcp.json`（兼容 `.kimi/`） |
| `iflow` | iFlow CLI（心流） | `.iflow/mcp/config.json`、`.iflow/settings.json`、`IFLOW.md` |
| `junie` | JetBrains Junie | `.junie/mcp/mcp.json`、`.junie/config.json` |
| `amazon-q` | Amazon Q Developer | `.aws/amazonq/agents/default.json` |
| `amp` | Amp（Sourcegraph） | `.config/amp/settings.json(c)`、Windows `%APPDATA%/amp/` |
| `factory-droid` | Factory Droid | `.factory/mcp.json`、`.factory/skills/` |
| `warp` | Warp | `.warp/mcp.json` |
| `comate` | 百度 Comate | `.comate/mcp.json`（用户级路径待实测） |
| `gptme` | gptme | `.config/gptme/config.toml` |
| `void` | Void | `Void/User/settings.json`（实验性） |
| `pearai` | PearAI | `PearAI/User/settings.json`（实验性） |
| `omp` | omp（oh-my-pi） | `~/.omp/agent/config.yml`、`models.yml`、`mcp.json` |
| `deepseek-harness` | DeepSeek Harness | `.dsh/settings.yaml` |
| `pi` | Pi | `~/.pi/agent/settings.json`、`mcp.json`、`models.json` |

`agentdock agents` 可查看本机实际检测到的工具与配置文件。

**路径验证状态**：`agentdock agents` 为每款工具标注可信度：

- `confirmed`：官方文档 + 本机或 CI 真实安装验证过。当前 14 款：Claude Code、Codex、Gemini CLI、Qwen Code、OpenCode、Factory Droid、omp、Grok Build、TRAE、Copilot、Continue、CodeBuddy、WorkBuddy、Pi。
- `documented`：按官方文档实现，尚未在真实安装上复验。
- `experimental`：路径仍为推断，需要实测确认。

CI 的 `path-probe` 会在 Ubuntu / macOS / Windows 的隔离 HOME 中真实安装 Pi、Gemini CLI、Codex、Qwen Code、OpenCode，执行各自的 `mcp add` 并断言落盘路径；Factory Droid 的平台二进制约 368 MB，只在 ubuntu 跑一次探针（Windows 已本机实测，macOS 与 Linux 同为 POSIX 主目录）。独立工作流 `GUI path probe` 在 macOS runner 上安装 VS Code，用 `code --list-extensions` 初始化并断言 `~/Library/Application Support/Code/User`，并用 `copilot mcp add` 断言 `~/.copilot/mcp-config.json`。其余工具不会为了“覆盖率”假装已验证。探针的隔离方式、新增步骤与静态审计流程见 [docs/verification.md](docs/verification.md)。

**语义化迁移（v1.4）**：`scan` / `export` / `pack` / `sync` 与文件级能力一样覆盖全部 38 款工具——`--agent` 接受任意工具 id 或 `all`。每个工具按自身格式读取 MCP、全局指令、规则与技能：

- **MCP**：按工具声明的配置文件与容器键提取（`mcpServers` / `mcp` / `context_servers` / `extensions` / `amp.mcpServers`），支持 JSON、JSONC、YAML、TOML。
- **指令 / 规则**：`CLAUDE.md`、`AGENTS.md`、`GEMINI.md`、`CODEBUDDY.md`、`QWEN.md`、Windsurf `global_rules.md`，以及 `.cursor/rules`、`.continue/rules`、`.codebuddy/rules` 等规则目录。
- **技能 / 子代理**：`.claude/skills`、`.codebuddy/skills`、`.factory/skills`、`.codebuddy/agents`、Amazon Q `cli-agents/` 等目录按子目录 / 文件采集。
- **目录型配置**：DeepSeek Harness 的 `.dsh/profiles/**` 补丁文件自动纳入。

安装采用**整文件深合并**：目标机已有的配置键与 MCP 会保留，包内同名键覆盖；全新目标机则完整还原。Claude 仍只合并 `.claude.json` 的 `mcpServers`，Codex 仍只合并 `config.toml` 的 `mcp_servers`，行为与此前一致。

**已知限制**：系统钥匙串 / VS Code SecretStorage 中的密钥不会被扫描；账号云同步的配置可能只落盘部分内容；Qoder CN、Comate、Void、PearAI 的部分路径仍属实验性；JSONC 注释在导出后不保留（内容仍有效）；没有 MCP 的工具（如 Aider）只迁移配置文件。CodeGeeX、CodeArts Snap、Augment Code、Sourcegraph Cody、OpenHands、Plandex 等仍未加入，需先实测路径。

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

## 配置快照与回滚（snapshot / diff / restore）

用于防止「某次升级 / 插件 / 网关配置把 `~/.claude/settings.json` 大面积改写」这类问题：先留基线，异常时逐项看差异，再一键回滚。

```bash
# 建立基线：只采集关键配置文件，存到 ~/.agentdock/snapshots/<时间戳>/
agentdock snapshot
agentdock snapshot list
agentdock history                    # 时间线：每次快照相对上一份改了什么
agentdock snapshot --if-changed      # 挂到启动脚本/计划任务：无变化不重复落盘
agentdock snapshot --redact          # 敏感值打码后保存（结构与键名仍可比对）

# 分享 / 换机：经共享目录（内网 Git 工作副本）分发，明文快照默认拒绝导出
agentdock snapshot push ./agentdock-baseline            # 写到 ./.agentdock-baseline/.agentdock-snapshots/<id>/
agentdock snapshot pull ./agentdock-baseline            # 另一台机器导入后可 recover
agentdock snapshot push ./repo --force                  # 确需导出明文时才加 --force

# 团队基线偏离检查：关键项（model/modelPicker/mcpServers/env）缺失判失败，其余差异告警
agentdock doctor --agent claude --baseline <快照 id 或路径>

# 与最近快照逐键比对（新增 / 删除 / 修改；值统一打码）
agentdock diff --since-last
agentdock diff --snapshot latest --exit-code   # 有差异时退出码 1，便于 CI

# 恢复：默认 dry-run 只预览；--apply 才写入（写前自动再存一份快照）
agentdock restore --snapshot latest
agentdock restore --snapshot latest --apply
agentdock restore --undo --apply               # 撤销刚才的恢复

# 不确定该用哪份备份时：按完整度评分（文件齐全度 + 顶层键/env/MCP 数量）排序
agentdock recover                               # 只看候选与推荐
agentdock recover --apply                       # 恢复评分最高的一份
agentdock recover --snapshot <id> --apply       # 指定某一份
agentdock recover --undo --apply                # 撤销
```

- 快照目录：`~/.agentdock/snapshots/<id>/`，含 `snapshot.json` 元数据与 `files/` 配置文件副本；`~/.agentdock/snapshots/index.json` 为索引。
- 默认**明文**保存（仅本机、不联网、不上传），请勿把 `~/.agentdock/snapshots` 提交到仓库；需要分享差异时用 `--redact` 重新采集。
- `doctor` 新增「配置基线」检查：与本 agent 最近快照相比，顶层键减少 ≥30% 或 `model` / `modelPicker` / `mcpServers` / `env` 等关键项消失时判为失败，并给出 `diff` / `restore` 命令。
- `recover` 的完整度评分：文件齐全度 0–60、顶层键 0–20、env 0–10、MCP 0–10；脱敏快照无法还原真实密钥，扣 20 分。恢复前同样自动生成写前快照。
- 快照与基线已支持全部 38 款工具：`agentdock snapshot --agent gemini`、`agentdock doctor --agent roo-code`；配置格式覆盖 JSON / JSONC（含注释）/ YAML / TOML，`--agent all` 自动取并集并去重。

## 离线交付（pack / verify / attest）

外网调好的环境打成**无网络依赖、密钥零落盘、可校验**的离线包，拷进内网机器一条命令还原。

```bash
# 打包：安装包 + agentdock.lock.json；--zip 同时产出压缩包
agentdock pack --from-scan ./scan-out/agentdock.scan.yml --out ./pkg --zip

# 目标机 / CI：校验包内容与 lock 一致（目录或 zip 均可）
agentdock verify ./pkg.zip
agentdock verify ./pkg --strict      # 多余文件也算失败

# 交付审计：资产清单 / 密钥处理 / 完整性 / 供应链风险
agentdock attest ./pkg               # 中文 Markdown
agentdock attest ./pkg --json        # 机读
agentdock attest ./pkg --out audit.md  # 写入文件（可归档 / 交付给安全团队）
agentdock attest ./pkg --strict      # 有高风险时退出码 2

# 可选：对本机交付包做 detached 签名（Ed25519，无需外部工具）
agentdock keygen                     # 首次生成 ~/.agentdock/signing.key
agentdock sign ./pkg                 # 写出 ./pkg.sig
agentdock verify ./pkg               # 自动发现 ./pkg.sig 并验签
```

**lock 口径**：`agentdock.lock.json` 逐文件记录相对路径、大小、SHA-256（含 `manifest.resolved.json`、`meta/install-plan.json`、`payload/**`、`.env.example`、`package.json`），并记聚合哈希、扫描清单来源与哈希、生成时间、工具版本；不记录本机绝对路径。

**verify 严格度**：缺失或哈希不符 → 退出 1；lock 自身聚合哈希不符 → 判定 lock 被改动；包内多出未登记文件 → 默认告警，`--strict` 时退出 1。

**attest 供应链风险**：未固定版本的 `npx -y`（高）、`uvx`（中）、hook 定义（中）、`bypassPermissions` / `dangerouslySkipPermissions`（高）、`Bash` / `Bash(*)` 过宽权限（中）。技能与文档文本里的 `npx -y` 示例汇总为一条中风险，避免误报。所有检查只在本地完成，不联网。

**签名（可选）**：`agentdock keygen` 生成 Ed25519 密钥（默认 `~/.agentdock/signing.key`，POSIX 下 0600，私钥只留在本机、绝不打印）；`agentdock sign <包>` 对 `agentdock.lock.json` 做 detached 签名，默认写出同级 `<包>.sig`；`agentdock verify <包>` 自动发现并验签，`--signature <文件>` 可显式指定。签名文件内嵌公钥与 lock 的 SHA-256，第三方只需包和 `.sig` 即可验签，不依赖本机密钥环。签名覆盖 lock，而 lock 覆盖全部文件，因此等价于覆盖整个包内容。

## 安全承诺

- **敏感三层隔离**：字段名 + 值形态双重识别，命中即替换为 `{{AGENTDOCK_<AGENT>_<KEY>}}`，原值进 `.env.example`，绝不下盘。
- **运行态强制跳过**：`auth.json` / `.credentials.json` / `logs.sqlite` / `cache/` 等纯凭据 / 运行产物，即使用户强制也拦下（连读都不读）。
- **引擎防御**：`install` 对每目标路径做越界校验（阻止 `../../` 穿越）；输出 / 目标目录持排他锁防并发交错；所有写为 tmp+rename 原子写；已存在且内容相同的文件自动跳过（幂等）。

> 安全 KPI：敏感泄露事故数 = 0（硬性目标）。

## 文档

- [产品需求文档 PRD](./docs/PRD.md) —— 定位、用户、场景、边界、路线图
- [稳定性契约 STABILITY](./docs/STABILITY.md) —— 命令 / flag / 包格式 / `--json` 的兼容承诺
- [常见问题排查 Troubleshooting](./docs/troubleshooting.md) —— 排错三步法、错误码对照、常见坑
- [安全说明 Security](./docs/security.md) —— 威胁模型、密钥防线、完整性机制、已知限制
- [Changelog](./CHANGELOG.md) —— 版本变更
- [Release Guide](./docs/release.md) —— 发布与版本维护

## License

[MIT](./LICENSE)
