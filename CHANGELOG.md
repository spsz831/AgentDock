# Changelog

All notable changes to this project will be documented in this file.

## [1.9.9] - 2026-12-12

### Fixed
- 按 `SKILL.md` 识别 Claude Code、Codex 和已配置工具技能目录中的技能及目录链接。
- 更新扫描缓存指纹，技能文件增删时重新扫描。

### Added
- 实时报告单独展示 `.agents/skills` 共享技能的识别情况，并说明统计范围和运行时验证边界；共享技能尚不包含在扫描交付包中。

## [1.9.8] - 2026-12-11

### Documentation
- 修正密钥隔离与 `.env.example` 的说明，明确识别范围、手动检查及 `--env` 回注的安全边界。
- 更新项目介绍页与首次体验说明，澄清扫描索引、体检警告退出码及签名验证方式。
- 从公开仓库移除推广草稿。

## [1.9.7] - 2026-12-10

### Changed
- `pack --zip` 改为**流式打包**：边读文件、边压缩、边写目标 zip，内存占用与包体积无关（64 MB 不可压缩文件峰值 307 MB → 89 MB）；产物与内存版 `createZip` 逐字节一致。
- `pack` 的 lock 计算改为有界并发流式 SHA-256，不再把整包读入内存。

### Fixed
- CRC32 增加纯 JS 回退：Node 18/20（无 `zlib.crc32`）上 `pack --zip` 不再崩溃。
- 增量索引指纹加入 `ctimeMs`，进一步降低时间戳精度较粗场景下的漏判概率。

### Tests
- 新增流式 zip 测试：与内存版逐字节一致、roundtrip 正确（含空文件、中文路径、不可压缩回退 store）。

## [1.9.6] - 2026-12-10

### Added
- **增量扫描索引**：`scan` / `doctor` / `report` 会把扫描结果按工具缓存到 `<root>/.agentdock/scan-index.json`，配置未变时直接复用，跳过重复读取与解析；指纹只覆盖扫描器实际读取的精确路径（按读取深度取样，不递归 `.claude/projects` 等运行态大目录），配置增删改会正确触发重扫；索引损坏或写入失败静默降级为全量扫描。
- 新增 `--no-cache`（`scan` / `doctor` / `report`）：绕过索引强制全量扫描。
- 新增 3 项增量索引回归测试：配置变化后重扫、`--no-cache` 不落盘、索引损坏降级重建。

### Fixed
- `verify` 目录包缺 `agentdock.lock.json` 时先报错再读内容：错误路径从冷缓存下的 42 s 压到 ~80 ms；`readPackageContents` 目录遍历改为 8 路并发，目录包 verify 2.4 s → ~1.1 s。
- `pack` 包内容只读一次：lock 哈希与 zip 组包共用同一份内存数据，取消“写完包 → 全量读一遍算哈希 → 再全量读一遍打 zip”；51 s → 17 s。
- `pack --zip` 改用 deflate(6) 压缩（不可压缩文件回退 store，绝不比 store 更大），CRC32 改用原生 `zlib.crc32`：包体积 203 MB → 123 MB，pack 时间 17 s → ~13 s；旧版 store zip 仍可正常校验。

### Changed
- CLI 命令实现改为按需加载（动态 `import`）：`--version` / `--help` 从 330 ms 压到 65–83 ms，全部命令启动更轻；`--version` / `--help` 测试无回归。
- `doctor` / `report` / `scan` 共享单一扫描缓存（`src/core/live-scan.ts`）：同一进程内每个工具只扫描一次，消除重复采集。
- `doctor` 的运行态探测由全树遍历改为有界深度探测（live 模式限 3 层，产物/安装包仍全深度）：`doctor --agent claude` 6.4 s → ~1.0 s。
- 泄露扫描跳过已知不可压缩/二进制文件，文件与条目双层并发，`findSecretLeaks` 增加文件级 + 行级前缀预筛：doctor 单次文本扫描大幅降低。
- `export` 改为单遍复制：边读边判断文本/二进制，只打码有泄露文件，跳过 `.git` / `node_modules` / `__pycache__` / `*.pyc` 等可再生产物：79 s → ~6 s。
- `list` 底部不再重复显示“已隔离 N 个机密”（已包含在顶部汇总中）；标题/汇总/分类标签改为中英文双语；`export` / `validate` 成功行双语；23 个命令均在 `--help` 中给出一行中文说明，不再只有 fix/repair 有说明。

### Performance (real machine, local data)
| 命令 | 优化前 | 优化后 |
|---|---|---|
| `--version` | 329–353 ms | ~70 ms |
| `scan --agent all` | 381 ms | ~220 ms |
| `doctor --agent claude` | 6,354 ms | ~1,050 ms |
| `doctor --agent all` | 6,915–7,297 ms | ~1,020 ms |
| `report --agent all` | 7,043–7,274 ms | ~1,050 ms |
| `export`（203 MB） | 79,856 ms | ~5,000 ms |
| `pack --zip` | 51,681 ms | ~17,000 ms |
| `verify`（缺 lock） | 2,202 ms / 42 s（冷） | ~80 ms |
| 包体积（203 MB 源）| 203 MB | 123 MB |

## [1.9.5] - 2026-12-10

## [1.9.4] - 2026-12-09

### Changed
- `install --dry-run`、`diff`、`list --package`、`uninstall` 默认只输出结论摘要（新建/合并/冲突数量、各工具的条目计数），不再逐条刷屏；加 `--verbose` 才展开逐项明细。冲突项与被跳过的项仍默认显示，避免漏掉需要处理的内容。
- `scan` 的人类可读输出改为中文，并调整为先给结论（已隔离密钥数）再给文件路径。
- README 演示动图下补充说明：动图为流程示意，实际数量与文件名以本机为准，逐项明细用 `--verbose`。

## [1.9.3] - 2026-12-09

### Added
- 新增 `agentdock <命令> --help` 与 `agentdock help <命令>`：显示该命令的用法，不再直接执行命令；覆盖全部命令。
- 全局 `--help` 增加 `--agent` 说明：接受工具 id（如 `claude`、`codex`、`grok-build`）或 `all`。

### Changed
- `agentdock agents` 在每行显示工具 id（如 `Claude Code（claude）`），与末尾 `--agent <id>` 提示对应；末尾提示改为引用上方括号内的 id。

## [1.9.2] - 2026-12-09

### Changed
- 默认输出语言改为简体中文：未设置 `AGENTDOCK_LANG` 或 `config lang` 时，人类可读输出使用中文。需要英文时运行 `agentdock config set lang en` 或设置 `AGENTDOCK_LANG=en`；`--json` 机器输出不受影响。

## [1.9.1] - 2026-12-09

### Changed
- `agentdock report` 默认输出改为中文体检摘要，只展开提醒项与需处理项；完整的逐项检查仍写入 HTML / JSON 报告。
- `agentdock snapshot` 明确提示：默认快照可能包含可直接读取的真实密钥，请勿分享或提交，需要脱敏时使用 `--redact`。
- `agentdock restore` 的恢复预览改用中文动作标签，并说明“无需恢复”表示目标文件与快照一致；dry-run 不会修改任何文件。

### Fixed
- `agentdock history` 只与相同工具范围的上一份快照比较，修复 `--agent all` 与单工具快照混排时误报数千条变更；起始快照标注为基线，避免误读。

## [1.9.0] - 2026-12-09

### Changed
- `agentdock agents` 默认只显示本机找到配置的工具，输出更简洁，并提供检查与备份指引；使用 `--all` 可查看完整支持清单。

## [1.8.3] - 2026-12-08

