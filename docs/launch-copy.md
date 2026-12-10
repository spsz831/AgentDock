# AgentDock 多平台发布文案

> 用途：首发与二次分发。所有文案均以 v1.9.7 为准；发布前把 `[你的仓库链接]` 等占位替换为真实链接。
> 统一入口：<https://github.com/spsz831/AgentDock> · <https://www.npmjs.com/package/agentdock-cli>

## 一句话定位

> 把你的 AI 编码环境（Claude Code / Codex / Gemini CLI / TRAE / Cursor 等 22 款工具），安全搬到任何机器——密钥永不落盘。

## 核心卖点（各平台复用）

1. 理解配置语义：MCP、Skill、Agent、Plugin、Hook、记忆，按工具规则合并，而不是无脑拷文件。
2. 密钥自动隔离：token 替换为 `{{占位符}}`，真实值只进 `.env.example`；`auth.json`、缓存、日志连读都不读。
3. 可验证交付：`agentdock.lock.json` 逐文件 SHA-256 + 聚合哈希，`verify` 发现篡改即失败。
4. 离线可用：全流程不依赖云端，适合内网、信创与团队交付。

---

## X（中文，单帖）

换台机器，几周调好的 AI 编码环境就归零？

AgentDock 用一条命令搬走 22 款工具的 MCP / Skill / Agent / Hook / 记忆：
- token 自动打码，真实密钥零落盘
- 包带 SHA-256 校验，新机 verify + install 即还原
- 开源 MIT，离线可用

github.com/spsz831/AgentDock

## X（中文，串推 3 条）

1/3
AI 编码环境迁移的痛点是：dotfiles 只搬文件，git 容易把 token 一起提交，rsync 全量复制无法审计。AgentDock 想做的是「懂配置的迁移」。

2/3
`scan` 会把 token 替换成 {{占位符}}，auth.json / cache / logs 直接跳过不读；`pack` 生成逐文件 SHA-256 的 lock；新机 `verify` 通过后再 `install`，密钥从你自己的 .env 回注。

3/3
支持 Claude Code、Codex、Gemini CLI、TRAE、Cursor、Cline、Windsurf、Copilot、OpenCode 等 22 款。先花 30 秒看体检报告：

`npx agentdock-cli report --agent all --out ./report`

github.com/spsz831/AgentDock

## 即刻

刚发了个小工具 AgentDock，解决我自己的一个真痛点：换电脑时，Claude Code 和 Codex 的 9 个 MCP、近百个 Skill、Agent、Hook 全要手工搬，还总担心把 auth.json 和 token 一起带走。

现在一条命令：scan → pack → verify → install。
- 密钥自动变占位符，真实值永远只在我的 .env 里
- 包有逐文件 SHA-256，交付前能证明没被改过
- 22 款工具，离线可用

先跑体检报告看现状：
`npx agentdock-cli report --agent all --out ./report`

开源 MIT，欢迎拍砖：github.com/spsz831/AgentDock

## V2EX（分享创造）

标题：AgentDock：一条命令迁移你的 AI 编码环境（22 款工具，密钥零外泄）

正文：

最近换机器，被 AI 编码环境的迁移折腾得够呛：Claude Code 的 settings.json 和 .claude.json 职责不同，MCP 定义散在多个文件，Skill/Agent/Hook 目录结构各异，Codex 还有自己的 config.toml。用 git 管又很容易把 auth.json 和真实 token 提交上去。

于是写了个 CLI：AgentDock。

它做的事：
- scan：按工具语义提取 MCP / Skill / Agent / Plugin / Hook / 记忆；token 自动打码，auth.json、cache、logs 不读
- pack：生成交付包 + agentdock.lock.json（逐文件 SHA-256 + 聚合哈希），可选 --zip
- verify：按 lock 校验缺失、改动、多余文件
- install：越界校验、原子写、幂等合并，支持 --dry-run

目前支持 22 款工具（Claude Code、Codex、Gemini CLI、TRAE、Cursor、Cline、Windsurf、Copilot、OpenCode 等），纯本地、离线可用。

30 秒体验（无需安装）：
npx agentdock-cli report --agent all --out ./report

仓库：github.com/spsz831/AgentDock
npm：agentdock-cli

想听听大家对「密钥隔离」和「包完整性校验」这两块的建议，也欢迎提适配需求。

