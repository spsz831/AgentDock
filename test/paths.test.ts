import { describe, expect, it } from 'vitest';
import { agentConfigFiles, resolveAgentAdapter } from '../src/agents/registry';

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';
const appRoot = isWin ? 'AppData/Roaming' : isMac ? 'Library/Application Support' : '.config';

describe('跨平台安装路径（Windows / macOS / Linux）', () => {
  it('Goose / Zed / Amp 按官方平台约定落盘', () => {
    const goose = agentConfigFiles('goose').map((file) => file.relPath);
    expect(goose).toContain(isWin
      ? 'AppData/Roaming/Block/goose/config/config.yaml'
      : '.config/goose/config.yaml');

    const zed = agentConfigFiles('zed').map((file) => file.relPath);
    expect(zed).toContain(isWin
      ? 'AppData/Roaming/Zed/settings.json'
      : '.config/zed/settings.json');

    const amp = agentConfigFiles('amp').map((file) => file.relPath);
    expect(amp).toContain(isWin
      ? 'AppData/Roaming/amp/settings.json'
      : '.config/amp/settings.json');
  });

  it('Claude Desktop 使用平台应用数据目录', () => {
    const paths = agentConfigFiles('claude-desktop').map((file) => file.relPath);
    expect(paths).toContain(`${appRoot}/Claude/claude_desktop_config.json`);
  });

  it('VS Code 系工具统一使用 <AppData>/<产品>/User 目录', () => {
    for (const agent of ['trae', 'qoder', 'copilot', 'cline', 'roo-code', 'kilo-code', 'void', 'pearai']) {
      const paths = agentConfigFiles(agent).map((file) => file.relPath);
      const userPaths = paths.filter((relPath) => relPath.includes('/User/') || relPath.includes('/globalStorage/'));
      expect(userPaths.length, `${agent} 未声明 VS Code User 目录`).toBeGreaterThan(0);
      for (const relPath of userPaths) {
        expect(relPath.startsWith(`${appRoot}/`), `${agent} 路径不在平台应用数据目录：${relPath}`).toBe(true);
      }
    }
  });

  it('Kimi / iFlow 使用官方用户级目录', () => {
    expect(agentConfigFiles('kimi')).toContainEqual({ relPath: '.kimi-code/config.toml', kind: 'toml' });
    expect(agentConfigFiles('iflow')).toContainEqual({ relPath: '.iflow/mcp/config.json', kind: 'json' });
  });

  it('Copilot 自动生成的 config.json 允许注释（JSONC）', () => {
    expect(agentConfigFiles('copilot')).toContainEqual({ relPath: '.copilot/config.json', kind: 'jsonc' });
  });

  it('WorkBuddy 使用官方用户级 ~/.workbuddy 目录', () => {
    expect(agentConfigFiles('workbuddy')).toContainEqual({ relPath: '.workbuddy/mcp.json', kind: 'json' });
    expect(agentConfigFiles('workbuddy')).toContainEqual({ relPath: '.workbuddy/settings.json', kind: 'json' });
    expect(resolveAgentAdapter('workbuddy')?.aliases).toContain('work-buddy');
  });

  it('omp 使用官方用户级目录 ~/.omp/agent', () => {
    const paths = agentConfigFiles('omp').map((file) => file.relPath);
    expect(paths).toContain('.omp/agent/config.yml');
    expect(paths).toContain('.omp/agent/models.yml');
    expect(paths).toContain('.omp/agent/mcp.json');
  });

  it('Pi 使用官方用户级目录 ~/.pi/agent', () => {
    const paths = agentConfigFiles('pi').map((file) => file.relPath);
    expect(paths).toEqual([
      '.pi/agent/settings.json',
      '.pi/agent/mcp.json',
      '.pi/agent/models.json',
    ]);
  });
});
