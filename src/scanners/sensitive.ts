/**
 * Sensitive-information detection for `scan`.
 *
 * Two-layer guard: a secret is flagged when EITHER its field name looks like a
 * credential (env / token / apiKey / secret / ...) OR its value matches a known
 * token shape (sk-..., ghp_..., xoxb-..., JWT, ...). This keeps false negatives
 * low for the AI-assistant config files we target, where tokens often sit in
 * generic `env` maps.
 */

const SECRET_KEY_PATTERN = /(token|api[_-]?key|secret|password|passwd|auth|private[_-]?key|credential|access[_-]?key)/i;

const SECRET_VALUE_PATTERNS: RegExp[] = [
  /^sk-[a-zA-Z0-9_-]{16,}$/, // OpenAI / Anthropic（短标识符如 sk-stack 不算）
  /^gh[pousr]_[a-zA-Z0-9]/, // GitHub
  /^xox[baprs]-[a-zA-Z0-9]/, // Slack
  /^eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\./, // JWT
  /^AKIA[0-9A-Z]{16}/, // AWS
  /^glpat-[a-zA-Z0-9]/, // GitLab
  /^AIza[0-9A-Za-z_-]{35}/, // Google
];

/** `Bearer AGNES_API_KEY` 这类环境变量占位符不是真实令牌。 */
function isPlaceholderToken(value: string): boolean {
  return /^[A-Z][A-Z0-9_]*$/.test(value);
}

export function isSecretKey(name: string): boolean {
  return SECRET_KEY_PATTERN.test(name);
}

export function looksLikeSecret(value: unknown): boolean {
  if (typeof value !== 'string' || value.length < 8) {
    return false;
  }
  const bearer = /^Bearer\s+(.+)$/i.exec(value);
  if (bearer) {
    const token = bearer[1].trim();
    return token.length >= 8 && !isPlaceholderToken(token);
  }
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * 纯数字 / 布尔 / 空值：这类值来自配置项（如 `CLAUDE_CODE_MAX_CONTEXT_TOKENS=32000`），
 * 即使键名包含 token 也不应视为机密。真实令牌几乎不会只由数字组成。
 */
function isNonSecretScalar(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '') {
    return true;
  }
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return true;
  }
  return /^(true|false|null|none|undefined)$/i.test(trimmed);
}

/**
 * 判定一个键值对是否应按机密处理：
 * 1. 值本身匹配已知令牌形状 → 是；
 * 2. 键名像凭据，且值不是纯数字 / 布尔等配置标量 → 是；
 * 3. 其余 → 否。
 */
export function isSensitiveEntry(name: string, value: unknown): boolean {
  if (looksLikeSecret(value)) {
    return true;
  }
  if (!isSecretKey(name)) {
    return false;
  }
  if (typeof value === 'string') {
    return !isNonSecretScalar(value);
  }
  return typeof value === 'object' && value !== null;
}

/**
 * Scan arbitrary text (e.g. a free-text skill/agent/memory file) for leaked
 * secret tokens. Tokenizes on whitespace and common delimiters, then tests each
 * token against the same value patterns used by `looksLikeSecret`.
 *
 * `scan` only masks JSON `settings`/`mcpServers` — it copies free-text files
 * (skills/agents/memory/hooks/plugins) verbatim. `doctor` uses this to catch
 * real tokens that would otherwise ride along on `export`.
 */
/**
 * 快速预筛（文件级 + 行级）：只有出现这些前缀（或 `Bearer`）时，才可能命中
 * `SECRET_VALUE_PATTERNS` / Bearer 规则。扫描 100 MB 级文本时，"逐行切分 +
 * 逐 token 试 7 个正则"是绝对的 CPU 热点，先用一次线性正则把不可能命中的文件
 * 和行挡掉，结果集合完全不变（无前缀则任何模式都不可能匹配）。
 */
const SECRET_PREFILTER = /sk-|gh[pousr]_|xox[baprs]-|eyJ|AKIA|glpat-|AIza|bearer/i;

