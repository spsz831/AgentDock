import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import packageJson from '../../package.json';
import { findSecretLeaks } from '../scanners/sensitive';
import type { AgentDockManifestV3, AgentDomain } from '../manifest/types';
import { PACKAGE_LOCK_FILENAME, readPackageContents, verifyPackage, type VerifyResult } from './package-lock';

export type AttestRiskLevel = 'high' | 'medium' | 'low';

export interface AttestRisk {
  level: AttestRiskLevel;
  /** 稳定标识，便于 CI 匹配（如 `unpinned-npx`）。 */
  id: string;
  message: string;
  evidence?: string;
}

export interface AttestAssetSummary {
  agent: string;
  counts: Record<string, number>;
  total: number;
}

export interface AttestIntegrity {
  lockPresent: boolean;
  verified: boolean;
  missing: number;
  modified: number;
  extra: number;
  signaturePresent: boolean;
  signatureValid: boolean;
  error?: string;
}

export interface AttestResult {
  packagePath: string;
  manifestVersion: number | null;
  assets: AttestAssetSummary[];
  secrets: {
    /** 包内出现的 `{{AGENTDOCK_*}}` 占位符种类数. */
    placeholders: number;
    envExample: boolean;
    leaks: { file: string; count: number }[];
  };
  integrity: AttestIntegrity;
  risks: AttestRisk[];
  summary: { high: number; medium: number; low: number };
}

const CATEGORIES = ['mcp', 'skills', 'agents', 'plugins', 'hooks', 'memory', 'settings'] as const;

const LEVEL_LABEL: Record<AttestRiskLevel, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

const LEVEL_ORDER: Record<AttestRiskLevel, number> = { high: 0, medium: 1, low: 2 };

interface RiskCollector {
  add(risk: AttestRisk): void;
  list(): AttestRisk[];
}

function createRiskCollector(): RiskCollector {
  const seen = new Map<string, AttestRisk>();
  return {
    add(risk) {
      const key = `${risk.id}\0${risk.evidence ?? ''}`;
      if (!seen.has(key)) {
        seen.set(key, risk);
      }
    },
    list() {
      return [...seen.values()].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
    },
  };
}

/** 文本文件判定：含 NUL 字节视为二进制，返回 null。 */
function decodeText(data: Buffer): string | null {
  if (data.length === 0) {
    return '';
  }
  const sample = data.subarray(0, Math.min(data.length, 8000));
  return sample.includes(0) ? null : data.toString('utf8');
}

function summarizeAssets(manifest: AgentDockManifestV3): AttestAssetSummary[] {
  const assets: AttestAssetSummary[] = [];
  for (const [agent, domain] of Object.entries(manifest.agents ?? {}) as [string, AgentDomain | undefined][]) {
    if (!domain) {
      continue;
    }
    const counts: Record<string, number> = {};
    let total = 0;
    for (const category of CATEGORIES) {
      const count = domain[category].length;
      counts[category] = count;
      total += count;
    }
    assets.push({ agent, counts, total });
  }
  return assets;
}

/** 无版本号 → 远端每次拉取/执行的内容都可能变（供应链风险）。 */
function isPinnedSpec(spec: string): boolean {
  if (!spec) {
    return false;
  }
  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@');
  return at > 0;
}

function inspectCommandTokens(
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
          message: `MCP 使用 npx -y 拉取未固定版本的远程包并执行：${spec}`,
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
        message: `MCP 使用 uvx 拉取未固定版本的 Python 包并执行：${spec}`,
        evidence: `${file} (${spec})`,
      });
    }
  }
}

