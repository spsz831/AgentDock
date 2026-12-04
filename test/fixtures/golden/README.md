# AgentDock golden 样本库（Phase C）

每个子目录是一个「模拟用户主目录」的真实感配置样本，配 `expectations.json` 声明 golden 期望。
由 `test/golden.test.ts` 驱动：对每个样本执行 `scan → export（打码/回注两轮）→ install → 还原一致`。

## 样本清单

| 样本 | 覆盖点 |
|------|--------|
| `claude-full` | Claude 全功能：settings、3 形态 MCP（stdio/npx/http）、skills、agents、plugins、hooks、memory |
| `claude-minimal` | 最小可安装：仅一个无密钥 MCP |
| `claude-secrets-heavy` | 5 个结构化密钥（含仅凭字段名识别的 `DB_PASSWORD`）+ 2 处自由文本泄露 |
| `codex-typical` | Codex 典型 `config.toml`：model + mcp_servers（env 令牌表）+ AGENTS.md |
| `codex-rich-toml` | 复杂 TOML：多 provider / profiles / projects / 多服务器嵌套 env |
| `mixed-full` | Claude + Codex 同机共存 |
| `claude-duplicate-keys` | 同一 agent 内 4 个 MCP 同 leaf 键：同值共享一键、异值 `_2` 消歧 |
| `mixed-duplicate-across-agents` | 跨助手同名 env 键：Claude 与 Codex 各多处 `GITHUB_TOKEN`，agent 前缀互不串台 |
| `claude-hooks-secrets` | hooks `.sh`/`.ps1` 脚本与 memory 自由文本令牌：`FREETEXT_<HASH>` 掩码 + 回注还原 |
| `empty-home` | 空环境边界：export 必须明确拒绝（SCAN_EXPORT_NO_ROOT） |

## 约定

- 所有令牌均为 `fix` 前缀的假值，仅用于触发检测/打码逻辑。
- 同名 leaf 键由占位符分配器消歧：同值共享同一占位符，异值追加 `_2`/`_3`
  （键名按 agent 前缀隔离，见 `src/scanners/sensitive.ts` 的 `allocateSecretKey`）。
- 自由文本（skills/agents/memory/hooks 等）中的令牌占位符 key 由内容 hash 生成，
  无法预先写死——golden 测试用 masked sample 动态反查（`secretValues` 可留空）。
- `.claude.json` 的 MCP 在包内被聚合为仅含 `mcpServers` 的 payload（已知限制），
  因此 expectations 用 `claudeJsonKeys` 声明还原对比时只比较这些顶层键。