### Added
- 新增 `agentdock repair` 统一诊断修复入口：汇总本机诊断并预览可安全处理的 MCP 版本固定项；交互终端询问确认，写入前创建快照，完成后复查。未覆盖的问题明确列为需处理或可忽略。
- 新增 `agentdock fix` 命令：查询 npm / PyPI 最新版本并固定未指定版本的 `npx -y` / `uvx` 配置。默认只预览，`--apply` 才写入；精确替换并保留 JSONC 注释和原文件格式，不安全或离线项目跳过。
- 增加 Windows 本地启动器 `agentdock.cmd` 和 `npm run agentdock`，无需全局安装即可从源码运行 CLI。
- `doctor` / `report` 的供应链修复建议指向统一的 `repair` 命令。

## [1.8.4] - 2026-12-09

### Changed
- 移除 iFlow CLI 与 CodeBuddy（腾讯）适配器，保留 WorkBuddy（腾讯）。
- 百度 Comate 显示名明确为“百度 Comate（文心快码）”。
- README 工具清单按国产与海外分组，并将同一厂商的工具放在一起。

## [Unreleased]

## [1.8.2] - 2026-12-07

### Added
- 新增 WorkBuddy（腾讯）适配器：用户级 `~/.workbuddy/mcp.json`（`mcpServers`）与 `settings.json`，语义层采集 `skills/`、`USER.md`、`MEMORY.md`；来源为 workbuddy.cn 官方 MCP 指南，并经本机真实安装验证，标记 `confirmed`。

### Fixed
- 报告“环境清单”按注册表显示各工具真实名称，不再把所有非 Claude 行都显示成 Codex；并注明该表只列出含可迁移定义的工具。

## [1.8.1] - 2026-12-07

### Fixed
- 收紧自由文本令牌识别：`sk-stack` 这类短代码标识符不再被误判，`Bearer AGNES_API_KEY` / `YOUR_TOKEN_HERE` 等环境变量占位符不再报泄露。
- Copilot 自动生成的 `~/.copilot/config.json` 按 JSONC 解析；`doctor` 使用注册表声明的格式，不再因 `//` 注释误报“配置文件非法”。

## [1.8.0] - 2026-12-06

### Added
- 新增 `GUI path probe` 工作流：在 macOS runner 安装 VS Code 并断言用户目录，同时用 `copilot mcp add` 断言 `~/.copilot/mcp-config.json`。
- 新增 3 分钟快速上手演示 GIF（`docs/assets/demo.gif`），展示体检、扫描、打包、校验与 dry-run 安装。

### Changed
- ubuntu 的 Factory Droid 安装增加 `actions/cache` npm 缓存，固定版本后续运行不再重复下载。

## [1.7.0] - 2026-12-06

### Added
- omp（oh-my-pi）升级为 `confirmed`：通过 RPC 模式发送 `/mcp add probe --scope user -- echo hi`，在 Windows 临时 HOME 实测写入 `~/.omp/agent/mcp.json`；官方来源补充到 `docs/mcp-config.md`。

### Changed
- CI `path-probe` 的 Factory Droid 安装与探针限定到 ubuntu，避免 macOS / Windows 重复下载约 368 MB 的平台二进制。

## [1.6.0] - 2026-12-06

### Added
- CI `path-probe` 增加 OpenCode：三平台隔离 HOME / XDG 目录中执行 `opencode mcp add`，断言写入 `~/.config/opencode/opencode.jsonc`。
- OpenCode V2 语义：支持 `mcp.servers` 嵌套结构，旧的扁平 `mcp` 仍兼容；OpenCode 升级为 `confirmed`。
- Pi 迁移纳入 `SYSTEM.md` 与 `APPEND_SYSTEM.md`；`keybindings.json`、`themes/`、`extensions/`、`auth.json`、`sessions/` 明确不迁移，边界写入 `docs/verification.md`。
- CI `path-probe` 增加 Factory Droid：三平台隔离 HOME 中执行 `droid mcp add`，断言写入 `~/.factory/mcp.json`；三平台 CI 通过，Factory Droid 升级为 `confirmed`。

### Changed
- Continue CLI 没有非交互的 MCP 写入命令，不纳入 CI 探针，保持 `documented`；原因记录在 `docs/verification.md`。
- 静态审计复查发现 Continue 的 MCP 文档旧链接 404，改为 `https://docs.continue.dev/customize/deep-dives/mcp`。

## [1.5.0] - 2026-12-05

### Added
- golden 样本 `multi-format-semantic`：Gemini（JSON + 指令）、Continue（YAML + 规则）、Amp（JSONC，带点顶层键）、Kimi（TOML + 独立 MCP 文件）的 scan → export → install 闭环。
- golden 样本 `codebuddy-skills`：MCP + 指令 + 规则目录 + 技能目录 + 子代理目录。
- golden 测试框架支持按工具声明 `counts`，并对 JSONC / YAML 做语义比对（不再要求字节一致）。

### Fixed
- `uninstall` 撤销整文件合并后清理空的 MCP 容器；完全由包创建的配置在卸载后保留文件路径、清空包内容，避免误删用户依赖的配置文件。
- `uninstall` 的 YAML / JSONC 反合并纳入回归测试。
- Pi 旧路径 `.pi/agent/config.json`、`.pi/settings.json` 与官方文档不符，导致已安装 Pi 不被识别；现已在本机实测（8 款工具被识别，2 个 MCP / 4 个 memory / 5 个 skills）。
- 跨平台路径测试覆盖 Goose / Zed / Amp / Claude Desktop / VS Code 系工具在 Windows、macOS、Linux 的目录约定。
- CI 新增 `path-probe`：在 ubuntu / macOS / Windows 的隔离 HOME 中真实安装 Pi CLI，执行 `pi mcp add` 并断言写入 `~/.pi/agent/mcp.json`。

### Changed
- `agents` / `doctor --agent all` 的安装检测纳入语义目录：只有 `.codebuddy/skills/`、规则目录等存在时也会识别为已安装，不再要求必须有配置文件。
- 新增注册表「路径唯一归属」测试：共用 `~/.gemini` 的 Gemini CLI 与 Antigravity 各自只认领自己的文件，避免重复采集。
- DeepSeek Harness 的 `profiles/**` 补丁文件现在也会提取 `mcp:` 定义，`list` / `report` 的 MCP 清单不再漏掉 profile 级 server；文件本身仍以整文件合并迁移。
- Pi 路径按官方文档修正为 `~/.pi/agent`：`settings.json` / `mcp.json` / `models.json`，MCP 键为 `mcpServers`；新增 user-level 指令、`prompts/` 规则目录与 `skills/` 技能目录采集。
- 新增路径可信度分级：`agentdock agents` 为每个工具标注 `confirmed` / `documented` / `experimental`，并展示官方文档链接；本机实测的 9 款标为 `confirmed`，其余按文档或推断如实标注。
- CI `path-probe` 从 Pi 扩展到 Gemini CLI 与 Codex：三平台隔离 HOME 中执行 `mcp add` 并断言落盘路径。
- 新增 `docs/verification.md`：说明三档可信度、CI 探针隔离方式（含 Codex 必须用 `CODEX_HOME`）、新增探针步骤与静态审计流程。
- omp（oh-my-pi）路径修正为 `~/.omp/agent/mcp.json`（`mcpServers`）+ `config.yml` / `models.yml`，旧版 `config.yml` 内的 `mcp` 键继续兼容。
- 静态审计补充来源：37 款工具全部登记官方文档链接，测试强制“每个工具必须有来源”；`confirmed` 仍需额外通过本机或 CI 真实验证。
- Kimi 路径按官方文档补 `.kimi-code/config.toml` 与旧版 `.kimi/mcp.json`；iFlow 补全局 MCP 文件 `~/.iflow/mcp/config.json`。
- `agentdock agents` 增加能力矩阵：MCP / 指令 / 规则 / 技能 / 子代理 / 配置文件，文本与 JSON 输出均可见。
- CI `path-probe` 增加 Qwen Code：三平台隔离 HOME 中执行 `qwen mcp add --scope user` 并断言 `~/.qwen/settings.json`；Qwen Code 升级为 `confirmed`。