export function findSecretLeaks(text: string): string[] {
  if (!SECRET_PREFILTER.test(text)) {
    return [];
  }
  const found = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    if (!SECRET_PREFILTER.test(line)) {
      continue;
    }
    const tokens = line.split(/[\s"'`=,:;(){}[\]<>]+/).filter(Boolean);
    for (const token of tokens) {
      if (token.length < 8) {
        continue;
      }
      // Skip tokens that are already masked/placeholder — `maskSecret` emits
      // `xxxx****yyyy` and `scan` uses `{{KEY}}` placeholders. A real secret is
      // never masked, so this avoids false positives when `doctor` audits a scan
      // artifact or install package that legitimately contains masked samples.
      if (token.includes('*') || token.includes('{{')) {
        continue;
      }
      for (const pattern of SECRET_VALUE_PATTERNS) {
        if (pattern.test(token)) {
          // 值形态只负责"识别"（大多只匹配前缀，如 sk- / ghp_ / AIza）；
          // 打码必须覆盖完整 token，否则前缀替换会残留尾部明文
          // （golden 样本回归用例锁定此行为）。
          found.add(token);
          break;
        }
      }
    }
    const bearer = /Bearer\s+([A-Za-z0-9._-]+)/i.exec(line);
    // 阈值过滤 `bearer token(s)` 这类文档短语；返回原文匹配（保留大小写），
    // 否则 maskSecretsInText 用构造出的 `Bearer xxx` 去替换小写原文会替换失败。
    // `Bearer AGNES_API_KEY` 这类全大写环境变量名是占位符，不是真实令牌。
    if (bearer && bearer[1].length >= 8 && !isPlaceholderToken(bearer[1])) {
      found.add(bearer[0]);
    }
  }
  return [...found];
}

export function maskSecret(value: string): string {
  if (value.length <= 4) {
    return '****';
  }
  return `${value.slice(0, 4)}****${value.slice(-4)}`;
}

export interface FoundSecret {
  key: string;
  value: string;
  jsonPath: string;
}

export interface AllocatedSecretKey {
  /** 最终占位符键名（冲突时可能带 `_2`/`_3` 后缀）。 */
  key: string;
  /** 打码样例（前 4 后 4），用于 .env.example 与审计展示。 */
  sample: string;
  /** 发现位置（jsonPath）。 */
  source: string;
}

/**
 * 一次导出会话内共享的占位符键分配器。
 * 同名 leaf 键（如两个 MCP 各有 `env.GITHUB_TOKEN`）：
 * 值相同 → 共享同一占位符（回注一处填，处处生效）；
 * 值不同 → 追加 `_2`/`_3` 消歧，避免 `.env` 回注时同名键互相覆盖、
 * 把一个 MCP 的令牌填成另一个的值。
 */
export interface SecretKeyRegistry {
  /** 已分配键名 → 首次分配时的真实值。 */
  assigned: Map<string, string>;
}

export function createSecretKeyRegistry(): SecretKeyRegistry {
  return { assigned: new Map() };
}

/** 为 `value` 分配一个以 `baseName` 为前缀的唯一占位符键（确定性：值相同必得同名）。 */
export function allocateSecretKey(registry: SecretKeyRegistry, baseName: string, value: string): string {
  const existing = registry.assigned.get(baseName);
  if (existing === undefined) {
    registry.assigned.set(baseName, value);
    return baseName;
  }
  if (existing === value) {
    return baseName;
  }
  for (let n = 2; ; n++) {
    const candidate = `${baseName}_${n}`;
    const held = registry.assigned.get(candidate);
    if (held === undefined) {
      registry.assigned.set(candidate, value);
      return candidate;
    }
    if (held === value) {
      return candidate;
    }
  }
}

/**
 * Recursively walk a parsed JSON value and collect every leaf that looks like a
 * secret. `seen` guards against cyclic objects (e.g. shared sub-objects).
 */
export function collectSecrets(
  node: unknown,
  basePath: string,
  accumulator: FoundSecret[],
  seen: WeakSet<object> = new WeakSet(),
): void {
  if (node === null || typeof node !== 'object') {
    return;
  }
  if (seen.has(node)) {
    return;
  }
  seen.add(node);

  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      collectSecrets(item, `${basePath}[${index}]`, accumulator, seen);
    });
    return;
  }

  for (const [key, value] of Object.entries(node)) {
    const childPath = `${basePath}.${key}`;
    if (typeof value === 'string') {
      if (isSensitiveEntry(key, value)) {
        accumulator.push({ key, value, jsonPath: childPath });
      }
    } else if (typeof value === 'object' && value !== null) {
      collectSecrets(value, childPath, accumulator, seen);
    }
  }
}

export function secretKeyName(agent: string, jsonPath: string): string {
  const leaf = jsonPath.split('.').pop() ?? 'SECRET';
  const cleaned = leaf.replace(/[^A-Za-z0-9]/g, '_').toUpperCase();
  return `AGENTDOCK_${agent.toUpperCase()}_${cleaned}`;
}

/**
 * Replace every secret value in a parsed JSON object with its `{{KEY}}` placeholder,
 * mutating in place. Mirrors the detection used during `scan` so the placeholder names
 * match what `renderEnvExample` emitted. Used by the scan→package bridge.
 *
 * Returns the placeholder keys actually allocated by this call, so the caller can
 * rebuild the package's `.env.example` / resolved manifest from real assignments
 * (scan-time key names may collide across MCP servers; the export-side registry is
 * the source of truth).
 *
 * When `secretsEnv` is supplied (keyed by the secret placeholder name, e.g.
 * `AGENTDOCK_CLAUDE_GITHUB_TOKEN`), the real value is written back directly instead of
 * the placeholder — this keeps masking and re-injection on the same object so they can
 * never desync (no fragile string placeholder matching).
 *
 * `registry` lets consecutive calls (per MCP server / per settings file) share one
 * allocation table; omitted, each call gets a private table (still disambiguating
 * conflicts within the same file).
 */
