export type ManifestVersion = 1 | 2;
export type SourceType = 'file' | 'directory';
export type InstallMode = 'package' | 'direct';

export interface AgentDockProject {
  name: string;
  description?: string;
}

export interface AgentDockSource {
  id: string;
  type: SourceType;
  path: string;
  destination?: string;
  include?: string[];
  exclude?: string[];
}

export interface AgentDockTemplate {
  id: string;
  source: string;
  destination: string;
  variables?: Record<string, string>;
}

export interface AgentDockOutput {
  type: 'directory';
  path: string;
}

export interface AgentDockInstall {
  mode?: InstallMode;
  targetPath?: string;
  overwrite?: boolean;
}

export interface AgentDockOptions {
  includeHidden?: boolean;
  overwrite?: boolean;
  followSymlinks?: boolean;
}

// ===== Manifest v3 (domain-scanned, produced by `scan`) =====

export type DomainEntryKind = 'mcp' | 'skill' | 'agent' | 'plugin' | 'hook' | 'memory' | 'settings';

export interface DomainEntry {
  id: string;
  kind: DomainEntryKind;
  /** Source-machine path (absolute on the scanning host). */
  path: string;
  /** Stable reference, e.g. `.claude.json#mcpServers.github`. */
  ref?: string;
  note?: string;
}

export interface AgentDomain {
  mcp: DomainEntry[];
  skills: DomainEntry[];
  agents: DomainEntry[];
  plugins: DomainEntry[];
  hooks: DomainEntry[];
  memory: DomainEntry[];
  settings: DomainEntry[];
}

export interface SecretEntry {
  /** Placeholder env var name, e.g. AGENTDOCK_CLUDE_GITHUB_TOKEN. */
  key: string;
  /** Where the secret was found, e.g. /home/x/.claude.json#mcpServers.github.env.GITHUB_TOKEN. */
  source: string;
  /** Masked sample for operator reference, e.g. ghp_****wxyz. */
  sample?: string;
}

export interface AgentDockManifestV3 {
  version: 3;
  project: AgentDockProject;
  /** 工具 id → 域；v1.4 起覆盖注册表中的全部工具。 */
  agents: {
    claude?: AgentDomain;
    codex?: AgentDomain;
    [agentId: string]: AgentDomain | undefined;
  };
  /** 扫描时的用户主目录（绝对路径），供 `export --from-scan` 还原相对路径。 */
  scanRoot?: string;
  secrets: SecretEntry[];
  outputs: AgentDockOutput;
  options?: AgentDockOptions;
}

export interface AgentDockManifest {
  version: ManifestVersion;
  project: AgentDockProject;
  sources: AgentDockSource[];
  templates?: AgentDockTemplate[];
  outputs: AgentDockOutput;
  install?: AgentDockInstall;
  options?: AgentDockOptions;
}

export interface LoadedManifest {
  path: string;
  directory: string;
  data: AgentDockManifest;
}

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export interface ParsedCliOptions {
  overwrite?: boolean;
  dryRun?: boolean;
  json?: boolean;
  /** `agents`: show tools without detected local configuration. */
  all?: boolean;
  verbose?: boolean;
  writePath?: string;
  backup?: boolean;
  force?: boolean;
  /** AI 编程工具 id（见 `src/agents/registry.ts`）或 `all`。 */
  agent?: string;
  root?: string;
  out?: string;
  fromScan?: string;
  env?: string;
  package?: string;
  profile?: ReportProfile;
  // ===== sync =====
  mode?: 'full' | 'selective';
  include?: string[];
  exclude?: string[];
  config?: string;
  apply?: boolean;
  withEnv?: boolean;
  undo?: boolean;
  // ===== delivery (v0.9) =====
  /** `pack`：额外产出 .zip。 */
  zip?: boolean;
  /** `verify` / `attest`：把“多余文件”视为失败。 */
  strict?: boolean;
  /** `sign` / `keygen`：私钥路径（默认 `~/.agentdock/signing.key`）。 */
  key?: string;
  /** `verify`：显式指定 detached 签名文件（默认自动发现 `<包>.sig`）。 */
  signature?: string;
  // ===== snapshot / diff / restore (v1.2) =====
  /** `diff`：与最近一次快照比对本机当前配置。 */
  sinceLast?: boolean;
  /** `diff` / `restore`：指定快照 id（或快照目录路径）。 */
  snapshot?: string;
  /** `snapshot`：对令牌等敏感值打码后再保存。 */
  redact?: boolean;
  /** `diff`：存在差异时以退出码 1 结束，便于 CI 使用。 */
  exitCode?: boolean;
  /** `snapshot`：配置与最近快照一致时不重复创建。 */
  ifChanged?: boolean;
  /** `doctor`：与指定快照（id / 路径）做团队基线偏离检查。 */
  baseline?: string;
  /** `scan` / `doctor` / `report`：跳过增量索引，强制全量扫描。 */
  noCache?: boolean;
}

export interface CommandResult {
  exitCode: number;
  stdout: string[];
  stderr: string[];
}

// ===== Doctor report (produced by `doctor`) =====

export type DoctorMode = 'live' | 'scan' | 'package';
export type CheckStatus = 'pass' | 'warn' | 'fail';

export interface DoctorFinding {
  severity: 'info' | 'warn' | 'error';
  message: string;
  path?: string;
}