### Tests
- 全套 29 个文件 / 196 项测试通过。

## [1.4.1] - 2026-12-05

### Fixed
- **机密识别误报**：`CLAUDE_CODE_MAX_CONTEXT_TOKENS`、`CLAUDE_CODE_MAX_OUTPUT_TOKENS` 等纯数字 / 布尔配置不再被当成令牌，`.env.example` 与包的 `secrets` 清单只保留真正需要填写的凭据。
- 判定逻辑收敛为 `isSensitiveEntry(key, value)`：值匹配已知令牌形状仍优先识别；键名像凭据但值为纯数字 / 布尔 / 空值时跳过。
- 更新 `mixed-full` golden 样本与 `sensitive` 测试，锁定新行为。

## [1.4.0] - 2026-12-05

语义化迁移落地：`scan` / `export` / `install`（以及 `pack` / `sync`）从 Claude Code / Codex 扩展到注册表中的全部 37 款工具，迁移 MCP、全局指令 / rules、skills 与子代理。

### Added
- **通用语义扫描器 `src/scanners/semantic-scanner.ts`**：按工具语义声明采集 MCP、指令、规则目录、技能目录、子代理目录与目录型配置。
- **语义注册表 `src/agents/semantic.ts`**：为 35 款工具声明 MCP 配置文件 + 容器键（`mcpServers` / `mcp` / `context_servers` / `extensions` / `amp.mcpServers` 等）、指令文件、规则 / 技能 / 子代理目录。
- **统一配置格式工具 `src/utils/config-format.ts`**：JSON / JSONC / YAML / TOML 的解析与序列化；`snapshot` 差异解析复用之。
- **多格式安装合并**：`install` 的 merge 现在支持 YAML 与 JSONC（此前仅 JSON / TOML），并按目标扩展名保留格式。
- **目录型配置采集**：DeepSeek Harness `.dsh/profiles/**`、Amazon Q `cli-agents/`、CodeBuddy `rules/` / `skills/` / `agents/`、Continue `.continue/rules/`、Cursor `.cursor/rules/`、Factory Droid `.factory/skills/`。
- **`scanRoot`**：v3 manifest 记录扫描主目录，`export --from-scan` 不再依赖 `.claude` / `.codex` 路径推断。
- 新增 `test/semantic-migration.test.ts`（3 项）：四种格式的 scan→export→install 闭环、目标机整文件合并、指令 / 规则 / 技能迁移、未知工具报错。

### Changed
- `scan` / `export` / `report` / `list` / `sync` 的 `--agent` 从 `claude|codex|all` 扩展为任意注册工具 id 或 `all`；旧取值完全兼容。
- 非 Claude / Codex 工具的配置文件以 `merge` 方式安装：保留目标机已有键与 MCP，包内同名键覆盖；全新目标机完整还原。
- Claude `.claude.json`（仅 `mcpServers`）与 Codex `config.toml`（仅 `mcp_servers`）的合并语义保持不变。
- `list` / `report` 的清单与报告支持全部工具，显示名取自注册表。

### Limitations
- JSONC 导出后写回标准 JSON（不保留注释）；YAML / TOML 保留格式。
- 系统钥匙串 / VS Code SecretStorage 中的密钥仍不会被扫描；实验性路径（Comate、Void、PearAI、Pi 等）仍需真机验证。
- 云端账号同步且未落盘的配置无法迁移。

## [1.3.2] - 2026-12-05

第二档路径实测与接入：适配范围从 25 款扩展到 37 款。新增 CodeBuddy、Kimi Code CLI、iFlow CLI、JetBrains Junie、Amazon Q Developer、Amp、Factory Droid、Warp、百度 Comate、gptme、Void、PearAI；同时把 Qoder 扩展为 Qoder CN / 通义灵码，并补齐 Copilot CLI 的 `settings.json`。

### Added
- **CodeBuddy（腾讯）**：`~/.codebuddy/settings.json`、`settings.local.json`、`mcp.json`、`CODEBUDDY.md`（官方文档确认全局目录）。
- **Kimi Code CLI**：`~/.kimi/config.toml` 与 `~/.kimi-code/mcp.json`（官方文档：MCP 独立于 config.toml）。
- **iFlow CLI**：`~/.iflow/settings.json`（官方文档确认）。
- **JetBrains Junie**：`~/.junie/mcp/mcp.json`、`~/.junie/config.json`。
- **Amazon Q Developer**：`~/.aws/amazonq/agents/default.json`；CLI 的 `cli-agents/` 目录留待 v1.4 通配。
- **Amp（Sourcegraph）**：`.config/amp/settings.json(c)` 与 Windows `%APPDATA%/amp/settings.json`；MCP 键为 `amp.mcpServers`。
- **Factory Droid**：`~/.factory/mcp.json`。
- **Warp**：`~/.warp/mcp.json`。
- **百度 Comate**：`.comate/mcp.json`（实验性，用户级路径待实测）。
- **gptme**：`~/.config/gptme/config.toml`。
- **Void / PearAI**：按 VS Code 分支的 `Void/User/settings.json`、`PearAI/User/settings.json` 探测（实验性）。
- **Qoder**：增加 `qoder-cn` / `lingma` / `tongyi-lingma` 别名与 Qoder CN 用户目录、VS Code Lingma 扩展目录。
- **GitHub Copilot**：补充本机实测存在的 `~/.copilot/settings.json`。

### Notes
- 本机只读探测确认了 `~/.copilot`、`~/.continue`、`~/.codebuddy`、`~/.openhands` 等目录；未安装工具的路径以官方文档为准。
- `agentdock agents` 会标注 `experimental` 与路径说明；未确认路径的工具不应作为唯一备份依据。
- 仍未接入：CodeGeeX、CodeArts Snap、Augment Code、Sourcegraph Cody、OpenHands、Plandex（需先实测）。

## [1.3.1] - 2026-12-05

适配范围从 14 款扩展到 25 款：新增 Roo Code、Kilo Code、Continue、Goose、Qwen Code、Kiro、Aider、Zed、Crush、Claude Desktop、LM Studio；GitHub Copilot 适配器同时覆盖 Copilot CLI。纯增量，无破坏性变更。

### Added
- **11 个第一档适配器**：Roo Code / Kilo Code（复用 Cline 的 globalStorage 模式）、Continue（YAML / 旧 JSON）、Goose（extensions 即 MCP）、Qwen Code（Gemini CLI 分支）、Kiro（AWS）、Aider、Zed（`context_servers`）、Crush、Claude Desktop、LM Studio。
- **GitHub Copilot CLI**：`copilot` 适配器增加 `~/.copilot/config.json` 与 `~/.copilot/mcp-config.json`，与 VS Code 扩展配置一并覆盖。
- 新增 1 项测试：第一档工具的跨工具快照与 YAML 差异；别名断言扩展到 `roo` / `qwen-code` / `continue-dev`。

### Notes
- Claude Desktop / LM Studio 属于 MCP 宿主而非编码 CLI，适配目的主要是备份本机 MCP Server。
- 第二档（通义灵码、Comate、CodeBuddy、CodeArts Snap、CodeGeeX、JetBrains AI / Junie、Amazon Q、Void / PearAI 等）需在临时目录实测路径后再加入。

