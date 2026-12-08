# Plan: `agentdock fix` — 一条命令修复供应链警告（小白友好）

## Context

`doctor`/`report` 会报「MCP 使用 npx -y 拉取未固定版本的远程包并执行」的警告，但当前修复门槛很高：用户要自己查版本号、自己编辑 3 种不同格式的配置文件。普通用户（小白）做不到。目标：新增 `agentdock fix` 命令，一条命令自动查 npm/PyPI 最新版本并改写配置，默认预览、`--apply` 写入，写入前自动建快照可回滚。

## 设计

### 命令形态

```bash
agentdock fix                       # 预览全部工具的修复计划（不写入）
agentdock fix --agent claude        # 只看某个工具
agentdock fix --apply               # 写入（写入前自动创建快照）
agentdock fix --json                # 机器可读输出
```

与 `install` / `sync` 的 `--apply` 约定一致（用户已确认选「预览 + --apply」）。

### 核心流程（src/core/fix.ts 新建）

1. **收集**：复用 `src/core/supply-chain.ts` 的 `collectMcpDefs` + `inspectCommandTokens` 思路，但需要**结构化**结果（现有 finding 只有文本）。新建收集函数：按适配器 `configFiles()` 读取已存在的配置文件，`parseConfigObjectSafe` 解析，遍历 `mcpServers`/`mcp_servers` 定义，找出 `command` 为 npx/uvx 且 spec 未固定（`isPinnedSpec`）的条目，产出 `{ file, kind, agent, serverName, spec, type: 'npx'|'uvx' }[]`。
2. **查版本**：用 Node 18+ 全局 `fetch`（不新增依赖）：
   - npx → `https://registry.npmjs.org/<pkg>/latest` 取 `version`
   - uvx → `https://pypi.org/pypi/<pkg>/json` 取 `info.version`（uvx 固定格式是 `pkg==x.y.z`）
   - 网络失败 → 该项标记「无法获取版本，已跳过」，不阻塞其他项。
3. **应用**：对每个改动**优先做原文精确 token 替换**而不是反序列化-重序列化，避免破坏 JSONC 注释（如 `.copilot/config.json`、OpenCode `.jsonc`）和 TOML/YAML 格式：在原文中把 `"<spec>"`（带引号的完整 token）替换为 `"<spec>@<version>"`（uvx 为 `<spec>==<version>`），仅当替换次数与预期一致时执行；不一致时该项标记「需手工处理」并给出提示。这是纯文本操作，仍受该文件本身已有的读取路径约束。
4. **写入安全**：
   - 默认 dry-run，只打印计划；`--apply` 才写。
   - `--apply` 时先调用现有 `src/core/snapshot.ts` 的创建快照逻辑（等价 `agentdock snapshot --agent <id>`），回滚走现有 `restore`，不新建 undo 机制。
   - 写文件复用 `src/utils/fs.ts` 的原子写工具。

### 输出示例（小白友好）

```text
发现 3 处未固定版本（Claude）：
  ~\.claude.json  server-memory
    @modelcontextprotocol/server-memory → @modelcontextprotocol/server-memory@2.2.3
  ...
预览完成，未写入。执行 agentdock fix --apply 写入；写入前会自动创建快照，可用 agentdock restore 回滚。
```

apply 后附带 1 处联网失败时的「跳过」说明和下一步提示。

### 命令注册与文案

- `src/cli.ts`：`case 'fix'` → `runFixCommand(options)`；usage 文本加 `agentdock fix [--agent <id|all>] [--apply]`。
- `src/i18n/index.ts`：新增 `fix.*` 消息键（中英）。
- `src/core/doctor.ts`：supply-chain 的 remediation 文案追加一句「或直接运行 agentdock fix 自动固定版本」。
- `README.md`：在供应链警告相关章节加「一条命令修复」小节。
- `CHANGELOG.md`：Unreleased 记录。

### 测试（test/fix.test.ts 新建）

vitest 中 mock `global.fetch` 返回固定版本，不访问真实网络：
1. fixture 临时 home 写入未固定 `npx -y` 的 `.claude.json` / `config.toml` / 含注释的 JSONC 文件；
2. dry-run：不写文件、输出计划；
3. `--apply`：JSON/TOML 精确改写；JSONC 注释保留；uvx 得到 `pkg==x.y.z`；
4. fetch 失败 → 跳过并提示；
5. spec 在文件中出现多次但预期替换数不符 → 标记手工处理。

## 关键文件

- 新建：`src/commands/fix.ts`、`src/core/fix.ts`、`test/fix.test.ts`
- 修改：`src/cli.ts`（注册）、`src/i18n/index.ts`、`src/core/doctor.ts`（remediation 一句话）、`README.md`、`CHANGELOG.md`
- 复用：`src/core/supply-chain.ts`（isPinnedSpec/collectMcpDefs）、`src/agents/registry.ts`（configFiles）、`src/utils/config-format.ts`（parseConfigObjectSafe/kindFromPath）、`src/core/snapshot.ts`（apply 前快照）、`src/utils/fs.ts`（原子写）

## 验证

1. `npm test -- --run` 全量通过（新增 fix 测试）。
2. `npm run build` 后在本机预览：`node dist/src/cli.js fix`（不写入）→ 应列出 10 处（Claude 3 / Codex 5 / Pi 2）及 npm 最新版本。
3. 本机真实写入由用户自行决定：`agentdock fix --apply` 后复跑 `report`，供应链警告消失、分数 68→92；JSONC 文件注释保留。
4. 断网场景（可临时改 registry 域名测试）：跳过项有明确提示，命令不崩溃。
