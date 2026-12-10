import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import {
  createSecretKeyRegistry,
  findSecretLeaks,
  injectSecretsInText,
  maskSecretsInPlace,
  maskSecretsInText,
  renderEnvExample,
  type AllocatedSecretKey,
  type FreeTextSecret,
} from '../scanners/sensitive';
import {
  acquireLock,
  copyFileSafe,
  ensureDirectory,
  isBinaryPath,
  isRegenerableEntry,
  looksBinary,
  mapWithConcurrency,
  pathExists,
  releaseLock,
  writeJsonFile,
  writeTextFile,
} from '../utils/fs';
import type { AgentDockManifestV3, AgentDomain, DomainEntry } from '../manifest/types';
import type { Dirent } from 'node:fs';
import { PACKAGE_FORMAT_VERSION } from '../constants/format-versions';
import { kindFromPath, parseStructured, stringifyStructured } from '../utils/config-format';
import type { InstallPlan, InstallPlanEntry } from './exporter';

export interface ScanExportOptions {
  /** Path to a v3 scan manifest (`agentdock.scan.yml`). */
  scanManifestPath: string;
  /** Output package directory. */
  out: string;
  /** Optional `.env` with real secret values to re-inject into masked content. */
  env?: string;
  overwrite?: boolean;
}

export interface ScanExportResult {
  outputPath: string;
  snapshotPath: string;
  installPlanPath: string;
}

function* iterEntries(domain: AgentDomain): Generator<DomainEntry> {
  yield* domain.mcp;
  yield* domain.skills;
  yield* domain.agents;
  yield* domain.plugins;
  yield* domain.hooks;
  yield* domain.memory;
  yield* domain.settings;
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join(path.posix.sep);
}

