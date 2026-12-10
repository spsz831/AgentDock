/**
 * 供应链风险共享检测（attest / doctor / report 复用）。
 *
 * 覆盖面：未固定版本的 `npx -y` / `uvx` 远程包拉取执行——远端内容可随时变化，
 * 安装即执行，是 AI 助手配置里最常见的供应链攻击面。
 * 自由文本（skills/agents/memory/hooks 脚本）中的 `npx -y` 多为文档示例，
 * 由 `collectTextNpxSpecs` 逐行收集后由调用方汇总成一条中风险，避免误报成高风险。
 *
 * 权限类风险（bypassPermissions / 过宽 Bash / hook 定义）只在 attest 的包审计
 * 中启用，不在 doctor 的 live 体检里重复报警。
 */

import { pick } from '../i18n';

export type AttestRiskLevel = 'high' | 'medium' | 'low';

export interface AttestRisk {
  level: AttestRiskLevel;
  /** 稳定标识，便于 CI 匹配（如 `unpinned-npx`）。 */
  id: string;
  message: string;
  evidence?: string;
}

/** 无版本号 → 远端每次拉取/执行的内容都可能变（供应链风险）。 */
export function isPinnedSpec(spec: string): boolean {
  if (!spec) {
    return false;
  }
  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@');
  return at > 0;
}

/** 从 JSON/TOML 结构里挑出 mcpServers / mcp_servers 定义。 */
export function collectMcpDefs(value: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectMcpDefs(item, out);
    }
    return;
  }
  if (!value || typeof value !== 'object') {
    return;
  }
  const obj = value as Record<string, unknown>;
  for (const key of ['mcpServers', 'mcp_servers']) {
    const servers = obj[key];
    if (servers && typeof servers === 'object' && !Array.isArray(servers)) {
      for (const def of Object.values(servers as Record<string, unknown>)) {
        if (def && typeof def === 'object' && !Array.isArray(def)) {
          out.push(def as Record<string, unknown>);
        }
      }
    }
  }
  for (const child of Object.values(obj)) {
    collectMcpDefs(child, out);
  }
}

/**
 * 检查一条命令行（command + args 拆成的 tokens）里的 npx / uvx 是否未固定版本。
 */
export function inspectCommandTokens(
  tokens: string[],
  file: string,
  add: (risk: AttestRisk) => void,
): void {
  const npxIndex = tokens.findIndex((token) => /(^|[\\/])npx(\.cmd|\.exe)?$/i.test(token));
  if (npxIndex >= 0) {
    const rest = tokens.slice(npxIndex + 1);
    if (rest.includes('-y') || rest.includes('--yes')) {
      const spec = rest.find((token) => !token.startsWith('-'));
      if (spec && !isPinnedSpec(spec)) {
        add({
          level: 'high',
          id: 'unpinned-npx',
          message: pick(
            `MCP 使用 npx -y 拉取未固定版本的远程包并执行：${spec}`,
            `MCP runs npx -y to fetch and execute an unpinned remote package: ${spec}`,
          ),
          evidence: `${file} (${spec})`,
        });
      }
    }
  }

  const uvxIndex = tokens.findIndex((token) => /(^|[\\/])uvx(\.exe)?$/i.test(token));
  if (uvxIndex >= 0) {
    const spec = tokens.slice(uvxIndex + 1).find((token) => !token.startsWith('-'));
    if (spec && !isPinnedSpec(spec)) {
      add({
        level: 'medium',
        id: 'unpinned-uvx',
        message: pick(
          `MCP 使用 uvx 拉取未固定版本的 Python 包并执行：${spec}`,
          `MCP runs uvx to fetch and execute an unpinned Python package: ${spec}`,
        ),
        evidence: `${file} (${spec})`,
      });
    }
  }
}

/** 从解析后的 JSON/TOML 定义中提取 command + args 并做供应链检查。 */
export function inspectMcpDef(
  def: Record<string, unknown>,
  file: string,
  add: (risk: AttestRisk) => void,
): void {
  const command = typeof def.command === 'string' ? def.command : '';
  const args = Array.isArray(def.args) ? def.args.filter((arg): arg is string => typeof arg === 'string') : [];
  const tokens = `${command} ${args.join(' ')}`.trim().split(/\s+/).filter(Boolean);
  const cmdIndex = tokens.findIndex((token) => /^(cmd|cmd\.exe)$/i.test(token));
  if (cmdIndex >= 0 && tokens[cmdIndex + 1]?.toLowerCase() === '/c') {
    tokens.splice(cmdIndex, 2);
  }
  inspectCommandTokens(tokens, file, add);
}

/**
 * 自由文本（skill / memory / 脚本）里的 `npx -y` 多为文档示例。
 * 逐行收集未固定版本的 spec，由调用方汇总，避免把文档示例误报成高风险。
 */
export function collectTextNpxSpecs(text: string): string[] {
  const specs: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const tokens = line.split(/[\s"'`,;:(){}[\]<>]+/).filter(Boolean);
    const index = tokens.findIndex((token) => /(^|[\\/])npx(\.cmd|\.exe)?$/i.test(token));
    if (index < 0) {
      continue;
    }
    const rest = tokens.slice(index + 1);
    if (!rest.includes('-y') && !rest.includes('--yes')) {
      continue;
    }
    const spec = rest.find((token) => !token.startsWith('-'));
    if (spec && !isPinnedSpec(spec)) {
      specs.push(spec);
    }
  }
  return specs;
}