## [1.3.0] - 2026-12-05

从「Claude Code / Codex 双助手」扩展为「自动支持全部 AI 编程工具」：新增适配器注册表，`snapshot` / `diff` / `restore` / `history` / `recover` / `doctor` 配置基线自动覆盖 14 款工具；新增 `agentdock agents` 查看支持与检测结果；配置解析新增 JSONC 与 YAML。向后兼容，仅新增命令、flag 取值与输出字段。

### Added
- **适配器注册表 `src/agents/registry.ts`**：以数据方式声明每款工具的配置文件、关键配置项与 MCP 键；支持 id 与别名（`cursor` → `grok-build`、`oh-my-pi` → `omp` 等）。
- **文件级能力覆盖 14 款工具**：Claude Code、Codex、Gemini CLI、Antigravity、OpenCode、Grok Build（原 Cursor）、TRAE、Qoder、Cline、Windsurf、GitHub Copilot、omp（oh-my-pi）、DeepSeek Harness、Pi。
- **`agentdock agents [--root <dir>] [--json]`**：列出全部支持工具、别名、是否检测到配置、已存在的配置文件与实验性路径说明。
- **JSONC / YAML 解析**：`snapshot` 与 `diff` 可解析带注释的 `opencode.json(c)`、`omp` / DeepSeek Harness 的 YAML 配置；`--redact` 同时覆盖 JSON / YAML / TOML 中的令牌键。
- **`doctor --agent <工具id>`**：为 Claude / Codex 之外的工具提供通用体检——配置存在性、配置可解析、供应链风险、MCP 重复定义、配置基线（`config-valid:<id>` / `config-baseline:<id>` 等）。
- 新增 11 项测试（`test/registry.test.ts`），覆盖别名、跨工具快照、JSONC/YAML 差异、恢复、通用体检与未知工具报错。

### Changed
- `snapshot` / `history` / `diff --since-last` 的 `--agent` 取值从 `claude|codex|all` 扩展为任意注册工具 id 或 `all`；旧取值与旧快照完全兼容。
- `doctor --agent all` 在 Claude / Codex 专属检查之外，自动纳入本机已安装的其他工具（未安装的工具不产生噪音）。
- `mcp-duplicate` 检查按工具分组，避免把不同工具中的同名 MCP 误判为重复。
- `recover` 的 `all` 快照评分改为以「历史快照出现过的文件」为参照，避免未安装工具被计为缺失而失真。

### Limitations
- 语义扫描 / 报告 / 同步（`scan` / `export` / `pack` / `sync`）仍只支持 Claude Code 与 Codex，传其他工具会返回明确错误；计划在 v1.4 补齐 MCP / rules / skills 的语义化扫描与导出。
- 系统钥匙串、VS Code SecretStorage 中的密钥不在快照范围内；Qoder / Pi 路径为实验性；DeepSeek Harness `profiles/*/cordis.patch.yml` 需通配支持（v1.4）。

## [1.2.0] - 2026-12-05

配置可观测与可回滚：新增本地配置快照、逐键差异、时间线、恢复/撤销、快照候选评分、快照分享与团队基线偏离检查，`doctor` 增加「配置基线」与「MCP 重复定义」检查；e2e 脚本增加临时目录写路径守卫。18 项新测试。

### Added
- **`agentdock snapshot [create|list]`**：采集 `.claude.json`、`.claude/settings.json`、`.claude/settings.local.json`、`.codex/config.toml` 到 `~/.agentdock/snapshots/<id>/`（含 `snapshot.json` 元数据、`files/` 副本与 `index.json` 索引）；默认明文本地保存，`--redact` 对令牌类值打码。
- **`agentdock diff --since-last` / `--snapshot <id|path>`**：按 JSON / TOML 路径逐键输出新增 / 删除 / 修改，值统一打码并截断；`--exit-code` 在有差异时退出 1。原 `diff <package> [target]` 安装包对比语义不变。
- **`agentdock restore --snapshot <id>` / `--undo`**：默认 dry-run，`--apply` 才写入；写前自动生成写前快照，`restore --undo --apply` 可撤销最近一次恢复（撤销后清除记录，避免重复回滚）。
- **`doctor` / `report` 新增「配置基线」检查（live）**：与本 agent 最近快照比对，顶层键减少 ≥30% 或 `model` / `modelPicker` / `mcpServers` / `env` 等关键项消失时判 fail，并给出 `diff` / `restore` 命令；无快照时保持 pass 并提示先建立基线。
- **`snapshot --if-changed`**：与最近一次同范围快照逐文件比对，完全一致时不重复创建（输出 `created: false` / `skipped: true` 与既有快照 id），适合挂到启动脚本或计划任务；脱敏快照会先对当前内容同样脱敏再比对。
- **e2e 写路径守卫**：`scripts/e2e.ts` / `scripts/e2e-sync.ts` 启动时打印全部写入目标，并断言都在系统临时目录内；`write` / `run` 每次写入前重复校验，违反即 CI 失败。
- **`doctor --baseline <id|path>`**：与团队基线快照比对；关键项（Claude 的 `model` / `modelPicker` / `mcpServers` / `env`，Codex 的 `model` / `model_providers` / `mcp_servers`）缺失判 fail，其余差异 warn；脱敏基线只比结构。
- **`snapshot push/pull`**：`push <dir>` 把快照写到 `<dir>/.agentdock-snapshots/<id>/`（明文快照默认拒绝，需 `--redact` 或 `--force`），`pull <dir>` 导入到本地并重建索引；配合 `recover` 实现换机恢复与团队基线分发。
- **`agentdock recover`**：列出全部快照并按完整度评分（文件齐全度 60 + 顶层键 20 + env 10 + MCP 10，脱敏扣 20）排序，默认 dry-run，`--apply` 恢复评分最高的一份（或 `--snapshot <id>` 指定），支持 `--undo --apply`。恢复前自动生成写前快照。
- **`agentdock history`**：快照时间线，按「最新 → 最旧」逐条展示相对上一份快照的变化数量（新增 / 删除 / 修改）与最多 5 条关键路径；最早一条标记为基线。`--agent` / `--root` / `--json`。
- 新增错误码 `SNAPSHOT_FAILED` / `SNAPSHOT_NOT_FOUND` / `RESTORE_FAILED` / `RESTORE_NO_UNDO`。
- **`doctor` 新增「MCP 重复定义」检查（live）**：同一 MCP id 在 `.claude.json` / `.claude/settings.json` / `.claude/settings.local.json` 的根级 `mcpServers` 中重复——值不一致时 warn（重启后 `/mcp` 可能出现重复项），值一致时 info（可清理冗余）；对象按排序后比较，避免键顺序造成误报。

## [1.1.0] - 2026-12-04

工程加固与功能深化：双机同步真机 e2e、golden 样本扩充、体检覆盖供应链风险、报告增加下一步引导。24 文件 / 147 项测试通过。

