# 安全说明（Security）

> 本文描述 AgentDock 的威胁模型与具体防线。所有机制均为本地实现，运行期间不联网。

## 1. 威胁模型

**要保护的资产**：

1. 你的真实密钥（`sk-…`、`ghp_…`、`.env`、`auth.json` 等）——绝不落入扫描产物、交付包、同步目标。
2. 目标机上的既有配置——安装/同步不得覆盖、损坏或半写。
3. 交付包的完整性——包被改动必须能被检出。

**防御的对手**：

- 能接触**包文件与传输介质**（U 盘 / 内网共享 / 邮件附件）的第三方——通过占位符 + lock + 签名防御。
- **被篡改的包**（manifest 声明越界路径、lock 被改、签名不匹配）——通过路径校验、哈希校验、验签防御，宁可拒绝安装。

**明确不在防御范围内**：

- 与你同权限的**本机本地攻击者**（能读你 home 的人不需要通过 AgentDock 拿密钥）。
- 运行期终端被窥视（`keygen` 只打印公钥与指纹，但 `.env` 编辑、`--with-env` 口令输入时请自行注意环境）。
- 你主动把含真实值的包发给别人（AgentDock 不会替你犯错，但拦不住）。

## 2. 密钥防线（五层）

### L1 · 识别双判

字段名 **或** 值形态任一命中即视为密钥，降低漏报与误报：

- 字段名模式（不区分大小写）：`token`、`api_key`/`apiKey`、`secret`、`password`/`passwd`、`auth`、`private_key`、`credential`、`access_key` 等。
- 值形态模式：`sk-`（OpenAI/Anthropic）、`ghp_`/`gho_`/`ghu_`/`ghs_`/`ghr_`（GitHub）、`xoxb-` 等（Slack）、JWT（`eyJ…`）、`AKIA…`（AWS）、`glpat-`（GitLab）、`Bearer …`、`AIza…`（Google）。

### L2 · 占位符替换，原值零落盘

命中的值在**扫描阶段**即被替换为 `{{AGENTDOCK_<AGENT>_<KEY>}}`，真实值只进入本机的 `.env.example` 模板（键名 + 打码样例 `xxxx****yyyy`）。打包产物、lock、审计清单里只有占位符——**真实 token 从未写入任何产物**。

自由文本文件（skills / agents / memory / hooks 的 `.md` 等）逐 token 扫描，命中替换为 `{{AGENTDOCK_<AGENT>_FREETEXT_<HASH>}}`（同一 token 稳定同一占位符，跨文件去重）。值形态只负责**识别**，打码覆盖**完整 token**——不会出现前缀被打码、尾部明文残留的情况（golden 样本回归锁定）。

### L3 · 运行态强制跳过

以下文件/目录是运行态而非定义，`scan` 连读都不读，**任何 flag 都无法解除**：

`auth.json`、`.credentials.json`、`logs.sqlite`、`history.sqlite`、`cache/`、`goals/`、`projects/`

### L4 · 装包前复核

- `agentdock doctor --package ./pkg`：对包做二次体检，含泄密检查。
- `agentdock attest ./pkg`：审计清单单列「密钥处理」，`--strict` 高风险退出 2，可交给安全团队。

### L5 · 回注受控

真实值回注只有一条受控通道：你本机填好 `.env` → `export/pack --env` 写入包内配置。回注后目标机上的值自然是明文（它本来就要运行），但**传输与存档环节全程无密钥**。

## 3. 引擎防线（install / sync pull）

