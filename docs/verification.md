# 路径验证与 CI 探针

本文说明 AgentDock 如何验证各 AI 编程工具的配置文件路径，以及为什么不采用“逐款本地安装”的方式。

## 目标

注册表（`src/agents/registry.ts`）和语义层（`src/agents/semantic.ts`）声明了 37 款工具的路径。路径错了，`snapshot` / `scan` / `install` 都会静默失效。验证的目标是：

1. 不把推测路径当成“已验证支持”；
2. 不在开发者的真实主目录里安装、写入或留下测试数据；
3. 用可重复的方式证明“工具确实会写到我们声明的路径”。

## 三档可信度

`agentdock agents` 会为每个工具显示一档，JSON 输出字段为 `verification`：

| 级别 | 含义 | 升级条件 |
|---|---|---|
| `confirmed` | 官方文档 + 本机或 CI 真实安装验证过 | 探针通过，或本机实际扫描到该工具的配置 |
| `documented` | 按官方文档实现，尚未在真实安装上复验 | 有官方文档来源 |
| `experimental` | 路径仍为推断 | 无可靠来源 |

可信度定义在 `src/agents/registry.ts` 的 `AgentVerification`，由 `agentVerification()` 推导；工具可以通过 `verification` 和 `docs` 字段显式声明。

原则：**没有证据就不升级**。宁可标 `experimental`，也不为了覆盖率宣称支持。

## 为什么不逐款本地安装

- 多数 GUI / IDE 工具没有稳定的无人值守写配置方式；VS Code 可通过首次启动创建用户目录，GitHub Copilot CLI 则提供 `mcp add`。
- 在本机安装会污染真实 `~/.xxx`，与 AgentDock “不写真实用户配置”的约束冲突。
- 37 款 × 3 平台的安装、登录、清理成本远高于收益。

因此采用两层策略：

1. **CI 临时探针**：只覆盖有安全、非交互命令的 CLI；
2. **静态审计**：其余工具核对官方文档 / 源码，按证据标注 `documented` 或 `experimental`。

## CI 探针工作方式

工作流：`.github/workflows/ci.yml` 的 `path-probe` job。

- 矩阵：`ubuntu-latest`、`macos-latest`、`windows-latest`
- Node.js：22（Pi 要求 22.19+）
- 全局安装固定版本：
  - `@earendil-works/pi-coding-agent@1.8.0`
  - `@google/gemini-cli@0.72.0`
  - `@openai/codex@0.174.0`
  - `@qwen-code/qwen-code@0.29.4`
  - `opencode-ai@1.19.6`
  - `droid@1.26.0`（仅 `ubuntu`，见下方说明）
- 每个探针使用 `$RUNNER_TEMP` 下的独立目录，runner 结束后销毁。

| 工具 | 隔离变量 | 探针命令 | 断言 |
|---|---|---|---|
| Pi | `HOME`、`USERPROFILE` | `pi mcp add probe -- echo hi` | `~/.pi/agent/mcp.json` 存在且包含 `probe` |
| Gemini CLI | `HOME`、`USERPROFILE` | `gemini mcp add -s user probe echo hi` | `~/.gemini/settings.json` 存在且包含 `probe` |
| Codex | `CODEX_HOME` | `codex mcp add probe -- echo hi` | `$CODEX_HOME/config.toml` 存在且包含 `probe` |
| Qwen Code | `HOME`、`USERPROFILE` | `qwen mcp add --scope user probe echo hi` | `~/.qwen/settings.json` 存在且包含 `probe` |
| OpenCode | `HOME`、`USERPROFILE`、`XDG_CONFIG_HOME` | `opencode mcp add probe -- echo hi` | `$XDG_CONFIG_HOME/opencode/opencode.jsonc` 存在且包含 `probe` |
| Factory Droid（仅 ubuntu） | `HOME`、`USERPROFILE` | `droid mcp add probe "echo hi"` | `~/.factory/mcp.json` 存在且包含 `probe` |

> droid 的平台二进制约 368 MB。用户级路径在三个平台一致，探针只在 ubuntu 跑一次；Windows 已用临时 HOME 本机实测，macOS 与 Linux 同为 POSIX 主目录。ubuntu 的 npm 缓存使用 `actions/cache` 按固定版本缓存，后续运行不再重复下载。

> OpenCode 1.19.6 实测：`mcp add` 默认写入全局配置目录（`~/.config/opencode/opencode.jsonc`），与官方文档描述的“项目级默认”不一致；以实测为准。

### GUI path probe（macOS）

独立工作流：`.github/workflows/gui-path-probe.yml`，只在 `workflow_dispatch`、每周定时或注册表 / 路径代码变更时运行，避免每次 push 都安装 GUI 应用。