### Added
- **`scripts/e2e-sync.ts` + `npm run e2e:sync`**：双机隔离 HOME（A/B）+ 共享 bundle 目录，闭环验证 `push`（dry-run → `--apply`）→ `pull`（dry-run → `--apply`）→ 还原一致性（文件集合 + JSON/TOML 语义 + 密钥保持占位符）→ `status` 对账 → 双向改动冲突（push 冲突保留旧版、`--overwrite` 覆盖；pull 冲突保本地）→ `sync --undo` 回滚 → `--with-env` 加密往返（含口令错误不留半安装状态）。CI `real-machine-e2e` job 三平台追加该步骤。
- **golden 新样本 `mixed-duplicate-across-agents`**：Claude 与 Codex 各多处同名 `GITHUB_TOKEN`（同值共享一键、异值 `_2` 消歧），锁定跨助手 agent 前缀不串台。
- **golden 新样本 `claude-hooks-secrets`**：hooks `.sh` / `.ps1` 脚本与 memory 自由文本令牌，走 `FREETEXT_<HASH>` 掩码并在 `--env` 回注后逐字节还原。
- **`src/core/supply-chain.ts`**：从 `attest` 抽出可复用的供应链检测（未固定版本 `npx -y` / `uvx`、自由文本 `npx -y` 汇总），`attest` / `doctor` / `report` 共用同一实现。

### Changed
- **`doctor` / `report` 新增「供应链风险」检查（default profile）**：未固定版本的 `npx -y`（高）与 `uvx`（中）远程拉取、hook 脚本中的 `npx -y` 汇总提示，均为 warn 级并附 remediation——体检只提醒、不判失败，评分按既有 warn 规则扣分。
- **`report` HTML 新增「下一步」引导区块**：按体检模式（live / scan / package）给出可复制的 `scan → pack → install` 命令，并说明全部本地执行、不联网不上传。

## [1.0.1] - 2026-12-04

占位符同名冲突消歧（PATCH 修复）：同一导出内多个位置的同名 leaf 密钥键不再互相覆盖——值相同共享一键，值不同自动分键（`_2`/`_3`），`--env` 回注各归各位。24 文件 / 142 项测试，三平台真机 e2e 全绿。

### Changed
- **占位符同名冲突消歧**：同一导出内多个位置的同名 leaf 密钥键（如多个 MCP 各有 `env.GITHUB_TOKEN`）——值相同 → 共享同一占位符（`.env` 一处填写、处处生效）；值不同 → 追加 `_2`/`_3` 后缀消歧。此前同名键互相覆盖，`--env` 回注会把一个 MCP 的令牌填成另一个的值。导出侧分配表成为键名权威：包内 `.env.example`、`manifest.resolved.json` 与 payload 占位符三者恒一致。

### Added
- **golden 第 8 个样本 `claude-duplicate-keys`**：4 个 MCP 同 leaf 键（唯一 / 同值共享 / 异值 `_2`）锁定冲突消歧契约；新增 `allocateSecretKey` / registry 单测。全套 24 文件 142 项通过。

## [1.0.0] - 2026-12-04

v1.0 稳定版：Phase A 稳定性契约 + Phase B 跨平台真机 CI + Phase C 真实配置样本金标准 + Phase D 用户文档。自本版本起，[STABILITY.md](./docs/STABILITY.md) 的冻结承诺正式生效——命令 / flag / 包格式（`formatVersion: 1`）/ `--json` schema（`schemaVersion: 1`）只在 MAJOR 版本变更；升级不破坏旧包。24 个测试文件、138 项测试，三平台（ubuntu / macOS / windows）真机 e2e 全绿。

### Added
- **`docs/STABILITY.md`**：SemVer 承诺、命令 / flag 冻结清单、退出码约定、包格式与 `--json` 兼容策略、弃用流程。
- **包格式 `formatVersion`**（当前 `1`）：`export --from-scan` / `pack` 写入包根 `package.json`；旧包缺失该字段按 1 兼容；未来版本在写任何文件前以稳定错误码 `PACKAGE_FORMAT_UNSUPPORTED` 拒绝，不崩溃、不半装。
- **新错误码 `PACKAGE_FORMAT_UNSUPPORTED`**：`install --json` / `diff` 可据此判断。
- **`scripts/e2e.ts` + `npm run e2e`**：三平台真机闭环 `scan → pack --zip → verify → doctor --package → keygen → sign → verify(验签) → install → 幂等重装`，使用隔离临时 HOME，验证路径分隔符、占位符打码、JSON/TOML 合并。
- **Phase C golden 样本库（`test/fixtures/golden/`，7 个真实感样本）**：`claude-full`（Claude 全功能）、`claude-minimal`、`claude-secrets-heavy`（5 结构化密钥 + 2 自由文本泄露）、`codex-typical`、`codex-rich-toml`（多 provider / profiles / projects / 嵌套 env）、`mixed-full`（双 agent 同机）、`empty-home`（空环境边界）。`test/golden.test.ts` 对每个样本锁定四条契约：类别计数、打码不泄露、`--env` 回注后 `install` 还原语义一致（JSON/TOML parse 后 deep-equal、纯文本逐字节）、幂等重装。
- **用户文档（Phase D）**：README 新增「Quickstart：3 分钟跑通」（`scan → pack → verify → install` 最短路径，标注每步产出）；新增 `docs/troubleshooting.md`（排错三步法、稳定错误码对照表、常见坑逐条处理）；新增 `docs/security.md`（威胁模型、密钥五层防线、引擎防线、完整性与签名、已知限制），README 文档列表同步补链。

### Changed
- **CI**：矩阵加入 `macos-latest`（ubuntu / macOS / windows 三件套），并新增 `real-machine-e2e` job 在三平台实跑上述闭环。
- **`--json` schema**：`schemaVersion` 提为常量 `JSON_SCHEMA_VERSION = 1`，机器输出契约冻结（字段只增不删）。
- **自由文本打码修复为整 token 替换**：`findSecretLeaks` 此前只返回值形态匹配的前缀（如 `sk-A`），打码后会残留尾部明文（如 `...BCDEFGHIJKLMNOPQrstuvwxyz`）；现在返回完整 token，占位符替换覆盖全文。golden 样本 `claude-full` / `claude-secrets-heavy` 的还原一致断言锁定此行为。
- **merge 目标损坏不再被整体替换**：`install` 的 merge 型条目（如 `.claude.json` / `config.toml`）在目标文件存在但无法解析（损坏 JSON/TOML）时，此前会静默用包内容整体替换目标文件；现在 `planInstall` 将其判为冲突（`CONFLICT`），`install` 默认失败退出 1、`sync pull` 跳过该项，用户文件永不丢失。回归测试锁定 dry-run 与实装两种路径。
- **测试**：新增 `test/golden.test.ts`（7 项）、包格式兼容 3 项与 merge 目标损坏回归 1 项，全套 24 个文件 138 项通过。

### Known limitations（golden 样本暴露，后续版本改进）
- `.claude.json` 的 MCP 在包内被聚合为仅含 `mcpServers` 的 payload，原文件其他顶层键（如 `theme`）不随包还原；`golden` 用 `claudeJsonKeys` 声明对比范围。
- 同一 agent 内不同位置的同名字段（如两个 MCP 都有 `env.GITHUB_TOKEN`）会生成同一个占位符 key，回注时互相覆盖；样本刻意规避。

## [0.9.0] - 2026-12-04

v0.9 离线交付闭环：`pack` 产出带 `agentdock.lock.json` 的交付包（可选 `.zip`），`verify` 在目标机逐文件校验，`attest` 输出中文审计清单。22 个测试文件、124 项测试。

