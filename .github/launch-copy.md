# AgentDock 首发推广文案包

> 所有版本均基于真实实测数据（22 款工具适配、145 KB 包体积、密钥自动隔离为占位符、229 项测试），不虚构数字，不夸大效果。

---

## 配图建议（所有平台通用）

1. **首图（必配）**：运行 `npx agentdock-cli report --agent all --out ./report` 生成的 `agentdock-report.html` 截图（打码掉本机用户名后，展示健康评分 + 已检测工具 + 密钥隔离提示）。
2. **第二张（可选）**：终端里跑完 `scan` → `pack --zip` → `verify` → `install --dry-run` 的对比截图，或者把 `docs/index.html` 浏览器打开截首屏。

---

## 1. 即刻 / 朋友圈（短平快，重痛点 + 一条命令）

换电脑或者重装系统时，重配一遍 AI 编码环境是最折磨人的事：Claude Code 的 MCP、几十个 Skill、Codex 的 `config.toml`、Cursor/TRAE/Gemini CLI 的规则，散落在十几个目录里，还混着一堆 API Key——直接 `git push` 怕泄密，用 `chezmoi` 又得手写一堆模板。

我写了个纯本地开源 CLI 工具 **AgentDock**，专门干这一件事：
- 自动识别 Claude Code、Codex、Gemini CLI、TRAE、Cursor、Cline、Windsurf、Copilot、OpenCode 等 **22 款工具**
- 一条命令扫描并**自动把 token 隔离成占位符**（真实值留在你手里的 `.env`）
- 生成带逐文件 SHA-256 校验的离线交付包（支持 Ed25519 签名），新机器一条命令原样还原

不用安装，一条命令先给本机出份中文体检报告：
`npx agentdock-cli report --agent all --out ./report`

开源地址：https://github.com/spsz831/AgentDock

---

## 2. X / Twitter（中文版 · Thread 3 条）

**1/3**
换电脑或团队共享 AI 编码配置时，你是不是也遇到过：
- MCP、Skill、Hook、AGENTS.md 散在十几个路径
- token 和配置写在一起，不敢直接传
- 换台机器配置半天，还是漏掉几个插件

我开源了一个纯本地 CLI：**AgentDock**，用一条命令安全迁移 22 款 AI 编程工具的环境。

**2/3**
它和 chezmoi / 直接拷目录最大的区别：
- 语义级合并 MCP，而不是粗暴覆盖整文件
- 自动把 API Key 抽离成 `{{占位符}}`，`auth.json` 与缓存连读都不读
- 流式打包 + 逐文件 SHA-256 lock（可选 Ed25519 签名），内网离线也能验真
- 附带 `doctor` 健康体检、配置快照与一键回滚

**3/3**
零安装先给本机跑一份中文体检报告（纯本地、零遥测）：

```bash
npx agentdock-cli report --agent all --out ./report
```

完整迁移闭环：
```bash
npm i -g agentdock-cli
agentdock scan --agent all --root ~ --out ./scan-out
agentdock pack --from-scan ./scan-out/agentdock.scan.yml --out ./pkg --zip
agentdock install ./pkg ~
```

GitHub（MIT）：https://github.com/spsz831/AgentDock

---

## 3. X / Twitter（英文版 · Single Post）

Moving your AI coding setup (Claude Code, Codex, Gemini CLI, Cursor, Windsurf, Cline, Copilot, OpenCode — 22 tools) to a new machine usually means copying dotfiles by hand and hoping you don't leak an API key.

I built **AgentDock**, a local-first CLI that:
- Extracts MCP servers, skills, agents, hooks & memory semantically
- Strips tokens into `{{placeholders}}` + `.env.example` (never touches `auth.json` or caches)
- Packs an offline bundle with per-file SHA-256 lock (optional Ed25519 signature)
- Audits config health with `doctor` & `report`

Try a local health report with zero install:
`npx agentdock-cli report --agent all --out ./report`

MIT · https://github.com/spsz831/AgentDock

---

## 4. V2EX（发 `/go/share` 或 `/go/programmer`，克制、重原理与实现细节）

**标题**：[开源] AgentDock：安全迁移与体检你的 AI 编码环境（支持 Claude Code / Codex / Cursor / Gemini CLI 等 22 款工具，自动隔离密钥）

**正文**：

### 为什么要做这个

重装系统或换工作机时，迁移 AI 编程工具的配置比想象中麻烦：
1. 各家路径与格式不统一（`.claude.json`、`settings.json`、`config.toml`、各种 `AGENTS.md` / `skills/`）；
2. MCP 配置里通常直接写着 `API_KEY` / `TOKEN`，不能直接丢进 git 或网盘；
3. 同目录下混着 `auth.json`、SQLite 会话库和缓存，全量拷贝既大又不安全；
4. 目标机可能已经有部分 MCP，直接覆盖文件会把原有配置冲掉。