| 工具 | 步骤 | 断言 |
|---|---|---|
| VS Code | `brew install --cask visual-studio-code`，`code --list-extensions` 初始化默认用户目录 | `~/Library/Application Support/Code/User` 存在 |
| GitHub Copilot CLI | `npm install -g @github/copilot@1.0.121`，隔离 `HOME` 后执行 `copilot mcp add probe -- echo hi` | `~/.copilot/mcp-config.json` 存在且包含 `probe` |

VS Code 的 CLI 会初始化默认 user-data 目录，不需要启动 GUI；Cursor / TRAE 等纯 GUI 工具仍没有稳定的无人值守方式，保持文档级验证。

### 为什么 Continue 没有探针

Continue CLI（`cn`）只提供 `chat` / `checks` / `ls` / `review` / `serve`，没有 `mcp add` 或写配置的命令；它只读取 `~/.continue/config.yaml`。没有可断言的“写入路径”行为，强行加探针只会制造虚假覆盖，因此 Continue 保持 `documented`。

### omp 的探针方式

omp 没有 `omp mcp add` 子命令，用户级 MCP 只能通过 TUI 的 `/mcp add` 写入；但 RPC 模式会执行同一个 builtin handler，因此可以非交互验证：

1. 用预编译二进制启动 `omp --mode rpc --model openai/gpt-5.1`（占位 `OPENAI_API_KEY` 即可，本地 slash 命令不会发模型请求）；
2. 向 stdin 写入 `{"id":"probe-1","type":"prompt","message":"/mcp add probe --scope user -- echo hi"}`；
3. 收到 `Added MCP server "probe" (user).` 后断言 `~/.omp/agent/mcp.json` 包含 `probe`。

该探针已在 Windows 临时 HOME 实测通过；omp 的平台二进制约 321 MB（且 Windows 上会向真实 `%USERPROFILE%\.omp\natives` 解压原生模块），因此不加入 CI，避免每个平台重复下载与污染。Linux/macOS 如需复验，在隔离 `HOME` 下执行同一 RPC 流程即可。

### 为什么 Codex 用 `CODEX_HOME`

Codex 在 Windows 上不读取 `HOME` / `USERPROFILE` 环境变量，而是通过系统 API 定位真实主目录。只改 `HOME` 会写进真实 `~/.codex/config.toml`。因此 Codex 探针必须使用 `CODEX_HOME` 指向临时目录。

> 不要在本机用真实 HOME 运行 Codex 探针。若误写，执行 `codex mcp remove probe` 清理并检查 `~/.codex/config.toml`。

## 新增一个探针

1. 确认工具提供非交互的“写配置”命令，例如 `mcp add`；
2. 确认它有可隔离的目录环境变量（`HOME`、`XDG_CONFIG_HOME`、`CODEX_HOME` 等）；
3. 在 `path-probe` 中追加一个 step，遵循下面的结构：

```yaml
      - name: Probe <tool> user-level MCP path
        shell: bash
        run: |
          set -euo pipefail
          probe_home="$RUNNER_TEMP/<tool>-home"
          mkdir -p "$probe_home"
          export HOME="$probe_home"
          export USERPROFILE="$probe_home"
          <tool> mcp add probe -- echo hi
          test -f "$probe_home/<declared-path>"
          grep -q '"probe"' "$probe_home/<declared-path>"
```

4. 同时断言文件路径和写入内容，避免“文件存在但写到了别处”；
5. 在 `src/agents/registry.ts` 里把该工具的 `verification` 升级为 `confirmed`，并补 `docs` 链接；
6. 更新本文的探针表格与 README 的 confirmed 列表。

## 静态审计

对没有安全探针的工具：

1. 以官方文档 / 开源仓库为准，记录来源；
2. 路径存在平台差异时，补 `process.platform` 分支与 `test/paths.test.ts` 断言；
3. 只能推测时保持 `experimental`，并在 `note` 中写清限制；
4. 用户提供真实机器证据后，再升级为 `confirmed`。

跨平台目录约定由 `test/paths.test.ts` 锁定，随现有三平台 CI 一起运行；它验证的是路径生成逻辑，不等同于真实安装。

## 来源审计

`confirmed` 工具必须同时具备“真实验证”和官方来源链接（由 `test/registry.test.ts` 强制）。当前已登记：

