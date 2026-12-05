import os from 'node:os';
import path from 'node:path';

/**
 * e2e 写路径守卫（把"绝不写真实用户目录"固化成 CI 断言）。
 * 所有测试 / 验证脚本在启动时登记写入目标，任何不在系统临时目录内的
 * 路径都会直接失败，而不是等到覆盖了真实配置才发现。
 */

export function assertTempPath(target: string, label: string): void {
  const tempRoot = path.resolve(os.tmpdir());
  const absolute = path.resolve(target);
  const relative = path.relative(tempRoot, absolute);
  if (relative === '') {
    return;
  }
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(
      `[E2E GUARD] ${label} 不在临时目录内：${absolute}（临时根 ${tempRoot}）。`
      + '测试/验证脚本必须先打印目标路径，并确保所有写入都发生在临时目录下。',
    );
  }
}

/** 打印并断言全部写入目标，便于在 CI 日志里确认没有指向真实目录。 */
export function printTargets(targets: Record<string, string>): void {
  console.log('[E2E] 写入目标：');
  for (const [label, target] of Object.entries(targets)) {
    assertTempPath(target, label);
    console.log(`  ${label}: ${target}`);
  }
}

/** 测试用：判断路径是否位于系统临时目录内（不抛错）。 */
export function isTempPath(target: string): boolean {
  try {
    assertTempPath(target, 'path');
    return true;
  } catch {
    return false;
  }
}