### Added
- **`pack` 命令（P1）**：`agentdock pack --from-scan <scan.yml> --out <dir> [--zip] [--env <file>] [--overwrite]`。内部复用 `export --from-scan`（安装包格式、密钥打码、可选 `--env` 回注全部不变），再写 `agentdock.lock.json`；`--zip` 额外产出同名 `.zip`（解压即包内容，store 写入、无第三方依赖）。
- **`agentdock.lock.json`**：`schemaVersion: 1`；逐文件记录 posix 相对路径 / 大小 / SHA-256（范围：`manifest.resolved.json`、`meta/install-plan.json`、`payload/**`、`.env.example`、`package.json`），另记聚合哈希；来源只记录扫描清单文件名与其 SHA-256（不落本机绝对路径），并记录 `createdAt` 与 `agentdockVersion`。lock 自身与 `.agentdock*.lock` 运行时锁文件不参与哈希。
- **`verify` 命令（P1）**：`agentdock verify <包目录|包.zip> [--strict]`。缺文件 / 哈希不符 → 退出 1；包内多出未登记文件 → 默认告警、`--strict` 时失败；lock 自身聚合哈希不符 → 判定 lock 被改动。缺 lock 返回稳定错误码 `VERIFY_LOCK_MISSING`。zip 在内存中读取校验，无需解压。
- **`attest` 命令（P1）**：`agentdock attest <包目录|包.zip> [--strict] [--json]`，默认输出中文 Markdown 审计清单：
  - 资产清单（按助手统计 MCP / Skill / Agent / Plugin / Hook / Memory / Settings）；
  - 密钥处理（`{{AGENTDOCK_*}}` 占位符种类数、`.env.example` 是否生成、包内疑似真实令牌扫描）；
  - 完整性（有 lock 时复用 `verify`，不一致列为高风险）；
  - 供应链风险：MCP 配置中未固定版本的 `npx -y`（高）、`uvx`（中）、hook 定义（中）、`bypassPermissions` / `dangerouslySkipPermissions`（高）、`Bash` / `Bash(*)` 过宽权限（中）。技能/文档文本里的 `npx -y` 示例汇总为一条中风险，避免把文档误报成高危。
  - 默认非阻塞（退出 0）；`--strict` 且存在高风险时退出 2（与 `doctor` 的严重度约定一致）。
  - `--out <file>` 可把 Markdown（或 `--json` 时的 JSON 行）写入文件，便于归档与交付给安全团队。
- **`keygen` / `sign`（P2）**：原生 Ed25519 detached 签名，零外部依赖（本机没有 GPG / minisign 也可用）。`keygen` 生成 `~/.agentdock/signing.key`（默认路径，POSIX 下 0600；只打印公钥与指纹，私钥绝不打印）；`sign` 对包的 `agentdock.lock.json` 签名并写出同级 `<包>.sig`，目录与 zip 均支持。签名文件内嵌公钥、lock SHA-256 与签名值，第三方只需包 + `.sig` 即可验签，不依赖本机密钥环。
- **`verify` 验签**：自动发现同级 `<包>.sig`，`--signature <文件>` 可显式指定；签名无效或 lock 被改动 → 校验失败（`SIGNATURE_INVALID`）。`attest` 的完整性部分同步纳入签名状态，验签失败列为高风险。
- 新增稳定错误码：`PACK_FAILED`、`VERIFY_FAILED`、`VERIFY_LOCK_MISSING`、`ATTEST_FAILED`、`SIGN_KEY_MISSING`、`SIGN_KEY_EXISTS`、`SIGN_FAILED`、`SIGNATURE_INVALID`。
- 测试：新增 `test/pack.test.ts`（4 项）与 `test/sign.test.ts`（3 项），全套 23 个文件 127 项通过。

### Verified
- 真机单机闭环（Windows，Claude Code + Codex）：`scan` → `pack --zip`（2699 个文件）→ `verify` 目录与 zip 均通过 → `doctor --package` 无泄露；`attest --strict` 正确报出 Codex `config.toml` 中 5 个未固定版本的 MCP 包并退出 2。
- 真机签名闭环：`keygen` → `sign`（2699 文件包）→ `verify` 验签通过 → `attest` 完整性显示 `signatureValid: true`。

## [0.8.0] - 2026-12-04

v0.8 可控同步落地：`sync pull/push/status` + selective + 加密 `.env` 通道 + 快照回滚。21 个测试文件、120 项测试。

### Added
- **`sync` 命令（v0.8, P0）**：`sync push` / `sync pull` / `sync status`，目标为显式传入的本地目录或 `.zip`（内网 Git clone 到本地后按普通目录处理，CLI 不内置 git 调用）。bundle 直接复用 `export --from-scan` 的安装包格式，pull 复用安装引擎（越界校验 / 锁 / 原子写 / 幂等），密钥与运行态沿用 scan/export 的强制隔离。
- **dry-run 默认 + 冲突显式处理**：默认只预览，`--apply` 才写入；冲突项跳过并逐条列出，`--overwrite` 覆盖，`--backup` 覆盖前备份（push 为整个目标留一份 `.backup-<时间戳>`，pull 走快照）。目标端多余旧文件标记 `STALE` 保留，不擅自删除。
- **可控同步 `--mode full|selective`**：`--include` / `--exclude` 支持裸 agent 名、`[agent:]类别`（mcp/skills/agents/plugins/hooks/memory/settings）与路径 glob；规则可存入 `./sync.yaml`（或 `--config` 指定），CLI flag 优先。
- **加密 `.env` 通道 `--with-env`**：`.env` 以 AES-256-GCM + scrypt 加密为 `.env.agentdock.enc` 随 bundle 同步；口令来自交互输入（不回显）或 `AGENTDOCK_SYNC_PASSPHRASE`，不写文件、不打印；pull 解密后以 `0600` 原子写入，旧 `.env` 纳入快照。
- **快照回滚 `sync --undo`**：每次 `pull --apply` 在 `~/.agentdock/sync-backups/<时间戳>/` 保存 pre-image 与 post-hash；undo 仅还原「当前内容仍与同步写入时一致」的条目，同步后被用户修改的文件跳过；成功回滚后消费该快照。
- **`status` 差异视图**：本机扫描结果与远端 bundle 按 `agent:类别:id` 对比，输出仅本机有 / 仅远端有，以及「若现在 pull」的 create/merge/unchanged/drift 统计；支持 `--json`。
- 新工具模块：`src/utils/zip.ts`（无依赖 zip 读写，store 写入 / store+deflate 读取，zip-slip 防护）、`src/core/sync-env.ts`（加密通道）；`installPackage` 新增 `conflictPolicy: 'fail'|'skip'`（默认 `'fail'`，install 行为不变）。
- 测试：`test/sync.test.ts`（10 项端到端）、`test/zip.test.ts`、`test/sync-env.test.ts`、`test/sensitive.test.ts`，全套 21 个文件 120 项通过。
- `--help` / `-h` and `--version` / `-v` now work and exit 0. Previously they fell through to the usage error path with exit code 1, while the README already documented `npx agentdock-cli --help`.

### Fixed
- **`sync pull --with-env` 改为安装前解密**：口令错误时在写任何文件之前失败，不再留下「环境已装、`.env` 未还原」的半完成状态；bundle 缺少 `.env.agentdock.enc` 时也给出明确错误。
- `sync` 目标不是 bundle 时返回 `SYNC_BUNDLE_INVALID`（缺少 `manifest.resolved.json`），而不是底层文件读取错误。
- 自由文本 Bearer 检测（真实机 sync 验证发现）：忽略 `bearer token` / `bearer tokens` 等文档短语（凭据长度需 ≥ 8）；按原文大小写返回匹配，修复小写 `bearer` 无法被 `maskSecretsInText` 打码、导致 doctor 误报包内泄露的问题。
- Export no longer aborts when a symlink is broken, cyclic or unreadable; the link is skipped instead of failing the whole export.
- Symlink export tests now skip gracefully on environments that cannot create a usable directory link.

## [0.7.1] - 2026-12-03

Release-infrastructure patch: publishes via npm Trusted Publishing (OIDC). No runtime changes.