function parseEnv(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eq = line.indexOf('=');
    if (eq === -1) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

/**
 * Recover the scanned home directory from entry paths. All entries share the same
 * home; we take the parent of the `.claude` (or `.codex`) segment, or of
 * `.claude.json`.
 */
function deriveScanRoot(manifest: AgentDockManifestV3): string {
  for (const domain of Object.values(manifest.agents)) {
    if (!domain) {
      continue;
    }
    for (const entry of iterEntries(domain)) {
      // 有新版本 manifest 直接记录的主目录则优先使用；
      // 空环境（没有任何条目）仍然报错，避免产出一个无内容的空包。
      if (manifest.scanRoot) {
        return manifest.scanRoot;
      }
      const parts = entry.path.split(path.sep);
      const idxClaude = parts.indexOf('.claude');
      if (idxClaude >= 0) {
        return parts.slice(0, idxClaude).join(path.sep) || path.sep;
      }
      const idxCodex = parts.indexOf('.codex');
      if (idxCodex >= 0) {
        return parts.slice(0, idxCodex).join(path.sep) || path.sep;
      }
      if (path.basename(entry.path) === '.claude.json') {
        return path.dirname(entry.path);
      }
    }
  }
  throw new Error('SCAN_EXPORT_NO_ROOT: cannot derive home root from scanned entries');
}

/**
 * Build an installable package from a v3 scan manifest. Produces the exact layout
 * `install` already consumes (manifest.resolved.json + meta/install-plan.json +
 * payload/sources/*), so the hardened installer works unchanged.
 *
 * Secrets are masked by default (`{{KEY}}` placeholders); pass `--env` to re-inject
 * real values. MCP servers are aggregated into a single `.claude.json` payload
 * (mcpServers only) — restoring to a fresh/target machine is the intended use.
 */
export async function exportFromScan(options: ScanExportOptions): Promise<ScanExportResult> {
  const manifestPath = path.resolve(options.scanManifestPath);
  const raw = await fs.readFile(manifestPath, 'utf8');
  const manifest = YAML.parse(raw) as AgentDockManifestV3;
  if (manifest.version !== 3) {
    throw new Error(`SCAN_EXPORT_UNSUPPORTED: expected v3 scan manifest, got version ${manifest.version}`);
  }

  const scanRoot = deriveScanRoot(manifest);
  const env = options.env ? parseEnv(await fs.readFile(options.env, 'utf8')) : undefined;

  const outputPath = path.resolve(options.out);
  await ensureDirectory(outputPath);
  const lockPath = path.join(outputPath, '.agentdock-scan-export.lock');
  const lockHandle = await acquireLock(lockPath);
  try {
    const payloadSourcesRoot = path.join(outputPath, 'payload', 'sources');
    await ensureDirectory(payloadSourcesRoot);

    const sources: InstallPlanEntry[] = [];
    const freeTextSecrets: FreeTextSecret[] = [];
    // 一次导出共享同一占位符键分配表：同名 leaf 键同值共享、异值 _2/_3 消歧。
    const secretKeyRegistry = createSecretKeyRegistry();
    const structuredSecrets = new Map<string, AllocatedSecretKey>();
    const recordAllocated = (items: AllocatedSecretKey[]): void => {
      for (const item of items) {
        if (!structuredSecrets.has(item.key)) {
          structuredSecrets.set(item.key, item);
        }
      }
    };
    const toFrom = (diskRel: string): string => `payload/sources/${diskRel}`;

    const COPY_CONCURRENCY = 8;

    /** 按字节直拷（目标目录先建好）；目录 payload 本来就不是原子写，与 fs.cp 行为一致。 */
    async function copyFilePlain(source: string, target: string): Promise<void> {
      await ensureDirectory(path.dirname(target));
      await fs.copyFile(source, target);
    }

    /**
     * 单遍复制：边读边判断"文本还是二进制"，需要打码（或注入 env）才改写，
     * 其余直接按字节复制。
     *
     * 之前是"整树复制 + 再遍历读一遍打码"，在 Windows 上第二次全量读取
     * （5.4k 新建文件、200+ MB）往往比复制本身还慢；顺带跳过可再生产物
     * （.git / node_modules / __pycache__ / *.pyc），减少包体积与每文件开销。
     */
    async function copyDirectoryMasked(sourceRoot: string, targetRoot: string, agent: string): Promise<void> {
      const files: { abs: string; rel: string }[] = [];
      const visited = new Set<string>();

      async function walk(dir: string, relBase: string): Promise<void> {
        let realDir: string;
        try {
          realDir = await fs.realpath(dir);
        } catch {
          return;
        }
        if (visited.has(realDir)) {
          return; // 符号链接成环
        }
        visited.add(realDir);

        let entries: Dirent[];
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const abs = path.join(dir, entry.name);
          const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            if (isRegenerableEntry(entry.name, true)) {
              continue;
            }
            await walk(abs, rel);
            continue;
          }
          if (entry.isSymbolicLink()) {
            // 与原实现（fs.cp dereference:true）一致：跟随链接，目录继续下钻。
            let stat;
            try {
              stat = await fs.stat(abs);
            } catch {
              continue;
            }
            if (stat.isDirectory()) {
              await walk(abs, rel);
              continue;
            }
          }
          if (isRegenerableEntry(entry.name, false)) {
            continue;
          }
          files.push({ abs, rel });
        }
      }

      await walk(sourceRoot, '');

      await mapWithConcurrency(files, COPY_CONCURRENCY, async ({ abs, rel }) => {
        const target = path.join(targetRoot, rel);
        if (isBinaryPath(abs)) {
          await copyFilePlain(abs, target);
          return;
        }
        let buffer: Buffer;
        try {
          buffer = await fs.readFile(abs);
        } catch {
          return;
        }
        if (looksBinary(buffer)) {
          await copyFilePlain(abs, target);
          return;
        }
        const content = buffer.toString('utf8');
        const hasLeak = findSecretLeaks(content).length > 0;
        const hasPlaceholder = env ? /\{\{AGENTDOCK_[A-Z0-9_]+\}\}/.test(content) : false;
        if (!hasLeak && !hasPlaceholder) {
          await copyFilePlain(abs, target);
          return;
        }
        const out = env
          ? injectSecretsInText(maskSecretsInText(content, agent, freeTextSecrets), env)
          : maskSecretsInText(content, agent, freeTextSecrets);
        await writeTextFile(target, out);
      });
    }

    for (const [agentName, domain] of Object.entries(manifest.agents) as [string, AgentDomain | undefined][]) {
      if (!domain) {
        continue;
      }
      const agent = agentName;
      const legacy = agent === 'claude' || agent === 'codex';

      // --- Claude MCP: aggregate all captured servers into one .claude.json payload ---
      // 其余工具的 MCP 已包含在其 settings 配置文件里（整文件合并），无需单独聚合。
      if (agent === 'claude' && domain.mcp.length > 0) {
        const claudeJsonPath = domain.mcp[0].path;
        if (!(await pathExists(claudeJsonPath))) {
          throw new Error(`SCAN_EXPORT_MISSING_SOURCE: ${claudeJsonPath} (scanned but no longer present)`);
        }
        const claudeJson = JSON.parse(await fs.readFile(claudeJsonPath, 'utf8')) as {
          mcpServers?: Record<string, unknown>;
        };
        const merged = { mcpServers: {} as Record<string, unknown> };
        for (const entry of domain.mcp) {
          const name = (entry.ref ?? '').split('mcpServers.')[1];
          if (!name) {
            continue;
          }
          const def = claudeJson.mcpServers?.[name];
          if (def == null) {
            continue;
          }
          const cloned = JSON.parse(JSON.stringify(def));
          recordAllocated(maskSecretsInPlace(cloned, `${claudeJsonPath}#mcpServers.${name}`, agent, env, undefined, secretKeyRegistry));
          merged.mcpServers[name] = cloned;
        }
        const diskRel = '.agentdock-mcp.json';
        const content = JSON.stringify(merged, null, 2);
        await writeTextFile(path.join(payloadSourcesRoot, diskRel), content);
        // `merge: true` → installer deep-merges this JSON into the target's
        // existing file (preserving other top-level keys / other mcpServers)
        // instead of overwriting it. Makes `install` safe on a machine
        // that already has a `.claude.json`.
        sources.push({ id: `${agent}-mcp-merged`, kind: 'file', from: toFrom(diskRel), to: '.claude.json', merge: true });
      }

      // --- Everything else ---
      for (const entry of iterEntries(domain)) {
        if (entry.kind === 'mcp') {
          continue; // Claude 已在上方聚合；其他工具随 settings 配置文件迁移
        }
        if (!(await pathExists(entry.path))) {
          throw new Error(`SCAN_EXPORT_MISSING_SOURCE: ${entry.path} (scanned but no longer present)`);
        }
        const rel = toPosix(path.relative(scanRoot, entry.path));
        const stat = await fs.stat(entry.path);
        const kind: 'file' | 'directory' = stat.isDirectory() ? 'directory' : 'file';
        const targetDisk = path.join(payloadSourcesRoot, rel);

        let merge: boolean | undefined;
        let mergeKeys: string[] | undefined;

        if (kind === 'directory') {
          // 单遍复制：文本文件边读边打码（或注入 env），二进制与干净文件按字节直拷；
          // 顺带跳过 .git / node_modules / __pycache__ 等可再生产物。
          await copyDirectoryMasked(entry.path, targetDisk, agent);
        } else if (entry.kind === 'settings') {
          const format = kindFromPath(entry.path);
          if (format === 'text') {
            await copyFileSafe(entry.path, targetDisk);
          } else {
            try {
              const parsed = parseStructured(format, await fs.readFile(entry.path, 'utf8'));
              recordAllocated(maskSecretsInPlace(parsed, entry.path, agent, env, undefined, secretKeyRegistry));
              await writeTextFile(targetDisk, stringifyStructured(format, parsed));
            } catch (parseErr) {
              // 解析失败：按原样复制，export 不崩溃；doctor 仍会检查机密泄露。
              await copyFileSafe(entry.path, targetDisk);
              console.warn(
                `[agentdock] 警告：无法解析 ${entry.path}（${String((parseErr as Error).message)}），已按原样复制（机密未脱敏，请用 doctor 检查）`,
              );
            }
            if (legacy) {
              // Codex config.toml 只合并 mcp_servers，保留目标机自己的 model/provider。
              if (format === 'toml') {
                merge = true;
                mergeKeys = ['mcp_servers'];
              }
            } else {
              // 其他工具：整个配置文件深合并（目标已有键保留，本机配置覆盖同名键），
              // 这样 MCP 与模型 / 供应商设置一起迁移，且不破坏目标机原有配置。
              merge = true;
            }
          }
        } else {
          // skill .md / agent .md / plugin json / hook script / memory md:
          // mask (or re-inject when `env` is set) any leaked secret tokens
          // so plaintext never rides into the package. Clean files (no leak,
          // no placeholder) are copied verbatim.
          let content: string;
          try {
            content = await fs.readFile(entry.path, 'utf8');
          } catch {
            await copyFileSafe(entry.path, targetDisk);
            continue;
          }
          const hasLeak = findSecretLeaks(content).length > 0;
          const hasPlaceholder = env ? /\{\{AGENTDOCK_[A-Z0-9_]+\}\}/.test(content) : false;
          if (!hasLeak && !hasPlaceholder) {
            await copyFileSafe(entry.path, targetDisk);
          } else {
            const out = env
              ? injectSecretsInText(maskSecretsInText(content, agent, freeTextSecrets), env)
              : maskSecretsInText(content, agent, freeTextSecrets);
            await writeTextFile(targetDisk, out);
          }
        }

        sources.push({ id: entry.id, kind, from: toFrom(rel), to: rel, merge, mergeKeys });
      }
    }

    const installPlan: InstallPlan = {
      overwrite: options.overwrite ?? false,
      sources,
      templates: [],
    };

    const snapshotPath = path.join(outputPath, 'manifest.resolved.json');
    const installPlanPath = path.join(outputPath, 'meta', 'install-plan.json');
    const packageMetadataPath = path.join(outputPath, 'package.json');
    const envExamplePath = path.join(outputPath, '.env.example');

    // Free-text secrets discovered during export are folded into the resolved
    // manifest + the package's own `.env.example` so `--env` re-injection
    // and `doctor --package` stay consistent end-to-end.
    //
    // Structured keys come from the export-side allocation table (source of
    // truth for the actual `{{...}}` placeholders written into the payload),
    // which disambiguates same-name leaf keys across MCP servers / settings.
    const augmentedSecrets = [
      ...[...structuredSecrets.values()].map((item) => ({
        key: item.key,
        source: item.source,
        sample: item.sample,
      })),
      ...freeTextSecrets.map((secret) => ({
        key: secret.key,
        source: secret.source,
        sample: secret.sample,
      })),
    ];
    const resolvedManifest: AgentDockManifestV3 = {
      ...manifest,
      secrets: augmentedSecrets,
    };

    await writeJsonFile(snapshotPath, resolvedManifest);
    await writeJsonFile(installPlanPath, installPlan);
    await writeJsonFile(packageMetadataPath, {
      name: 'agentdock-scan-package',
      version: '1.0.0',
      formatVersion: PACKAGE_FORMAT_VERSION,
      project: manifest.project.name,
      manifestVersion: 3,
    });
    await writeTextFile(envExamplePath, renderEnvExample(augmentedSecrets));

    return { outputPath, snapshotPath, installPlanPath };
  } finally {
    await releaseLock(lockHandle, lockPath);
  }
}
