# 常见问题排查（Troubleshooting）

> 适用版本：v0.9+。错误码是稳定契约（见 [STABILITY](./STABILITY.md)），文案可能微调，判断请认码不认话。

## 排错三步法

绝大多数问题三步定位，按顺序执行：

```bash
# 1. 环境本身健康吗？（退出码：0 全过 / 1 仅警告 / 2 有失败）
agentdock doctor --agent all --root ~

# 2. 包完整吗？（缺失/改动会失败；--strict 时多余文件也算失败）
agentdock verify ./pkg.zip

# 3. 装到目标机会发生什么？（只预览，不落盘）
agentdock install --dry-run ./pkg ./target
```

`--dry-run` 输出每条目的动作：`CREATE`（新建）/ `MERGE`（合并）/ `OVERWRITE`（覆盖）/ `SKIP`（内容相同跳过）/ `CONFLICT`（冲突，默认不装）。先看 CONFLICT 再决定。

## 错误码对照

| 错误码（`--json` 的 `errors[].code`） | 含义 | 处理 |
|---|---|---|
| `INSTALL_CONFLICT` | 目标已有同名文件且内容不同，未加 `--overwrite` | 先 `--dry-run` 看清单；确认可覆盖再加 `--overwrite`，或手动处理冲突文件。**merge 型条目目标文件损坏时也判为冲突**（见下文） |
| `PATH_ESCAPE` | 包内声明的路径越出目标根目录（路径穿越防护） | 包可能被手工改动或损坏，不要安装来源不明的包 |
| `LOCK_TIMEOUT` | 目标目录被另一个 agentdock 进程持有锁（10 秒等待后放弃） | 等并发进程结束；确认无进程后在跑时，手动删除目标目录下残留的 `.agentdock.lock` |
| `PACKAGE_FORMAT_UNSUPPORTED` | 包的 `formatVersion` 高于当前 CLI 支持 | 升级 `agentdock-cli`：`npm install -g agentdock-cli@latest` |
| `MISSING_PACKAGE_MANIFEST` / `MISSING_INSTALL_PLAN` | 包缺 `manifest.resolved.json` 或 `meta/install-plan.json` | 包不完整，重新 `pack` |
| `VERIFY_FAILED` | 包内容与 `agentdock.lock.json` 哈希不符 | 包在生成后被改动，不要安装；重新打包 |
| `VERIFY_LOCK_MISSING` | 包内没有 lock 文件 | 用 `pack`（而非手工拼目录）生成包 |
| `SIGNATURE_INVALID` | `.sig` 验签失败 | lock 被改动或签名不匹配，不要安装 |
| `SYNC_ENV_FAILED` | `--with-env` 口令错误或未提供 | pull 侧提供与 push 侧一致的口令（交互输入或 `AGENTDOCK_SYNC_PASSPHRASE`） |
| `TEMPLATE_VARIABLE_MISSING` | 模板缺少所需变量 | 检查 `.env` 是否填齐 `.env.example` 列出的键 |

## 常见坑

### 1. 还原后的配置里全是 `{{AGENTDOCK_*}}` 占位符

这是**设计行为**：真实密钥从未进包。两条路：

```bash
# 路 A（推荐）：重新打包时回注真实值
agentdock pack --from-scan ./scan-out/agentdock.scan.yml --out ./pkg-live --env ./.env
#    ./.env 从包目录的 .env.example 复制后填好真实值

# 路 B：装完手动编辑目标机上的配置文件
```

注意：`.env` 只存在于你自己机器上，不会被 `verify` / `attest` / `git` 带走（打包产物不含真实值）。

### 2. `install` 报 `INSTALL_CONFLICT`，但我想保留两边的修改

冲突条目默认**不写、不覆盖**。没有「自动两边合并」——除 merge 型条目外，AgentDock 不猜测你要哪份。流程：`install --dry-run` 列出冲突 → 手动比对 → `--overwrite` 或先删目标文件。

### 3. `.claude.json` 只还原了 MCP，其他字段呢？