### Added
- `.github/workflows/publish.yml`: publishes on `v*` tags through GitHub Actions OIDC (`npm publish --provenance`), with a tag/version consistency check. No long-lived npm token required.

### Security
- Releases now use npm Trusted Publishing, so published tarballs carry provenance attestations and the repository no longer needs a stored publish token.

## [0.7.0] - 2026-12-02

Diagnosis-first release: the new `report` command turns `doctor` checks into a Chinese, shareable health report. 97 tests.

### Added
- **`report` command** (v0.7, P0): generates a self-contained Chinese HTML report (`agentdock-report.html`) plus a machine-readable JSON (`agentdock-report.json`) from the same checks as `doctor`. Includes a 0–100 health score (fail −20 / warn −8, clamped) with an A/B/C/D grade, a per-assistant inventory (MCP / Skill / Agent / Plugin / Hook / Memory / Settings), check cards with remediation, and a sanitized share card that contains only score + counts (no paths, variable names, or config content).
- **`--profile xinchuang`**: adds heuristic localization checks — OS/arch/runtime, machine-specific absolute paths, `npx`/`uvx`/`docker` runtime pull commands, and external `http(s)` endpoints. Every result is labeled “需人工确认” and the report explicitly does not claim “已适配”.
- **`report` command modes**: live (`--agent` / `--root`), scan artifact (`--from-scan`), and install package (`--package`); `--json` uses the standard envelope; exit codes follow `doctor` (0/1/2).
- New error code `REPORT_FAILED`.
- Test coverage for `report` (5 tests in `test/report.test.ts`): live report + files, xinchuang heuristics, scan inventory, JSON envelope, and score/grade boundaries. Suite now at 97 tests.

### Changed
- README repositioned to **诊断 · 迁移 · 交付**, with `report` added to the 30-second quickstart and command cheat-sheet.
- `package.json` description/keywords now cover diagnostics/report/audit/air-gapped.
- `cli` usage strings include `report`.

### Security
- **npm audit: 15 → 0 vulnerabilities.** Upgraded `ajv` 8.20.0, `smol-toml` 1.9.1, `vitest` 4.1.12, `tsx` 4.23.15 and `@types/node`; replaced `minimatch` with `picomatch` 4.0.7 (same `**` glob semantics, no known advisories).
- Regenerated `package-lock.json` from a clean tree and verified `npm ci`. Note: npm 11.5.2 has an arborist bug (`edgesOut`) while resolving vitest 4's optional browser peers, so a from-scratch reinstall may need `--legacy-peer-deps`; the committed lockfile installs normally with `npm ci`.

## [0.6.0] - 2026-07-15

P2 enhancement backlog: `diff`, `config`, `uninstall`, Codex coverage parity, and i18n. 92 tests.