## 掘金 / 知乎（长文）

标题：换机器不再重搭环境：AgentDock 如何安全迁移 22 款 AI 编码工具

提纲：
1. 问题：AI 编码环境为什么比 dotfiles 更难搬
2. 三个常见方案的坑：chezmoi、git、rsync
3. 设计取舍：语义化扫描、密钥占位符、SHA-256 完整性
4. 一次真实迁移记录（9 MCP / 95 Skill / 4 Agent / 2 Plugin / 5 Hook，7 个密钥）
5. 三分钟上手与命令速查
6. 边界与路线图：哪些不做，为什么

结尾 CTA：仓库链接 + `npx agentdock-cli report`。

## 小红书（图文 5 页）

封面：换电脑，AI 编程环境又要重搭？
P2：痛点——MCP/Skill/Agent 散落各处，token 混在配置里
P3：方案——一条命令 scan → pack → verify → install
P4：安全——密钥变占位符，auth.json 不读，包带 SHA-256
P5：体验——`npx agentdock-cli report`，开源 MIT，仓库名 AgentDock

正文：
换机器最崩溃的不是装软件，是几十个 MCP 和 Skill 要重新配。
AgentDock 把这件事变成一条命令，还顺手解决了「别把 token 传出去」。
支持 Claude Code、Codex、Cursor 等 22 款工具，先跑体检报告看看你的环境。

## English X

Your AI coding setup dies when you switch machines.

AgentDock migrates 22 AI coding tools (Claude Code, Codex, Gemini CLI, Cursor, Cline, Windsurf, Copilot, OpenCode...) in one command:
- secrets replaced with placeholders, never written to disk
- per-file SHA-256 lock + verify
- offline, MIT

github.com/spsz831/AgentDock

## Show HN

Title: Show HN: AgentDock – Move your AI coding environment between machines safely

Text:
I kept rebuilding my Claude Code / Codex setup on every new machine, and existing dotfiles tools don't understand these configs: MCP servers are spread across files, skills/agents have their own directories, and real tokens sit next to definitions.

AgentDock scans 22 AI coding tools, extracts MCP/skills/agents/hooks/memory, replaces secrets with placeholders (auth.json, caches and logs are never read), packs a portable bundle with a per-file SHA-256 lock, then verifies and restores it on the target machine.

Nothing is uploaded; it works offline. MIT licensed. Feedback welcome, especially on the secret-isolation model and package verification.

## Reddit（r/ClaudeAI）

Title: I built a CLI to migrate Claude Code / Codex environments without leaking tokens

Body:
Migrating my Claude Code setup always meant manually copying `.claude`, `.claude.json` and `.codex`, while carefully avoiding `auth.json` and any tokens embedded in `settings.env`.

AgentDock does it in four steps: scan → pack → verify → install. Secrets become `{{placeholders}}`, the bundle gets a per-file SHA-256 lock, and `verify` fails on missing or modified files. It also supports 21 other tools (Codex, Gemini CLI, Cursor, Cline, Windsurf, Copilot, OpenCode...).

Try the read-only health report first:
`npx agentdock-cli report --agent all --out ./report`

Repo: github.com/spsz831/AgentDock — happy to answer questions about the scanning rules or the security model.

---

## 发布节奏建议

| 时间 | 渠道 | 内容 |
|---|---|---|
| Day 1 上午 | X（中文串推）+ 即刻 | 单帖 + 3 条串推，配真实终端截图 |
| Day 1 下午 | V2EX 分享创造 | 完整介绍 + 30 秒体验命令 |
| Day 2 | 掘金 / 知乎 | 长文，讲设计取舍与真实迁移记录 |
| Day 3 | X（英文）+ Show HN + Reddit | 英文单帖与 Show HN，避开中文渠道同一时段 |
| 持续 | GitHub Discussions | 收集适配需求与迁移案例 |

## 发布注意事项

- 同一社群只发一次，先读版规；不要在多个群批量刷链接。
- 配图优先用真实终端输出或 HTML 报告截图，不要只用概念图。
- 所有对外文案避免出现真实 token、内网地址与个人信息。
- 每个渠道的评论尽量当天回复；把高频问题补进 README 与 FAQ。
- 观察指标：npm 周下载量、GitHub star/issue、`report` 试用反馈数量。
