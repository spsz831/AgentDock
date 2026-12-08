import os from 'node:os';
import { createSnapshot } from '../core/snapshot';
import { applyFixPlan, runFix, type FixItem } from '../core/fix';
import type { CommandResult, ParsedCliOptions } from '../manifest/types';
import { toJsonLine } from '../utils/command-json';

function itemLine(item: FixItem, root: string): string[] {
  const displayPath = item.absPath.startsWith(root)
    ? `~${item.absPath.slice(root.length)}`
    : item.absPath;
  const head = `  ${displayPath}  ${item.serverName}`;
  switch (item.status) {
    case 'resolved':
      return [`    ${item.spec} → ${item.pinnedSpec}`];
    case 'applied':
      return [`    ${item.spec} → ${item.pinnedSpec}（已写入，替换 ${item.replacementCount} 处）`];
    case 'offline':
      return [head, `    ⚠ 无法获取 ${item.type === 'npx' ? 'npm' : 'PyPI'} 最新版本（网络不可达），已跳过；稍后重试或手动固定版本。`];
    case 'needs-manual':
      return [head, `    ⚠ 该文件中匹配到 ${item.replacementCount ?? 0} 处，与预期不符（可能出现在注释或其他结构中），请手动固定版本。`];
    default:
      return [];
  }
}

export async function runFixCommand(options: ParsedCliOptions = {}): Promise<CommandResult> {
  const agent = options.agent ?? 'all';
  const root = options.root ?? os.homedir();
  const apply = options.apply === true;

  try {
    let plan = await runFix(root, agent, false);
    let snapshotId: string | undefined;
    const toApply = plan.items.filter((item) => item.status === 'resolved');
    if (apply && toApply.length > 0) {
      // Snapshot before any writes; keep it unredacted so restore is byte faithful.
      const snapshot = await createSnapshot({ root, agent, redact: false });
      snapshotId = snapshot.id;
      plan = await applyFixPlan(plan.items);
    }

    if (options.json === true) {
      return {
        exitCode: plan.items.every((item) => item.status !== 'offline' && item.status !== 'needs-manual') ? 0 : 1,
        stdout: [toJsonLine('fix', true, { agent, apply, items: plan.items }, [])],
        stderr: [],
      };
    }

    if (plan.items.length === 0) {
      return {
        exitCode: 0,
        stdout: ['未发现需要固定版本的 npx / uvx 配置，环境已是最新。'],
        stderr: [],
      };
    }

    const byAgent = new Map<string, FixItem[]>();
    for (const item of plan.items) {
      const list = byAgent.get(item.agent) ?? [];
      list.push(item);
      byAgent.set(item.agent, list);
    }

    const lines: string[] = [];
    for (const [agentId, items] of byAgent) {
      lines.push(`发现 ${items.length} 处未固定版本（${items[0].displayName}）：`);
      for (const item of items) {
        lines.push(...itemLine(item, root));
      }
    }

    if (apply) {
      const failed = plan.items.filter((item) => item.status === 'offline' || item.status === 'needs-manual');
      const applied = plan.items.filter((item) => item.status === 'applied');
      lines.push('');
      lines.push(`完成：写入 ${applied.length} 处${failed.length ? `，跳过 ${failed.length} 处（见上方说明）` : ''}。`);
      if (snapshotId) {
        lines.push(`已自动创建配置快照 ${snapshotId}；如需回滚，运行 agentdock restore --snapshot ${snapshotId} --apply。`);
      }
      lines.push('复跑 `agentdock report` 可看到供应链警告消除。');
      return { exitCode: failed.length ? 1 : 0, stdout: lines, stderr: [] };
    }

    lines.push('');
    lines.push(`预览完成（未写入），共 ${plan.items.length} 处。`);
    lines.push('执行 `agentdock fix --apply` 自动写入；写入前会自动创建快照，输出中会显示对应的回滚命令。');
    return { exitCode: 0, stdout: lines, stderr: [] };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { exitCode: 2, stdout: [], stderr: [message] };
  }
}