export function maskSecretsInPlace(
  node: unknown,
  basePath: string,
  agent: string,
  secretsEnv?: Record<string, string>,
  seen: WeakSet<object> = new WeakSet(),
  registry: SecretKeyRegistry = createSecretKeyRegistry(),
): AllocatedSecretKey[] {
  if (node === null || typeof node !== 'object') {
    return [];
  }
  if (seen.has(node)) {
    return [];
  }
  seen.add(node);
  const allocated: AllocatedSecretKey[] = [];

  if (Array.isArray(node)) {
    node.forEach((item, index) => {
      allocated.push(...maskSecretsInPlace(item, `${basePath}[${index}]`, agent, secretsEnv, seen, registry));
    });
    return allocated;
  }

  for (const [key, value] of Object.entries(node)) {
    const childPath = `${basePath}.${key}`;
    if (typeof value === 'string') {
      if (isSensitiveEntry(key, value)) {
        const keyName = allocateSecretKey(registry, secretKeyName(agent, childPath), value);
        (node as Record<string, unknown>)[key] =
          secretsEnv && secretsEnv[keyName] !== undefined ? secretsEnv[keyName] : `{{${keyName}}}`;
        allocated.push({ key: keyName, sample: maskSecret(value), source: childPath });
      }
    } else if (typeof value === 'object' && value !== null) {
      allocated.push(...maskSecretsInPlace(value, childPath, agent, secretsEnv, seen, registry));
    }
  }
  return allocated;
}

export interface FreeTextSecret {
  /** Placeholder env var name, e.g. AGENTDOCK_CLAUDE_FREETEXT_3F9K2Q1. */
  key: string;
  /** Masked sample for operator reference, e.g. sk-a1***b2. */
  sample: string;
  /** Where the secret was found (always `freetext` for free-text masking). */
  source: string;
}

/**
 * Stable short hash so the same token maps to the same placeholder key across
 * files (keeps `.env.example` / re-injection deduped and deterministic).
 */
function stableHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).toUpperCase().padStart(7, '0').slice(0, 7);
}

/**
 * Mask every secret token found in free text (skills/agents/memory/hooks `.md`,
 * etc.) with a stable `{{AGENTDOCK_<AGENT>_FREETEXT_<HASH>}}` placeholder,
 * and record each as a secret so `.env.example` + `--env` re-injection stay
 * consistent. Replaces the previous verbatim copy that let real tokens ride
 * into the package. Detection uses the same value patterns as `looksLikeSecret`
 * / `findSecretLeaks`.
 */
export function maskSecretsInText(
  text: string,
  agent: string,
  accumulator: FreeTextSecret[],
): string {
  const tokens = [...new Set(findSecretLeaks(text))];
  if (tokens.length === 0) {
    return text;
  }
  // Longest tokens first so a prefix token can't swallow a longer one.
  tokens.sort((a, b) => b.length - a.length);
  let out = text;
  for (const token of tokens) {
    const key = `AGENTDOCK_${agent.toUpperCase()}_FREETEXT_${stableHash(token)}`;
    const placeholder = `{{${key}}}`;
    if (out.includes(placeholder)) {
      continue;
    }
    out = out.split(token).join(placeholder);
    accumulator.push({ key, sample: maskSecret(token), source: 'freetext' });
  }
  return out;
}

/**
 * Re-inject real values into free text for an `--env` export. Placeholders use
 * the same `{{AGENTDOCK_*_FREETEXT_*}}` names emitted by `maskSecretsInText`,
 * keyed by the env file's `AGENTDOCK_*` keys.
 */
export function injectSecretsInText(text: string, secretsEnv: Record<string, string>): string {
  return text.replace(/\{\{(AGENTDOCK_[A-Z0-9_]+)\}\}/g, (match, key: string) =>
    secretsEnv[key] !== undefined ? secretsEnv[key] : match,
  );
}

/**
 * Render a `.env.example` from isolated secrets. Only placeholder keys are
 * written — never the real values, which stay on the source machine.
 */
export function renderEnvExample(secrets: { key: string; source: string; sample?: string }[]): string {
  const lines: string[] = ['# AgentDock scan — fill these in before `agentdock install`', ''];
  if (secrets.length === 0) {
    lines.push('# (no secrets detected)');
    return lines.join('\n');
  }
  for (const secret of secrets) {
    lines.push(`# source: ${secret.source}`);
    if (secret.sample) {
      lines.push(`# sample: ${secret.sample}`);
    }
    lines.push(`${secret.key}=`);
    lines.push('');
  }
  return lines.join('\n');
}
