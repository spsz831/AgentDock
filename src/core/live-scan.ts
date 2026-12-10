/**
 * 单次分析内核：同一进程内，每个工具只扫描一次。
 *
 * 之前 `report` 会先跑 `doctor`（内部各自 scan 一遍），再为"清单"重新 scan 一遍：
 * 同一份配置被读两次，两次结果还可能因为期间文件被改而不一致。
 * 这里用一个按工具 id 记忆化的缓存，让 doctor / report（以及后续命令）共享同一份扫描结果。
 */
import { scanClaude, type ScanResult } from '../scanners/claude-scanner';
import { scanCodex } from '../scanners/codex-scanner';
import { scanAgentSemantic } from '../scanners/semantic-scanner';
import { agentSemanticProfile } from '../agents/semantic';

export type LiveScanResult = ScanResult & { skipped: string[]; notes: string[] };

export interface ScanCache {
  /** 扫描某个工具；同一实例内重复调用只真正执行一次。 */
  scan(agentId: string): Promise<LiveScanResult | null>;
  /** 将脏数据写入磁盘。无脏数据时为空操作。 */
  persist(): Promise<void>;
}

/** 内存缓存：始终执行 scanFn，不读不写磁盘。用于 `--no-cache` 或单进程场景。 */
export class NullScanCache implements ScanCache {
  constructor(private readonly scanFn: (agentId: string) => Promise<LiveScanResult | null>) {}
  async scan(agentId: string): Promise<LiveScanResult | null> {
    return this.scanFn(agentId);
  }
  async persist(): Promise<void> {
    return;
  }
}

/** 按工具 id 分发到对应扫描器（与 scan.ts 逻辑保持一致）。 */
export async function scanAgentById(root: string, agentId: string): Promise<LiveScanResult | null> {
  if (agentId === 'claude') {
    return scanClaude(root) as Promise<LiveScanResult>;
  }
  if (agentId === 'codex') {
    return scanCodex(root) as Promise<LiveScanResult>;
  }
  const profile = agentSemanticProfile(agentId);
  if (!profile) {
    return null;
  }
  return scanAgentSemantic(root, profile, agentId) as Promise<LiveScanResult>;
}

export type { ScanResult };