已知限制：Claude 的 `.claude.json` 是**聚合文件**（含会话历史等运行态），AgentDock 只合并 `mcpServers`，目标机已有的其他字段**全部保留**。这是刻意的：其余字段多为本机运行态，搬运反而有害。Codex 的 `config.toml` 同理，只合并 `mcp_servers`，保留 `model` / `provider` 等设置。

### 4. merge 目标文件损坏（改坏了 JSON / TOML）

当前版本起行为：`install --dry-run` 会把该条目标为 `CONFLICT`（note 提示目标不可解析），`install` 直接失败退出 1，**绝不会用包内容整体替换你损坏的文件**（此前版本存在该缺陷，已在 [CHANGELOG](../CHANGELOG.md) 记录修复）。先修好目标文件的语法再装。

### 5. 同名字段占位符（多个 MCP 各有同名 env 键）

同一导出内多个位置出现同名占位符键（如两个 MCP 都有 `env.GITHUB_TOKEN`）时：**值相同 → 共享一个键**，`.env` 填一次、处处生效；**值不同 → 自动分键**（`..._GITHUB_TOKEN_2`），各自回注各自的值，不会再互相覆盖。填 `.env` 时以**包目录** `.env.example` 的键列表为准（scan 输出目录的初稿在冲突场景可能与包内略有出入）。

### 6. `scan` 密钥识别得比预期多 / 少

识别是**双判**：字段名命中（`token` / `apiKey` / `secret` / `password` / `auth` / `private_key` / `credential` / `access_key`…）**或**值形态命中（`sk-`、`ghp_`、`xoxb-`、JWT、`AKIA`、`glpat-`、`Bearer `、`AIza`…）即隔离。

- **多了**：通常是字段名误报（如名为 `auth_method` 的普通字段）。值是占位符不影响运行，删掉 `.env` 里对应行即可（回注时保持原值）。
- **少了**：自定义字段名 + 非典型值形态可能漏识别。装包前跑 `agentdock doctor --package ./pkg` 或 `attest ./pkg` 复核泄漏；`attest` 会列出可疑项。

### 7. `doctor` / `report` 退出码的含义

`0` 全通过；`1` 仅有警告（可迁移但有隐患）；`2` 存在失败项。CI 里可用退出码区分严重度，`--json` 的 `data` 里有逐项明细与 remediation。

### 8. 并发/中断后目标目录里多了 `.tmp` 文件或锁不释放

进程在 tmp+rename 之间被杀会留下 `<目标>.<pid>.<时间戳>.tmp` 残片——它们不是完整文件，可安全删除。锁文件 `.agentdock.lock` 只在进程崩溃（未走 finally）时残留，确认无 agentdock 进程后手动删除即可。

### 9. Windows / 路径相关

- `--root` 指向用户主目录（如 `C:\Users\you`），产物内全部使用相对路径，跨平台无分隔符问题。
- 报 `PATH_ESCAPE` 通常是包被手工改过（如把 `to` 改成 `../../x`），属于防护生效，不是 bug。

### 10. 多语言输出

人类可读输出默认英文。切中文：`AGENTDOCK_LANG=zh-CN` 环境变量，或 `agentdock config set lang zh-CN`。`--json` 输出恒为英文（机器解析用，不本地化）。

### 11. `sync` 之后想撤销

```bash
agentdock sync --undo
```

按「文件内容是否仍是同步时写入的」做一致性校验后回滚；你同步后改过的文件不会被覆盖。每次 `pull --apply` 都在 `~/.agentdock/sync-backups/` 留有快照。

### 12. Node 版本

要求 Node.js >= 18。旧版 Node 下 `npx agentdock-cli` 可能报语法/原生 API 错误，先升级 Node。

## 仍然没解决？

1. 用 `--json` 重跑一次拿到稳定错误码；
2. 在 [GitHub Issues](https://github.com/agentdock/agentdock/issues) 搜索错误码；
3. 提 issue 时附上：错误码、命令行、`agentdock --version`、操作系统——**不要附真实密钥或 `.env` 内容**。