/** 从 JSON/TOML 结构里挑出 mcpServers / mcp_servers 定义。 */
function collectMcpDefs(value: unknown, out: Record<string, unknown>[]): void {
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

function inspectStructuredFile(file: string, text: string, add: (risk: AttestRisk) => void): void {
  const ext = path.posix.extname(file).toLowerCase();
  let parsed: unknown;
  try {
    parsed = ext === '.toml' ? parseToml(text) : JSON.parse(text);
  } catch {
    return;
  }
  const defs: Record<string, unknown>[] = [];
  collectMcpDefs(parsed, defs);
  for (const def of defs) {
    const command = typeof def.command === 'string' ? def.command : '';
    const args = Array.isArray(def.args) ? def.args.filter((arg): arg is string => typeof arg === 'string') : [];
    const tokens = `${command} ${args.join(' ')}`.trim().split(/\s+/).filter(Boolean);
    inspectCommandTokens(tokens, file, add);
  }
  inspectPermissions(parsed, file, add);
}

function inspectPermissionNode(node: Record<string, unknown>, file: string, add: (risk: AttestRisk) => void): void {
  if (node.defaultMode === 'bypassPermissions') {
    add({
      level: 'high',
      id: 'skip-permissions',
      message: '权限默认模式为 bypassPermissions（跳过所有确认），安装后命令可无提示执行',
      evidence: file,
    });
  }
  const allow = node.allow;
  if (Array.isArray(allow) && allow.some((item) => item === 'Bash' || item === 'Bash(*)')) {
    add({
      level: 'medium',
      id: 'broad-permissions',
      message: '权限允许项包含 `Bash` / `Bash(*)`（任意 shell 命令），建议收窄到具体命令',
      evidence: file,
    });
  }
}

/** 只对结构化配置判权限；文档里提到这些词不算风险。 */
function inspectPermissions(value: unknown, file: string, add: (risk: AttestRisk) => void): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      inspectPermissions(item, file, add);
    }
    return;
  }
  if (!value || typeof value !== 'object') {
    return;
  }
  const obj = value as Record<string, unknown>;
  if (obj.dangerouslySkipPermissions === true) {
    add({
      level: 'high',
      id: 'skip-permissions',
      message: '配置启用了 dangerouslySkipPermissions（跳过所有确认），安装后命令可无提示执行',
      evidence: file,
    });
  }
  if (obj.permissions && typeof obj.permissions === 'object' && !Array.isArray(obj.permissions)) {
    inspectPermissionNode(obj.permissions as Record<string, unknown>, file, add);
  }
  for (const child of Object.values(obj)) {
    inspectPermissions(child, file, add);
  }
}

/**
 * 自由文本（skill / memory / 脚本）里的 `npx -y` 多为文档示例。
 * 逐文件收集后汇总成一条中风险，避免把文档示例误报成高风险。
 */