| 工具 | 级别 | 来源 |
|---|---|---|
| Claude Code | confirmed | https://docs.claude.com/en/docs/claude-code/settings |
| OpenAI Codex | confirmed | https://github.com/openai/codex |
| Gemini CLI | confirmed | https://geminicli.com/docs/get-started/configuration/ |
| Grok Build（Cursor） | confirmed | https://cursor.com/docs/context/mcp |
| TRAE | confirmed | https://docs.trae.ai/ide/add-mcp-servers |
| GitHub Copilot | confirmed | https://docs.github.com/en/copilot/customizing-copilot/extending-copilot-chat-with-mcp |
| Continue | confirmed | https://docs.continue.dev/customize/deep-dives/mcp |
| CodeBuddy | confirmed | https://www.codebuddy.ai/docs/zh/ide/User-guide/MCP |
| WorkBuddy | confirmed | https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide |
| Pi | confirmed | https://docs.pi.dev/latest/configuration |
| Qwen Code | confirmed | https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/ |
| OpenCode | confirmed | https://opencode.ai/docs/mcp-servers/ |
| Factory Droid | confirmed | https://docs.factory.com/harness/mcp |
| omp（oh-my-pi） | confirmed | https://github.com/can1357/oh-my-pi/blob/main/docs/mcp-config.md |

其余 `documented` 工具的官方来源：

| 工具 | 来源 |
|---|---|
| Antigravity | https://antigravity.google/docs |
| Qoder | https://docs.qoder.com/ |
| Cline | https://docs.cline.bot/ |
| Windsurf | https://docs.windsurf.com/ |
| Roo Code | https://docs.roocode.com/ |
| Kilo Code | https://kilocode.ai/docs |
| Goose | https://block.github.io/goose/ |
| Kiro | https://kiro.dev/docs/ |
| Aider | https://aider.chat/docs/ |
| Zed | https://zed.dev/docs |
| Crush | https://github.com/charmbracelet/crush |
| Claude Desktop | https://modelcontextprotocol.io/docs/develop/connect-local-servers |
| LM Studio | https://lmstudio.ai/docs/ |
| Kimi Code CLI | https://www.kimi.com/code/docs/ |
| iFlow CLI | https://platform.iflow.cn/cli/configuration/settings |
| Junie | https://www.jetbrains.com/help/junie/ |
| Amazon Q | https://docs.aws.amazon.com/amazonq/ |
| Amp | https://ampcode.com/manual |
| Warp | https://docs.warp.dev/ |
| Comate | https://comate.baidu.com/ |
| gptme | https://gptme.org/docs/ |
| Void | https://github.com/voideditor/void |
| PearAI | https://github.com/trypear/pearai-app |
| DeepSeek Harness | https://www.npmjs.com/package/@ai-thinker/deepseek-harness-cli |

`documented` 只代表“有官方来源”，不代表真实安装已验证；升级为 `confirmed` 仍需本机扫描或 CI 探针。

补充来源时：

1. 在 `src/agents/registry.ts` 对应适配器上添加 `docs`；
2. 如路径有变化，同步 `configFiles()` 与 `src/agents/semantic.ts`；
3. 跑 `npx vitest run test/registry.test.ts test/semantic-migration.test.ts test/paths.test.ts`。

## Pi 迁移边界

纳入迁移：

- `~/.pi/agent/mcp.json`、`settings.json`、`models.json`
- `AGENTS.md`、`CLAUDE.md`、`SYSTEM.md`、`APPEND_SYSTEM.md`
- `skills/`、`prompts/`

明确不迁移：

- `auth.json`：凭据，绝不进入包。
- `sessions/`、日志、缓存：运行态数据。
- `keybindings.json`：本机 UI 偏好，跨机迁移价值低且可能冲突。
- `themes/`、`extensions/`：UI 资源与可执行扩展，按“代码/插件”另行管理，不走配置迁移。

## 当前覆盖

- `confirmed`：Claude Code、Codex、Gemini CLI、Qwen Code、OpenCode、Grok Build、TRAE、Copilot、Continue、CodeBuddy、WorkBuddy、Pi
- CI 真实安装探针：Pi、Gemini CLI、Codex、Qwen Code（三平台）
- 其余工具：`documented` 或 `experimental`

## 验证命令

```bash
# 查看本机识别结果与可信度
agentdock agents

# 仅跑路径相关测试
npx vitest run test/paths.test.ts test/registry.test.ts

# 本地查看 CI 探针结论（需已登录 gh）
gh run list --workflow CI --limit 1
```

CI 的 `path-probe` 失败时，先看日志里是“安装失败”还是“路径断言失败”：

- 安装失败：检查 npm 版本是否被撤包、Node 版本是否满足；
- 路径断言失败：先核对工具最新文档，确认是工具改了路径，还是探针命令变了，再决定改注册表还是改探针。