| 防线 | 机制 | 错误码 |
|---|---|---|
| 路径穿越 | 每个条目的来源限包内、目标限目标根内（`safeResolveWithin`），越界拒绝 | `PATH_ESCAPE` |
| 并发交错 | 目标目录排他锁（`wx` 原子创建，10s 重试等待） | `LOCK_TIMEOUT` |
| 半写文件 | 所有写入均为 tmp + rename 原子写；rename 替换符号链接本身而非写穿 | — |
| 重复安装 | 目标已存在且内容相同 → 自动跳过（幂等） | — |
| 覆盖用户配置 | `.claude.json` 仅合并 `mcpServers`，`config.toml` 仅合并 `mcp_servers`，其余键原样保留；冲突条目默认不写 | `INSTALL_CONFLICT` |
| 损坏目标 | merge 目标文件存在但无法解析（损坏 JSON/TOML）→ 判为冲突拒装，**绝不整体替换** | `INSTALL_CONFLICT` |
| 格式不兼容 | 包 `formatVersion` 高于当前支持 → 写任何文件之前拒绝 | `PACKAGE_FORMAT_UNSUPPORTED` |

`install --dry-run` 在不落盘的前提下跑完全部边界检查并给出逐条目动作清单（CREATE / MERGE / OVERWRITE / SKIP / CONFLICT），建议任何安装前先跑一遍。

## 4. 完整性与签名

- **lock**：`agentdock.lock.json` 逐文件记录相对路径、大小、SHA-256，外加聚合哈希、扫描清单来源与哈希、生成时间、工具版本；**不含本机绝对路径**。`verify` 缺失/改动即失败，多余文件默认告警（`--strict` 失败），lock 自身聚合哈希不符判定为「lock 被改动」。
- **签名**：`keygen` 生成本地 Ed25519 密钥（默认 `~/.agentdock/signing.key`，POSIX 下 0600，私钥只留本机、绝不打印）；`sign` 对 lock 做 detached 签名（内嵌公钥 + lock SHA-256），`verify` 自动发现同级 `.sig` 验签，第三方仅凭包 + `.sig` 即可离线验证。签名覆盖 lock，lock 覆盖全部文件 → 等价覆盖整个包。
- **审计**：`attest` 汇总资产清单、密钥处理、供应链风险（未固定版本 `npx -y`、`uvx`、hook shell 执行、`bypassPermissions`、过宽 `Bash` 权限）。

## 5. 同步（sync）

- 默认只搬**定义**：占位符原样同步，真实值永不过网；`full` 与 `selective` 模式共用这条底线。
- `--with-env` 加密通道：`.env` 以 AES-256-GCM + scrypt 加密为 `.env.agentdock.enc`；口令来自交互输入（不回显）或 `AGENTDOCK_SYNC_PASSPHRASE`，**不写入任何文件、不落盘**；解密后以 0600 权限原子写入，旧 `.env` 自动纳入快照可回滚。
- 默认 dry-run；冲突显式列出；`sync --undo` 按「内容是否仍是同步时写入的」一致性校验后回滚。

## 6. 已知限制（诚实清单)

1. **聚合文件只还原 `mcpServers`**：Claude `.claude.json` 的其余字段（多为本机运行态）不搬运、不覆盖；Codex `config.toml` 同理只合并 `mcp_servers`。
2. **同名占位符**：同一导出内同名 leaf 密钥键——值相同共享一键（一处填写处处生效），值不同自动分键（`_2` 后缀），不互相覆盖、回注各归各位。
3. **识别有边界**：自定义字段名 + 非典型值形态可能漏识别——用 `doctor --package` / `attest` 复核后再交付，不要把 `scan` 当唯一防线。
4. **误报存在**：字段名命中即隔离（如普通字段恰好叫 `auth_method`），表现为占位符，不影响运行。
5. **本地攻击者不在范围**：见威胁模型。

## 7. 安全 KPI

- 敏感泄露事故数 = **0**（硬性目标，任何版本）。
- 同步 / 交付包可校验率 = **100%**（lock 全覆盖）。

## 8. 报告安全问题

请勿公开提交可利用的漏洞描述。通过 GitHub 私有安全公告（Security Advisories → Report a vulnerability）私下报告，我们会在修复后于 CHANGELOG 致谢。