于是写了 **AgentDock**（Node.js >= 18，MIT 开源，纯本地运行、零遥测）。

### 核心机制

- **语义级采集与合并**：目前内置 22 款工具适配器（Claude Code、Codex、Gemini CLI、TRAE、Cursor、Cline、Windsurf、GitHub Copilot、OpenCode 等）。`install` 时按语义合并 MCP 定义，而不是整文件覆盖。
- **默认防泄密**：`scan` 阶段跳过运行态与登录态文件；自动识别配置中的敏感字段并替换为占位符，原值单独写入 `.env.example`；`doctor` 与 `attest` 会对交付包做二次防泄密复检。
- **离线可校验交付**：`pack --zip` 采用流式压缩（内存不随包体积增长），产出自带 `agentdock.lock.json`（逐文件 SHA-256 + 聚合哈希），还支持 `keygen` + `sign` 做 Ed25519 detached 签名，适合内网/离线机房交付。
- **体检与快照**：`report` 生成中文 HTML 体检报告；`snapshot` / `diff` / `recover` 提供本地配置快照与一键回滚。

### 30 秒试用（不改动本机任何文件）

```bash
# 生成一份本机 AI 编码环境健康报告
npx agentdock-cli report --agent all --out ./report
```

如果想走完整迁移演练，可以把目标目录指到一个临时文件夹 `./try-restore`：

```bash
npm install -g agentdock-cli
agentdock scan --agent all --root ~ --out ./scan-out
agentdock pack --from-scan ./scan-out/agentdock.scan.yml --out ./pkg --zip
agentdock verify ./pkg.zip
agentdock install --dry-run ./pkg ./try-restore
```

### 仓库与反馈

- GitHub：https://github.com/spsz831/AgentDock
- npm：`agentdock-cli`（当前 v1.9.7，包体积 ~145 KB）

欢迎提实际使用中遇到的路径差异或新工具适配需求。

---

## 5. 掘金 / 技术博客（偏实践教程结构）

**标题**：换电脑不再重配 AI 编程环境：我写了个支持 22 款工具的离线迁移与体检 CLI

**提纲与正文骨架**：
1. **痛点拆解**：对比 chezmoi、git 手动同步、直接拷目录三种常见做法在 AI 编码环境下的坑（附上对比表）。
2. **设计原则**：
   - 语义合并而非文件覆盖
   - 密钥与定义分离（默认占位符，显式 `--env` 才回注）
   - 运行态零接触 + 交付包哈希/签名校验
3. **实操演示**：
   - 第一步：`npx agentdock-cli report` 生成中文健康报告（贴报告截图）
   - 第二步：`scan` 提取资产与 `.env.example`
   - 第三步：`pack --zip` + `verify` 生成离线校验包
   - 第四步：`install --dry-run` 预览并还原到新机
4. **进阶用法**：团队基线对比（`doctor --baseline`）、配置快照与误改恢复（`snapshot` / `recover`）、供应链版本固定（`fix`）。
5. **结尾**：开源地址 + 欢迎在 Discussions 提交希望适配的工具路径。

---

## 6. Reddit (`r/ClaudeAI` / `r/ChatGPTCoding`) & Hacker News (`Show HN`)

**Show HN 标题**：
`Show HN: AgentDock – Migrate and audit AI coding tool configs across machines without leaking tokens`

**正文**：
```text
I built AgentDock (MIT, Node.js CLI) after getting tired of rebuilding my Claude Code + Codex setup across machines.

Copying ~/.claude or using generic dotfile managers has a few issues for AI coding tools:
- API keys live right inside MCP definitions (settings.json, .claude.json, config.toml)
- Runtime state (auth.json, SQLite session DBs, caches) sits next to declarative configs
- Overwriting a config file on the target machine wipes existing MCP entries

AgentDock handles this semantically across 22 tools (Claude Code, Codex, Gemini CLI, Cursor, Windsurf, Cline, Copilot, OpenCode, etc.):
- `scan` extracts MCP servers, skills, agents, hooks, and instructions while replacing secrets with {{placeholders}} + .env.example
- `pack --zip` streams a bundle with per-file SHA-256 lock (and optional Ed25519 signature)
- `verify` and `install` merge configs atomically with --dry-run support
- `doctor` and `report` audit duplicate MCPs, unpinned npx/uvx commands, and secret leaks

You can generate a local-only HTML health report without installing anything:

  npx agentdock-cli report --agent all --out ./report

Repo: [https://github.com/spsz831/AgentDock](https://github.com/spsz831/AgentDock)
```