export interface DoctorCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  findings: DoctorFinding[];
  /** Actionable remediation for warn/fail checks — tells the user what to DO, not just what's wrong. */
  remediation?: string;
}

export interface DoctorReportData {
  mode: DoctorMode;
  agent?: string;
  target: string;
  healthy: boolean;
  checks: DoctorCheck[];
  summary: string;
  reportPath?: string;
}

// ===== Report (produced by `report`) =====

export type ReportProfile = 'default' | 'xinchuang';
export type ReportGrade = 'A' | 'B' | 'C' | 'D';

export interface ReportInventoryAgent {
  agent: string;
  mcp: number;
  skills: number;
  agents: number;
  plugins: number;
  hooks: number;
  memory: number;
  settings: number;
  total: number;
}

export interface ReportInventory {
  agents: ReportInventoryAgent[];
  totalEntries: number;
  secretsCount: number;
}

export interface ReportSharedSkills {
  path: string;
  recognized: number;
  unrecognized: number;
  note: string;
}

export interface ReportData extends DoctorReportData {
  sharedSkills?: ReportSharedSkills;
  profile: ReportProfile;
  score: number;
  grade: ReportGrade;
  inventory: ReportInventory;
  htmlPath?: string;
  jsonPath?: string;
}

// ===== List report (produced by `list`) =====

export type ListMode = 'scan' | 'package';

export interface AgentListInfo {
  agent: string;
  mcp: string[];
  skills: string[];
  agents: string[];
  plugins: string[];
  hooks: string[];
  memory: string[];
  settings: string[];
  totals: {
    mcp: number;
    skills: number;
    agents: number;
    plugins: number;
    hooks: number;
    memory: number;
    settings: number;
    all: number;
  };
}

export interface ListInstallEntry {
  from: string;
  to: string;
  kind: string;
}

// ===== Snapshots (produced by `snapshot`) =====

/** 快照范围：任意已注册工具 id 或 `all`（旧快照中的 claude / codex 保持兼容）。 */
export type SnapshotAgent = string;
export type SnapshotFileKind = 'json' | 'jsonc' | 'yaml' | 'toml' | 'text';

export interface SnapshotFileEntry {
  /** 相对用户主目录的路径，统一使用 `/`，例如 `.claude/settings.json`。 */
  relPath: string;
  sha256: string;
  size: number;
  kind: SnapshotFileKind;
}

export interface SnapshotCounts {
  topLevelKeys: number;
  envKeys: number;
  mcpCount: number;
}

export interface SnapshotMeta {
  id: string;
  createdAt: string;
  agent: SnapshotAgent;
  root: string;
  toolVersion: string;
  redacted: boolean;
  files: SnapshotFileEntry[];
  counts: SnapshotCounts;
}

export interface SnapshotIndexEntry {
  id: string;
  createdAt: string;
  agent: SnapshotAgent;
  files: number;
  redacted: boolean;
}

export interface SnapshotListData {
  dir: string;
  snapshots: SnapshotIndexEntry[];
}

export interface SnapshotDiffEntry {
  /** `<配置文件>#<配置路径>`，例如 `.claude.json#mcpServers.github`。 */
  path: string;
  change: 'added' | 'removed' | 'modified';
  before?: string;
  after?: string;
  note?: string;
}

export interface SnapshotDiffData {
  from: string;
  to: string;
  files: string[];
  changes: SnapshotDiffEntry[];
  summary: string;
}

export interface SnapshotHistoryEntry {
  id: string;
  createdAt: string;
  agent: SnapshotAgent;
  files: number;
  redacted: boolean;
  /** 最早一条快照没有可比对的前序，作为基线。 */
  baseline: boolean;
  changes: { added: number; removed: number; modified: number };
  /** 相对上一快照发生变化的配置路径（最多 5 条）。 */
  highlights: string[];
}

export interface SnapshotHistoryData {
  dir: string;
  entries: SnapshotHistoryEntry[];
}

export interface RecoverScoreBreakdown {
  /** 配置文件齐全度（0–60）。 */
  files: number;
  /** 顶层键数量（0–20）。 */
  keys: number;
  /** env 键数量（0–10）。 */
  env: number;
  /** MCP 数量（0–10）。 */
  mcp: number;
  /** 脱敏快照无法还原真实密钥，扣 20 分。 */
  redactedPenalty: number;
}

export interface RecoverCandidate {
  id: string;
  createdAt: string;
  agent: SnapshotAgent;
  files: number;
  redacted: boolean;
  score: number;
  breakdown: RecoverScoreBreakdown;
  missingFiles: string[];
}

export interface RecoverData {
  dir: string;
  candidates: RecoverCandidate[];
  recommended?: string;
  restored?: RestoreResultData;
}

export type RestoreAction = 'create' | 'overwrite' | 'skip';

export interface RestorePlanEntry {
  relPath: string;
  target: string;
  action: RestoreAction;
}

export interface RestoreResultData {
  snapshotId: string;
  applied: boolean;
  entries: RestorePlanEntry[];
  backupSnapshotId?: string;
  undo: boolean;
}

export interface ListReportData {
  mode: ListMode;
  manifestPath: string;
  project: AgentDockProject;
  agents: AgentListInfo[];
  secretsCount: number;
  secrets: SecretEntry[];
  summary: string;
  installPlan?: ListInstallEntry[];
  reportPath?: string;
}