### Added
- **`diff` command + `install --dry-run`** (P2): a read-only preview of what `install` would do against a target — `CREATE` / `OVERWRITE` / `MERGE` / `SKIP` / `CONFLICT` for dry-run, `NEW` / `CHANGED` / `MERGE` / `SAME` / `CONFLICT` for diff. Both share one `planInstall()` code path with the real installer, so the preview can never drift from actual behavior. Neither writes to disk.
- **`config` command** (P2): persistent AgentDock defaults in `~/.agentdock/config.json` (override via `AGENTDOCK_CONFIG`). Keys: `agent` (`claude`/`codex`/`all`), `out`, `env`, and now `lang` (`en`/`zh-CN`). `scan` honors `agent`/`out`; `export`/`install` honor `env`.
- **`uninstall` command** (P2): reverses an install with no install-time bookkeeping — the package itself is the source of truth. Files/dirs are removed only when still byte-identical to the package (safe); merge entries are reversed key-by-key so user edits survive; modified files are skipped unless `--force`. `--dry-run` previews.
- **Codex coverage parity** (P2 #4): Codex `config.toml` is now installed as a `merge: true` entry scoped to `mcp_servers`, so installing onto a machine that already has a `config.toml` **keeps its `model`/`provider`** and only adds the package's MCP servers — matching the Claude `.claude.json` (scoped to `mcpServers`) behavior. The installer/uninstall merge is now format-aware (TOML ↔ JSON). `uninstall` reverses only the contributed `mcp_servers`.
- **i18n** (P2 #5): human-readable CLI output is localized to `en` (default) and `zh-CN`, selected via the `AGENTDOCK_LANG` env var or `config set lang`. `--json` output is never localized (machines read keys).

### Fixed
- Codex target `config.toml` is no longer overwritten/clobbered on install (was a parity gap vs Claude).

## [0.5.0] - 2026-07-14

### Security
- **P0 — Free-text secret masking at export** (`scan`/`export --from-scan`): secrets leaked inside free-text files (skills, agents, memory, hooks `.md`) are now detected and replaced with stable `{{AGENTDOCK_<AGENT>_FREETEXT_<HASH>}}` placeholders, folded into the package `.env.example` + resolved manifest, and re-injectable via `--env`. Previously these were copied verbatim into the package, contradicting the "security non-negotiable" principle. Detection uses the same `findSecretLeaks` regex family as the JSON/object path masking.

### Fixed
- **P0 — Deep-merge install for `.claude.json`**: installing into a target that already has a `.claude.json` no longer rejects (conflict) or overwrites (data loss). Aggregated MCP servers are now emitted as `merge: true` sources; the installer deep-merges package entries into the existing file, preserving other top-level keys (e.g. `theme`) and pre-existing `mcpServers`, while adding the package's servers. Source entry wins on key collision.

### CI
- **P1 — Windows CI matrix**: `build-and-test` now runs on both `ubuntu-latest` and `windows-latest`, catching Windows-specific path/IO regressions instead of only Linux.

## [0.4.3] - 2026-07-13

### Changed
- **`doctor` is now actionable** — every warn/fail check carries a `remediation` field with a concrete fix (e.g. how to replace a plaintext token with a `{{AGENTDOCK_*}}` placeholder, how to rebuild a missing `.env.example`, what to do about run-state files leaking into artifacts).
- **Quantized exit codes** for `doctor`: `0` = all pass, `1` = warnings only (migratable but risky), `2` = failures present. Previously binary `0`/`1`. Lets CI distinguish "degraded" from "broken".
- `doctor` text and Markdown (`doctor-report.md`) output now render the remediation under each non-pass check; `--json` includes it in the report.
- README command cheat-sheet documents the exit-code semantics.

## [0.4.2] - 2026-07-13

### Docs
- README rewritten for end-users: value proposition, 30s quickstart (using the installed `agentdock` command, not dev mode), a full old-machine → new-machine example, command cheat-sheet, and a concise security promise.
- New **Real example** section in README using the actual Windows verification run data (9 MCP / 95 Skill / 4 Agent / 2 Plugin / 5 Hook + Codex config, 7 secrets isolated, real masked-token before/after snippet, restored file tree).
- PRD: v0.4 marked done.

> Docs-only release — no code changes. Bumps the published npm README in sync with the repository.

## [0.4.1] - 2026-07-13

### Removed
- `init` command (generic manifest scaffolding) — the AI migration flow uses `scan` to produce manifests, so `init` is no longer needed.
- `upgrade` command (v1→v2 manifest upgrade) — superseded by the `export --from-scan` bridge, which flattens the v3 scan manifest into the v2 package format.
- Generic packager demo assets: `examples/agentdock.example.yml`, `templates/.env.example`, and the broken root `agentdock.yml`.
- Orphaned types/constants: `src/types/upgrade-report.ts`, `src/constants/upgrade-warning-codes.ts`, and the `MANIFEST_ALREADY_EXISTS` / `UNSUPPORTED_MANIFEST_VERSION` error codes.
- Suite reduced to 53 tests (the 14 `init`/`upgrade` tests were removed).

### Docs
- README, PRD, `docs/manifest.md`, `docs/release.md`, `docs/scan-design.md` no longer reference `init`/`upgrade`; product scope is now strictly the AI assistant migration flow (`scan` / `export` / `install` / `doctor` / `list` / `validate`).

> This release brings the published npm package in sync with the simplified codebase (the `0.4.0` tarball still contained the removed `init`/`upgrade` commands).

## [0.4.0] - 2026-07-12

### Release
- Published to npm as **`agentdock-cli`** (bin: `agentdock`), requires Node.js >= 18.
- Build emits `dist/`; the CLI entry carries a `#!/usr/bin/env node` shebang and runtime JSON assets (`schemas/agentdock.schema.json`, `package.json`) are copied into `dist` so the published binary runs without the source tree.
- `files` whitelist (`dist`, `README.md`, `LICENSE`) keeps `node_modules`/tests out of the tarball; `prepublishOnly` rebuilds `dist` before publish.

### Added
- `export --from-scan <scan>/agentdock.scan.yml`: build an installable package from a v3 scan manifest, closing the `scan → install` loop. The engine-layer `install` consumes the package unchanged.
- `--env <file>` flag for `export --from-scan`: re-inject real secret values (keyed by `{{AGENTDOCK_<AGENT>_<KEY>}}` placeholders) into the package at export time. Defaults to masked placeholders when omitted.
- MCP servers in a scan package are aggregated into a single `.claude.json` (mcpServers only) for restore onto a fresh/target machine.
- `doctor` command: environment health check for AI assistant configs. Three modes — live (`--agent claude [--root]`), scan-artifact audit (`--from-scan <yml>`), and install-package audit (`--package <dir>`). Reuses `scan`'s scanner and `sensitive` detection. Checks config validity, migratability inventory, secret-leak risk (flags real tokens in free-text files that `scan` copies verbatim), run-state isolation, and placeholder/`.env.example` consistency. Writes `doctor-report.md` with `--out`; machine-readable via `--json`; non-zero exit on findings.
- Error code `DOCTOR_FAILED` for doctor runtime failures.
- Unit coverage for `doctor` (5 tests in `test/doctor.test.ts`): live healthy, live free-text leak (reverse), scan run-state contamination (reverse), valid scan artifact, package token leak (reverse), bringing the suite to 53 tests.
- `scan --agent codex` is now implemented: parses `~/.codex/config.toml` (TOML) and captures the whole config as a `settings` entry plus `AGENTS.md` as memory. Secrets in `mcp_servers`/`provider` env maps are isolated into `{{AGENTDOCK_CODEX_<KEY>}}` placeholders. Run-state artifacts (`auth.json` / `logs.sqlite` / `history.sqlite` / `cache` / `projects` / `goals` / `todos` / `sessions`) are never scanned or exported.
- The scan→package bridge is now Codex-aware: it derives the home root from the `.codex` segment and masks TOML `settings` entries at the object level (re-emitting valid TOML), so `export --from-scan` produces a restorable Codex package with secrets masked.
- `doctor --agent codex` live mode inspects a Codex environment (TOML validity, migratability, secret-leak risk, run-state isolation).
- Added `smol-toml` dependency for TOML parsing/serialization.
- Unit coverage for Codex (5 tests in `test/codex-scanner.test.ts`): config.toml capture, secret isolation with `AGENTDOCK_CODEX_*` keys, run-state skip (reverse), mcp_servers enumeration, and the full `scan → export --from-scan → install` loop with `--env` re-injection. Suite now at 58 tests.
- `list` command: pure-presentation inventory of what a scan captured (or a package contains). Reads the same v3 manifest that `export --from-scan` and `install` consume. Groups captured definitions by assistant (Claude Code / Codex) — MCP / Skill / Agent / Plugin / Hook / Memory / Settings — with names and counts, plus isolated-secret summary. `--agent codex` filters to one assistant; `--from-scan <yml>` and `--package <dir>` are the two sources (`--package` additionally shows the `meta/install-plan.json` file→target mappings); `--out <dir>` writes `list-report.md`; `--json` emits the unified machine-readable protocol.
- Error code `LIST_FAILED` for list runtime failures.
- Unit coverage for `list` (7 tests in `test/list.test.ts`): multi-agent inventory with names and secret count, `--agent codex` filter, `list-report.md` generation, missing-source error, package inventory with install plan, and `runListCommand` text/JSON output. Suite now at 67 tests.

### Fixed
- Removed fragile string-level placeholder surgery in the scan→package bridge; secret masking and re-injection now happen at the parsed-JSON object level via `maskSecretsInPlace(obj, basePath, agent, secretsEnv)`, so they can never desync.
- `export --from-scan` now degrades gracefully on a malformed `config.toml` / `settings.json`: it copies the file verbatim with a warning instead of crashing. `doctor` still flags any leaked token in the resulting package.
- `doctor` no longer false-positives on the deliberately-masked secret `sample` values in a scan artifact / install package: `findSecretLeaks` skips tokens containing `*` (mask output) or `{{` (placeholder), while still catching real, unmasked tokens in live mode.

## [0.1.2] - 2026-04-09

### Added
- Added symlink-aware export behavior with manifest option `options.followSymlinks` (default `true`).
- Added export test coverage for symlink follow and skip modes.

### Changed
- `export` now follows linked directories/files by default to improve Windows compatibility for skill/plugin directories.
- When `options.followSymlinks: false`, export skips symlink entries instead of attempting to dereference them.

### Docs
- Updated manifest/README/example to document `followSymlinks` behavior.

## [0.1.1] - 2026-04-09

### Added
- Added `--verbose` for `upgrade` text mode to print full diff only when explicitly requested.
- Added release draft commit grouping script: `npm run release:commits`.
- Added `docs/releases/0.1.1-draft.md` auto-update marker block (`commits:auto:start/end`).

### Changed
- Unified `init` and `upgrade` JSON output into the same versioned envelope used by other commands.
- Moved upgrade-specific JSON payload (`diff`, `summary`, versions, warnings) into `data`.
- Standardized `upgrade` non-JSON output to summary-first format for stable human-readable consumption.

### Docs
- Added `docs/release.md` release workflow and commit-group script usage.
- Added `CHANGELOG.md` and linked release assets from `README.md`.
- Updated manifest and README docs for JSON protocol, structured errors, and `upgrade --verbose`.

### Notes
- Compatibility:
  - Manifest schema impact: none.
  - JSON protocol impact: backward compatible for `schemaVersion: 1`; upgrade-specific fields now consistently nested under `data`.

## [0.1.0] - 2026-04-09

### Added
- Initial CLI command set: `init`, `validate`, `export`, `install`, `upgrade`.
- Manifest v2 support with `sources[*].destination`.
- Backward-compatible v1 manifest loading and validation.
- Upgrade pipeline from v1 to v2 with:
  - `--dry-run`
  - `--json`
  - `--write <path>`
  - `--backup`
  - `--force`
- Structured upgrade warnings with stable warning codes.
- Versioned JSON protocol (`schemaVersion: 1`) with audit fields (`generatedAt`, `toolVersion`).
- Unified JSON envelope for all commands: `schemaVersion`, `generatedAt`, `toolVersion`, `command`, `success`, `data`, `errors`.
- Stable error code constants for machine-readable consumers.
- End-to-end workflow tests and GitHub Actions CI (`build + test`).

### Changed
- `upgrade` text output is now summary-first by default.
- `upgrade` diff output is now opt-in via `--verbose`.