function collectTextNpxSpecs(text: string): string[] {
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

/**
 * 对一个安装包（目录或 .zip）生成审计清单：
 * 资产清单 + 密钥处理方式 + 供应链风险 +（有 lock 时）完整性校验。
 */
export async function attestPackage(targetPath: string): Promise<AttestResult> {
  const resolved = path.resolve(targetPath);
  const contents = await readPackageContents(resolved);

  const manifestBuf = contents.files.get('manifest.resolved.json');
  if (!manifestBuf) {
    throw new Error(`ATTEST_PACKAGE_INVALID: ${resolved} 缺少 manifest.resolved.json，不是可审计的安装包`);
  }
  let manifest: AgentDockManifestV3;
  try {
    manifest = JSON.parse(manifestBuf.toString('utf8')) as AgentDockManifestV3;
  } catch (error) {
    throw new Error(`ATTEST_PACKAGE_INVALID: manifest.resolved.json 不是合法 JSON（${(error as Error).message}）`);
  }

  const assets = summarizeAssets(manifest);
  const collector = createRiskCollector();

  const placeholders = new Set<string>();
  const placeholderPattern = /\{\{(AGENTDOCK_[A-Z0-9_]+)\}\}/g;
  const leaks: { file: string; count: number }[] = [];
  const textNpxFiles = new Set<string>();
  let textNpxHits = 0;

  for (const [rel, data] of contents.files) {
    if (!rel.startsWith('payload/')) {
      continue;
    }
    const text = decodeText(data);
    if (text === null) {
      continue;
    }

    for (const match of text.matchAll(placeholderPattern)) {
      placeholders.add(match[1]);
    }

    const found = findSecretLeaks(text);
    if (found.length > 0) {
      leaks.push({ file: rel, count: found.length });
    }

    inspectStructuredFile(rel, text, (risk) => collector.add(risk));

    const textSpecs = collectTextNpxSpecs(text);
    if (textSpecs.length > 0) {
      textNpxHits += textSpecs.length;
      textNpxFiles.add(rel);
    }
  }

  if (textNpxHits > 0) {
    const files = [...textNpxFiles];
    const sample = files.slice(0, 3).join(', ');
    collector.add({
      level: 'medium',
      id: 'unpinned-npx-text',
      message: `${files.length} 个技能/脚本文本中出现 ${textNpxHits} 处 \`npx -y\` 未固定版本命令（多为文档示例；若会被执行请固定版本）`,
      evidence: files.length > 3 ? `${sample} 等 ${files.length} 个文件` : sample,
    });
  }

  for (const asset of assets) {
    const hooks = asset.counts.hooks ?? 0;
    if (hooks > 0) {
      collector.add({
        level: 'medium',
        id: 'hooks',
        message: `${asset.agent} 包含 ${hooks} 个 hook 定义，安装后会执行本地命令，请逐条审阅`,
        evidence: asset.agent,
      });
    }
  }

  const lockPresent = contents.files.has(PACKAGE_LOCK_FILENAME);
  let integrity: AttestIntegrity = {
    lockPresent,
    verified: false,
    missing: 0,
    modified: 0,
    extra: 0,
    signaturePresent: false,
    signatureValid: false,
  };
  if (lockPresent) {
    try {
      const verify: VerifyResult = await verifyPackage(resolved, false);
      integrity = {
        lockPresent: true,
        verified: verify.ok,
        missing: verify.missing.length,
        modified: verify.modified.length,
        extra: verify.extra.length,
        signaturePresent: verify.signature.present,
        signatureValid: verify.signature.valid,
      };
      if (verify.signature.present && !verify.signature.valid) {
        collector.add({
          level: 'high',
          id: 'signature-invalid',
          message: '包签名校验失败（签名与 lock 不匹配，或使用了非预期的签名文件）',
          evidence: verify.signature.error,
        });
      } else if (!verify.ok) {
        collector.add({
          level: 'high',
          id: 'integrity-mismatch',
          message: '包内容与 agentdock.lock.json 不一致（缺失或哈希不符）',
          evidence: `missing=${verify.missing.length}, modified=${verify.modified.length}, lockCorrupt=${verify.lockCorrupt}`,
        });
      }
    } catch (error) {
      integrity = {
        lockPresent: true,
        verified: false,
        missing: 0,
        modified: 0,
        extra: 0,
        signaturePresent: false,
        signatureValid: false,
        error: (error as Error).message,
      };
      collector.add({
        level: 'high',
        id: 'integrity-invalid',
        message: 'agentdock.lock.json 无法解析或不完整',
        evidence: (error as Error).message,
      });
    }
  }

  const risks = collector.list();
  const summary = {
    high: risks.filter((risk) => risk.level === 'high').length,
    medium: risks.filter((risk) => risk.level === 'medium').length,
    low: risks.filter((risk) => risk.level === 'low').length,
  };

  if (leaks.length > 0) {
    const sample = leaks.slice(0, 3).map((leak) => `${leak.file}(${leak.count})`).join(', ');
    // 放在 risks 之后重新汇总，保证 summary 与列表一致。
    risks.unshift({
      level: 'high',
      id: 'package-leak',
      message: `包内发现 ${leaks.length} 个文件含疑似真实令牌（应在交付前修复）`,
      evidence: sample,
    });
    summary.high += 1;
  }

  return {
    packagePath: resolved,
    manifestVersion: typeof manifest.version === 'number' ? manifest.version : null,
    assets,
    secrets: {
      placeholders: placeholders.size,
      envExample: contents.files.has('.env.example'),
      leaks,
    },
    integrity,
    risks,
    summary,
  };
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** 中文 Markdown 审计清单（面向安全 / 合规验收）。 */
export function renderAttestMarkdown(result: AttestResult): string {
  const lines: string[] = [];
  lines.push('# AgentDock 交付审计清单', '');
  lines.push(`- 交付包：${result.packagePath}`);
  lines.push(`- 生成时间：${new Date().toISOString()}`);
  lines.push(`- 工具版本：agentdock v${packageJson.version}`);
  lines.push(`- manifest 版本：${result.manifestVersion ?? '未知'}`);
  lines.push('');

  lines.push('## 1. 资产清单', '');
  lines.push('| 助手 | MCP | Skill | Agent | Plugin | Hook | Memory | Settings | 合计 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const asset of result.assets) {
    const cells = CATEGORIES.map((category) => String(asset.counts[category] ?? 0));
    lines.push(`| ${asset.agent} | ${cells.join(' | ')} | ${asset.total} |`);
  }
  if (result.assets.length === 0) {
    lines.push('| （无资产） | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |');
  }
  lines.push('');

  lines.push('## 2. 密钥处理', '');
  lines.push(`- 占位符：${result.secrets.placeholders} 个 \`{{AGENTDOCK_*}}\`（真实值不随包交付，需在目标机 .env 填值）`);
  lines.push(`- \`.env.example\`：${result.secrets.envExample ? '已生成' : '未生成'}`);
  if (result.secrets.leaks.length === 0) {
    lines.push('- 包内疑似真实令牌：0 处');
  } else {
    lines.push(`- 包内疑似真实令牌：${result.secrets.leaks.length} 个文件！`);
    for (const leak of result.secrets.leaks.slice(0, 10)) {
      lines.push(`  - \`${leak.file}\`：${leak.count} 处`);
    }
  }
  lines.push('');

  lines.push('## 3. 完整性', '');
  if (!result.integrity.lockPresent) {
    lines.push('- 未提供 `agentdock.lock.json`（无法校验包内容，建议用 `agentdock pack` 生成）');
  } else if (result.integrity.verified) {
    lines.push('- `agentdock.lock.json`：校验通过');
    lines.push(`- 多余文件：${result.integrity.extra} 个（仅提示，不参与哈希）`);
  } else {
    lines.push('- `agentdock.lock.json`：校验失败');
    lines.push(`- 缺失 ${result.integrity.missing} 个 / 哈希不符 ${result.integrity.modified} 个`);
    if (result.integrity.error) {
      lines.push(`- 错误：${result.integrity.error}`);
    }
  }
  if (result.integrity.signaturePresent) {
    lines.push(`- 签名：${result.integrity.signatureValid ? '校验通过' : '校验失败'}`);
  }
  lines.push('');

  lines.push('## 4. 供应链风险', '');
  if (result.risks.length === 0) {
    lines.push('未发现已知风险项（未固定版本的远程执行、hook shell、过宽权限）。');
  } else {
    lines.push('| 级别 | 项目 | 说明 | 证据 |');
    lines.push('| --- | --- | --- | --- |');
    for (const risk of result.risks) {
      lines.push(
        `| ${LEVEL_LABEL[risk.level]} | ${risk.id} | ${escapeCell(risk.message)} | ${escapeCell(risk.evidence ?? '')} |`,
      );
    }
  }
  lines.push('');

  lines.push('## 5. 结论', '');
  lines.push(`- 高风险 ${result.summary.high} 项 / 中风险 ${result.summary.medium} 项 / 低风险 ${result.summary.low} 项`);
  lines.push(
    result.summary.high > 0
      ? '- 结论：**存在高风险项**，建议修复后再交付（可加 `--strict` 让 CI 直接失败）。'
      : '- 结论：未发现高风险项。',
  );

  return `${lines.join('\n')}\n`;
}
