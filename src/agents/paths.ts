/**
 * 注册表与语义层共用的路径辅助函数。
 *
 * 单独成文件是为了避免 `registry.ts ↔ semantic.ts` 的运行时循环依赖：
 * 语义注册表需要平台路径，注册表的安装检测又需要语义目录。
 */

/** Windows 使用 AppData/Roaming，macOS 使用 Library/Application Support，Linux 使用 XDG .config。 */
export function appDataDir(): string {
  if (process.platform === 'win32') return 'AppData/Roaming';
  if (process.platform === 'darwin') return 'Library/Application Support';
  return '.config';
}

export function joinRel(...parts: string[]): string {
  return parts.join('/');
}

export function vsCodeUser(appName: string): string {
  return joinRel(appDataDir(), appName, 'User');
}
