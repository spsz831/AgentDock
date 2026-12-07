/**
 * AI 编程工具适配器注册表（v1.3）。
 *
 * 目标：把「文件级能力」（snapshot / diff / restore / history / recover /
 * doctor 配置基线）从硬编码的 claude / codex 扩展为按工具注册表自动覆盖。
 * 每个适配器只声明自己的配置文件位置与关键配置项，命令层不再判断具体工具。
 *
 * 路径约定：统一使用相对用户主目录的 `/` 分隔路径（Windows 的
 * `AppData/Roaming` 与 macOS 的 `Library/Application Support` 都在主目录内），
 * 这样快照与恢复仍受 `safeResolveWithin(root)` 保护，不会写到家目录之外。
 */

import path from 'node:path';
import { pathExists } from '../utils/fs';
import { appDataDir, joinRel, vsCodeUser } from './paths';
import { agentSemanticProfile, semanticPaths } from './semantic';

export type AgentConfigKind = 'json' | 'jsonc' | 'yaml' | 'toml' | 'text';

/**
 * 路径可信度：
 * - confirmed：官方文档 + 本机/CI 真实安装验证过；
 * - documented：按官方文档实现，尚未在真实安装上复验；
 * - experimental：路径为推断，需实测确认。
 */
export type AgentVerification = 'confirmed' | 'documented' | 'experimental';

export interface AgentConfigFile {
  /** 相对用户主目录的路径，统一 `/` 分隔。 */
  relPath: string;
  kind: AgentConfigKind;
}

export interface AgentAdapter {
  /** 稳定的工具 id，用于 `--agent` 与快照元数据。 */
  id: string;
  /** 兼容旧名称 / 常见写法（如 cursor → grok-build）。 */
  aliases: string[];
  displayName: string;
  /** 路径可信度；未声明时按 experimental 标记推导。 */
  verification?: AgentVerification;
  /** 官方文档 / 来源链接。 */
  docs?: string;
  /** 顶层配置项：相对快照消失时判为「关键配置被改写」。 */
  criticalKeys: string[];
  /** 可能承载 MCP 定义的顶层键（用于重复定义与供应链检查）。 */
  mcpKeys: string[];
  /** 该工具的关键配置文件；不存在时调用方自动跳过。 */
  configFiles(): AgentConfigFile[];
  /** 路径未完全证实，仅作可用性尝试。 */
  experimental?: boolean;
  /** 已知限制说明，展示在 `agentdock agents` 中。 */
  note?: string;
}

function json(relPath: string): AgentConfigFile {
  return { relPath, kind: 'json' };
}

function jsonc(relPath: string): AgentConfigFile {
  return { relPath, kind: 'jsonc' };
}

function yaml(relPath: string): AgentConfigFile {
  return { relPath, kind: 'yaml' };
}

function toml(relPath: string): AgentConfigFile {
  return { relPath, kind: 'toml' };
}

function text(relPath: string): AgentConfigFile {
  return { relPath, kind: 'text' };
}

export const AGENT_ADAPTERS: AgentAdapter[] = [
  {
    id: 'claude',
    aliases: ['claude-code', 'anthropic'],
    displayName: 'Claude Code',
    verification: 'confirmed',
    docs: 'https://docs.claude.com/en/docs/claude-code/settings',
    criticalKeys: ['model', 'modelPicker', 'mcpServers', 'env'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [
      json('.claude.json'),
      json('.claude/settings.json'),
      json('.claude/settings.local.json'),
    ],
  },
  {
    id: 'codex',
    aliases: ['openai-codex', 'codex-cli'],
    displayName: 'OpenAI Codex',
    verification: 'confirmed',
    docs: 'https://github.com/openai/codex',
    criticalKeys: ['model', 'model_providers', 'mcp_servers'],
    mcpKeys: ['mcp_servers'],
    configFiles: () => [toml('.codex/config.toml')],
  },
  {
    id: 'gemini',
    aliases: ['gemini-cli', 'google-gemini'],
    displayName: 'Gemini CLI',
    verification: 'confirmed',
    docs: 'https://geminicli.com/docs/get-started/configuration/',
    criticalKeys: ['model', 'mcpServers', 'selectedAuthType'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.gemini/settings.json'), text('.gemini/GEMINI.md')],
    note: '与 Antigravity 共用 ~/.gemini；本工具只认领 settings.json 与 GEMINI.md，按文件归属避免重复快照。',
  },
  {
    id: 'antigravity',
    aliases: ['antigravity-ide', 'google-antigravity'],
    displayName: 'Antigravity',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.gemini/config/mcp_config.json')],
    note: '工作区级 .agents/mcp_config.json 属于项目配置，不在主目录快照内。',
  },
  {
    id: 'opencode',
    aliases: ['open-code', 'sst-opencode'],
    displayName: 'OpenCode',
    verification: 'confirmed',
    docs: 'https://opencode.ai/docs/mcp-servers/',
    criticalKeys: ['model', 'provider', 'mcp', 'instructions'],
    mcpKeys: ['mcp'],
    configFiles: () => [
      jsonc('.config/opencode/opencode.json'),
      jsonc('.config/opencode/opencode.jsonc'),
      text('.config/opencode/AGENTS.md'),
    ],
  },
  {
    id: 'grok-build',
    aliases: ['cursor', 'grok', 'cursor-ide'],
    displayName: 'Grok Build（原 Cursor）',
    verification: 'confirmed',
    docs: 'https://cursor.com/docs/context/mcp',
    criticalKeys: ['mcpServers', 'model'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [
      json('.cursor/mcp.json'),
      json(joinRel(vsCodeUser('Cursor'), 'settings.json')),
    ],
    note: 'Cursor 已更名为 Grok Build；保留 ~/.cursor 旧目录与 Cursor 用户设置目录兼容。',
  },
  {
    id: 'trae',
    aliases: ['trae-cn', 'trae-ide'],
    displayName: 'TRAE',
    verification: 'confirmed',
    docs: 'https://docs.trae.ai/ide/add-mcp-servers',
    criticalKeys: ['model', 'mcp', 'mcpServers'],
    mcpKeys: ['mcpServers', 'mcp'],
    configFiles: () => [
      json(joinRel(vsCodeUser('Trae CN'), 'settings.json')),
      json(joinRel(vsCodeUser('Trae CN'), 'mcp.json')),
      json(joinRel(vsCodeUser('Trae'), 'settings.json')),
      json(joinRel(vsCodeUser('Trae'), 'mcp.json')),
    ],
    note: '同时探测 Trae CN 与 Trae 两个用户数据目录。',
  },
  {
    id: 'qoder',
    aliases: ['qoder-ide', 'qoder-cn', 'lingma', 'tongyi-lingma'],
    displayName: 'Qoder（含 Qoder CN / 通义灵码）',
    criticalKeys: ['model', 'mcpServers'],
    mcpKeys: ['mcpServers', 'mcp'],
    configFiles: () => [
      json(joinRel(vsCodeUser('Qoder'), 'settings.json')),
      json(joinRel(vsCodeUser('Qoder'), 'mcp.json')),
      json(joinRel(vsCodeUser('Qoder CN'), 'settings.json')),
      json(joinRel(vsCodeUser('Qoder CN'), 'mcp.json')),
      json(joinRel(vsCodeUser('Code'), 'globalStorage/alibaba-cloud.tongyi-lingma/settings.json')),
    ],
    experimental: true,
    note: 'Qoder CN 已由通义灵码更名；同时探测 Qoder / Qoder CN 用户目录与 VS Code 的 alibaba-cloud.tongyi-lingma 扩展目录，部分路径仍待全平台实测。',
  },
  {
    id: 'cline',
    aliases: ['claude-dev', 'cline-vscode'],
    displayName: 'Cline',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [
      json(joinRel(vsCodeUser('Code'), 'globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json')),
      json(joinRel(vsCodeUser('Code - Insiders'), 'globalStorage/saoudrizwan.claude-dev/settings/cline_mcp_settings.json')),
    ],
  },
  {
    id: 'windsurf',
    aliases: ['codeium-windsurf'],
    displayName: 'Windsurf',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.codeium/windsurf/mcp_config.json')],
  },
  {
    id: 'copilot',
    aliases: ['github-copilot', 'copilot-vscode'],
    displayName: 'GitHub Copilot',
    verification: 'confirmed',
    docs: 'https://docs.github.com/en/copilot/customizing-copilot/extending-copilot-chat-with-mcp',
    criticalKeys: ['mcp', 'mcpServers', 'github.copilot'],
    mcpKeys: ['mcp', 'mcpServers'],
    configFiles: () => [
      json(joinRel(vsCodeUser('Code'), 'settings.json')),
      json(joinRel(vsCodeUser('Code'), 'mcp.json')),
      json(joinRel(vsCodeUser('Code - Insiders'), 'settings.json')),
      jsonc('.copilot/config.json'),
      json('.copilot/settings.json'),
      json('.copilot/mcp-config.json'),
    ],
    note: '同时覆盖 VS Code 扩展与 GitHub Copilot CLI（~/.copilot）；仓库级 .github/copilot-instructions.md 与 .vscode/mcp.json 属于项目配置。',
  },
  {
    id: 'roo-code',
    aliases: ['roo', 'roocode', 'roo-cline'],
    displayName: 'Roo Code',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [
      json(joinRel(vsCodeUser('Code'), 'globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json')),
      json(joinRel(vsCodeUser('Code - Insiders'), 'globalStorage/rooveterinaryinc.roo-cline/settings/mcp_settings.json')),
      yaml(joinRel(vsCodeUser('Code'), 'globalStorage/rooveterinaryinc.roo-cline/settings/custom_modes.yaml')),
    ],
    note: 'Cline 生态分支；项目级 .roorules 与 .roo/ 不在主目录快照内。',
  },
  {
    id: 'kilo-code',
    aliases: ['kilo', 'kilocode'],
    displayName: 'Kilo Code',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [
      json(joinRel(vsCodeUser('Code'), 'globalStorage/kilocode.kilo-code/settings/mcp_settings.json')),
      json(joinRel(vsCodeUser('Code - Insiders'), 'globalStorage/kilocode.kilo-code/settings/mcp_settings.json')),
      yaml(joinRel(vsCodeUser('Code'), 'globalStorage/kilocode.kilo-code/settings/custom_modes.yaml')),
    ],
    note: 'Roo / Cline 生态分支；项目级 .kilocoderules 不在主目录快照内。',
  },
  {
    id: 'continue',
    aliases: ['continue-dev'],
    displayName: 'Continue',
    verification: 'confirmed',
    docs: 'https://docs.continue.dev/customize/deep-dives/mcp',
    criticalKeys: ['models', 'model', 'mcpServers', 'context'],
    mcpKeys: ['mcpServers', 'mcp'],
    configFiles: () => [
      yaml('.continue/config.yaml'),
      json('.continue/config.json'),
      yaml('.continue/permissions.yaml'),
    ],
    note: '新版使用 config.yaml；旧版 config.json 仍兼容读取。assistants/ 与 prompts/ 为目录，v1.4 再做语义化采集。',
  },
  {
    id: 'goose',
    aliases: ['block-goose'],
    displayName: 'Goose（Block）',
    criticalKeys: ['extensions', 'provider', 'model'],
    mcpKeys: ['extensions'],
    configFiles: () => (process.platform === 'win32'
      ? [
        yaml(joinRel(appDataDir(), 'Block', 'goose', 'config', 'config.yaml')),
        yaml(joinRel(appDataDir(), 'Block', 'goose', 'config', 'profiles.yaml')),
      ]
      : [
        yaml('.config/goose/config.yaml'),
        yaml('.config/goose/profiles.yaml'),
      ]),
    note: 'extensions 即 MCP；secrets 默认在系统钥匙串，不进入快照。',
  },
  {
    id: 'qwen',
    aliases: ['qwen-code', 'qwen-cli'],
    displayName: 'Qwen Code',
    verification: 'confirmed',
    docs: 'https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/',
    criticalKeys: ['model', 'mcpServers', 'selectedAuthType'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.qwen/settings.json'), text('.qwen/QWEN.md')],
    note: 'Gemini CLI 分支，配置结构与 Gemini CLI 基本一致。',
  },
  {
    id: 'kiro',
    aliases: ['aws-kiro'],
    displayName: 'Kiro（AWS）',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.kiro/settings/mcp.json')],
    note: '项目级 steering 规则（.kiro/steering/*.md）不在主目录快照内。',
  },
  {
    id: 'aider',
    aliases: ['aider-chat'],
    displayName: 'Aider',
    criticalKeys: ['model', 'openai-api-key', 'anthropic-api-key'],
    mcpKeys: [],
    configFiles: () => [yaml('.aider.conf.yml'), yaml('.aider.conf.yaml')],
    note: '无 MCP；密钥通常放在 .env / 环境变量，快照只保留配置结构。',
  },
  {
    id: 'zed',
    aliases: ['zed-ai', 'zed-editor'],
    displayName: 'Zed',
    criticalKeys: ['context_servers', 'language_models', 'assistant'],
    mcpKeys: ['context_servers'],
    configFiles: () => (process.platform === 'win32'
      ? [
        json(joinRel(appDataDir(), 'Zed', 'settings.json')),
        json('.config/zed/settings.json'),
      ]
      : [json('.config/zed/settings.json')]),
    note: 'Zed 的 MCP 配置键为 context_servers；项目级 .rules 不在主目录快照内。',
  },
  {
    id: 'crush',
    aliases: ['charm-crush'],
    displayName: 'Crush（Charm）',
    criticalKeys: ['models', 'providers', 'mcp'],
    mcpKeys: ['mcp'],
    configFiles: () => [json('.config/crush/crush.json')],
    note: '项目级 .crush.json 不在主目录快照内；Windows 若使用自定义 XDG 目录需用 --root 指定。',
  },
  {
    id: 'claude-desktop',
    aliases: ['claude-app'],
    displayName: 'Claude Desktop',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json(joinRel(appDataDir(), 'Claude', 'claude_desktop_config.json'))],
    note: 'MCP 宿主而非编码 CLI；常用于本机 MCP Server 备份。',
  },
  {
    id: 'lm-studio',
    aliases: ['lmstudio'],
    displayName: 'LM Studio',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.lmstudio/mcp.json')],
    note: '本地模型 + MCP 宿主；模型文件本身不在快照范围。',
  },
  {
    id: 'codebuddy',
    aliases: ['codebuddy-code', 'tencent-codebuddy'],
    displayName: 'CodeBuddy（腾讯）',
    verification: 'confirmed',
    docs: 'https://www.codebuddy.ai/docs/zh/ide/User-guide/MCP',
    criticalKeys: ['model', 'mcpServers', 'permissions'],
    mcpKeys: ['mcpServers', 'mcp'],
    configFiles: () => [
      json('.codebuddy/settings.json'),
      json('.codebuddy/settings.local.json'),
      json('.codebuddy/mcp.json'),
      text('.codebuddy/CODEBUDDY.md'),
    ],
    note: '官方文档确认 ~/.codebuddy 全局目录；agents/、rules/、skills/ 为目录，v1.4 做语义化采集。',
  },
  {
    id: 'workbuddy',
    aliases: ['work-buddy', 'tencent-workbuddy'],
    displayName: 'WorkBuddy（腾讯）',
    verification: 'confirmed',
    docs: 'https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/MCP-Guide',
    criticalKeys: ['mcpServers', 'sandbox', 'enabledPlugins', 'pluginConfigs'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [
      json('.workbuddy/mcp.json'),
      json('.workbuddy/settings.json'),
    ],
    note: '官方文档确认用户级 ~/.workbuddy/mcp.json（mcpServers）；skills/ 与 USER.md、MEMORY.md 由语义层采集，运行态 sessions/、cache/、logs/ 不迁移。',
  },
  {
    id: 'kimi',
    aliases: ['kimi-code', 'kimi-cli', 'moonshot-kimi'],
    displayName: 'Kimi Code CLI',
    criticalKeys: ['model', 'provider', 'providers'],
    mcpKeys: ['mcpServers', 'mcp'],
    configFiles: () => [
      toml('.kimi-code/config.toml'),
      json('.kimi-code/mcp.json'),
      toml('.kimi/config.toml'),
      json('.kimi/config.json'),
      json('.kimi/mcp.json'),
    ],
    note: '新版 Kimi Code CLI 使用 ~/.kimi-code/config.toml + mcp.json；旧版 kimi-cli 的 ~/.kimi 路径继续兼容。',
  },
  {
    id: 'iflow',
    aliases: ['iflow-cli'],
    displayName: 'iFlow CLI（心流）',
    criticalKeys: ['modelName', 'apiKey', 'selectedAuthType'],
    mcpKeys: ['mcpServers', 'mcp'],
    configFiles: () => [json('.iflow/settings.json'), json('.iflow/mcp/config.json')],
    note: '官方文档确认全局 MCP 在 ~/.iflow/mcp/config.json；~/.iflow/settings.json 继续兼容读取。',
  },
  {
    id: 'junie',
    aliases: ['jetbrains-junie', 'junie-cli'],
    displayName: 'JetBrains Junie',
    criticalKeys: ['mcpServers', 'model'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.junie/mcp/mcp.json'), json('.junie/config.json')],
    note: 'Junie CLI / IDE 共用 ~/.junie/mcp/mcp.json；JetBrains AI Assistant 的 IDE 级配置不在此范围。',
  },
  {
    id: 'amazon-q',
    aliases: ['amazon-q-developer', 'q-developer', 'q-cli'],
    displayName: 'Amazon Q Developer',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.aws/amazonq/agents/default.json')],
    note: 'IDE 全局 MCP 在 ~/.aws/amazonq/agents/default.json；CLI 的 ~/.aws/amazonq/cli-agents/ 为目录，v1.4 支持通配。',
  },
  {
    id: 'amp',
    aliases: ['sourcegraph-amp', 'amp-cli'],
    displayName: 'Amp（Sourcegraph）',
    criticalKeys: ['amp.mcpServers', 'amp.model'],
    mcpKeys: ['amp.mcpServers'],
    configFiles: () => (process.platform === 'win32'
      ? [
        json(joinRel(appDataDir(), 'amp', 'settings.json')),
        json('.config/amp/settings.json'),
        jsonc('.config/amp/settings.jsonc'),
      ]
      : [json('.config/amp/settings.json'), jsonc('.config/amp/settings.jsonc')]),
    note: '官方文档：macOS/Linux ~/.config/amp/settings.json(c)，Windows %APPDATA%/amp/settings.json；MCP 键为 amp.mcpServers。',
  },
  {
    id: 'factory-droid',
    aliases: ['factory', 'droid', 'droid-cli'],
    displayName: 'Factory Droid',
    verification: 'confirmed',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    docs: 'https://docs.factory.com/harness/mcp',
    configFiles: () => [json('.factory/mcp.json')],
    note: '官方文档确认用户级 MCP 在 ~/.factory/mcp.json，droid mcp add 直接写入该文件。',
  },
  {
    id: 'warp',
    aliases: ['warp-terminal'],
    displayName: 'Warp',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.warp/mcp.json')],
    note: '全局 MCP 在 ~/.warp/mcp.json；settings.toml 平台路径不同，暂不纳入。',
  },
  {
    id: 'comate',
    aliases: ['baidu-comate', 'comate-ai'],
    displayName: '百度 Comate',
    criticalKeys: ['mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [json('.comate/mcp.json')],
    experimental: true,
    note: '公开资料以项目级 .comate/mcp.json 为主；用户级 ~/.comate 路径待实测。',
  },
  {
    id: 'gptme',
    aliases: ['gptme-cli'],
    displayName: 'gptme',
    criticalKeys: ['model', 'provider', 'mcp'],
    mcpKeys: ['mcp'],
    configFiles: () => [toml('.config/gptme/config.toml')],
    note: '官方配置路径 ~/.config/gptme/config.toml；Windows 自定义 XDG 目录需 --root 指定。',
  },
  {
    id: 'void',
    aliases: ['void-editor'],
    displayName: 'Void',
    criticalKeys: ['mcp', 'mcpServers'],
    mcpKeys: ['mcp', 'mcpServers', 'context_servers'],
    configFiles: () => [json(joinRel(vsCodeUser('Void'), 'settings.json'))],
    experimental: true,
    note: 'VS Code 分支，按 Void/User/settings.json 探测；MCP 配置位置待实测。',
  },
  {
    id: 'pearai',
    aliases: ['pear-ai'],
    displayName: 'PearAI',
    criticalKeys: ['mcp', 'mcpServers'],
    mcpKeys: ['mcp', 'mcpServers'],
    configFiles: () => [json(joinRel(vsCodeUser('PearAI'), 'settings.json'))],
    experimental: true,
    note: 'VS Code 分支，按 PearAI/User/settings.json 探测；路径待实测。',
  },
  {
    id: 'omp',
    aliases: ['oh-my-pi', 'omp-agent'],
    displayName: 'omp（oh-my-pi）',
    verification: 'confirmed',
    docs: 'https://github.com/can1357/oh-my-pi/blob/main/docs/mcp-config.md',
    criticalKeys: ['model', 'providers', 'mcpServers'],
    mcpKeys: ['mcpServers', 'mcp'],
    configFiles: () => [
      yaml('.omp/agent/config.yml'),
      yaml('.omp/agent/models.yml'),
      json('.omp/agent/mcp.json'),
    ],
    note: '用户级 MCP 在 ~/.omp/agent/mcp.json（mcpServers），设置与模型分别在 config.yml / models.yml；旧版 config.yml 内的 mcp 键仍兼容读取。',
  },
  {
    id: 'deepseek-harness',
    aliases: ['dsh', 'deepseek'],
    displayName: 'DeepSeek Harness',
    criticalKeys: ['model', 'providers', 'mcp'],
    mcpKeys: ['mcp', 'mcpServers'],
    configFiles: () => [yaml('.dsh/settings.yaml')],
    note: 'profiles/*/cordis.patch.yml 自 v1.4 起按目录通配采集；profile 内的 MCP 以整文件合并迁移。',
  },
  {
    id: 'pi',
    aliases: ['pi-agent', 'pi-coding-agent'],
    displayName: 'Pi',
    verification: 'confirmed',
    docs: 'https://docs.pi.dev/latest/configuration',
    criticalKeys: ['model', 'mcpServers'],
    mcpKeys: ['mcpServers'],
    configFiles: () => [
      json('.pi/agent/settings.json'),
      json('.pi/agent/mcp.json'),
      json('.pi/agent/models.json'),
    ],
    note: '官方文档确认用户级目录 ~/.pi/agent：MCP 在 mcp.json（mcpServers），auth.json 含凭据不纳入迁移；PI_CODING_AGENT_DIR 可覆盖目录。',
  },
];

/**
 * `documented` 工具的官方来源。`confirmed` 工具在定义里单独声明，避免被这里覆盖。
 * 只放稳定入口，不放容易失效的深层锚点。
 */
const AGENT_DOCS: Record<string, string> = {
  antigravity: 'https://antigravity.google/docs',
  opencode: 'https://opencode.ai/docs/mcp-servers/',
  qoder: 'https://docs.qoder.com/',
  cline: 'https://docs.cline.bot/',
  windsurf: 'https://docs.windsurf.com/',
  'roo-code': 'https://docs.roocode.com/',
  'kilo-code': 'https://kilocode.ai/docs',
  goose: 'https://block.github.io/goose/',
  qwen: 'https://github.com/QwenLM/qwen-code',
  kiro: 'https://kiro.dev/docs/',
  aider: 'https://aider.chat/docs/',
  zed: 'https://zed.dev/docs',
  crush: 'https://github.com/charmbracelet/crush',
  'claude-desktop': 'https://modelcontextprotocol.io/docs/develop/connect-local-servers',
  'lm-studio': 'https://lmstudio.ai/docs/',
  kimi: 'https://www.kimi.com/code/docs/',
  iflow: 'https://platform.iflow.cn/cli/configuration/settings',
  junie: 'https://www.jetbrains.com/help/junie/',
  'amazon-q': 'https://docs.aws.amazon.com/amazonq/',
  amp: 'https://ampcode.com/manual',
  'factory-droid': 'https://docs.factory.com/harness/mcp',
  warp: 'https://docs.warp.dev/',
  comate: 'https://comate.baidu.com/',
  gptme: 'https://gptme.org/docs/',
  void: 'https://github.com/voideditor/void',
  pearai: 'https://github.com/trypear/pearai-app',
  'deepseek-harness': 'https://www.npmjs.com/package/@ai-thinker/deepseek-harness-cli',
};

for (const adapter of AGENT_ADAPTERS) {
  adapter.docs ??= AGENT_DOCS[adapter.id];
}

export function listAgentAdapters(): AgentAdapter[] {
  return AGENT_ADAPTERS;
}

/** 路径可信度：显式声明优先，否则按 experimental 标记推导。 */
export function agentVerification(adapter: AgentAdapter): AgentVerification {
  return adapter.verification ?? (adapter.experimental === true ? 'experimental' : 'documented');
}

/** 按 id 或别名查找适配器（大小写不敏感）。 */
export function resolveAgentAdapter(value: string): AgentAdapter | undefined {
  const needle = value.trim().toLowerCase();
  return AGENT_ADAPTERS.find(
    (adapter) => adapter.id === needle || adapter.aliases.includes(needle),
  );
}

/**
 * 把 `--agent` 输入规范化为稳定 id；`all` 原样返回。
 * 未知工具抛出 `UNKNOWN_AGENT`，由命令层转成稳定错误码。
 */
export function normalizeAgentId(value: string, allowAll = true): string {
  const normalized = value.trim().toLowerCase();
  if (allowAll && normalized === 'all') {
    return 'all';
  }
  const adapter = resolveAgentAdapter(normalized);
  if (!adapter) {
    const supported = AGENT_ADAPTERS.map((item) => item.id).join('、');
    throw new Error(
      `UNKNOWN_AGENT: 不支持的 AI 编程工具 "${value}"；可用：${supported}（运行 \`agentdock agents\` 查看详情）`,
    );
  }
  return adapter.id;
}

/** 单个工具或 `all`（全部工具取并集、按路径去重）的关键配置文件。 */
export function agentConfigFiles(agent: string): AgentConfigFile[] {
  if (agent === 'all') {
    const seen = new Set<string>();
    const files: AgentConfigFile[] = [];
    for (const adapter of AGENT_ADAPTERS) {
      for (const file of adapter.configFiles()) {
        if (seen.has(file.relPath)) {
          continue;
        }
        seen.add(file.relPath);
        files.push(file);
      }
    }
    return files;
  }

  const adapter = resolveAgentAdapter(agent);
  if (!adapter) {
    throw new Error(`UNKNOWN_AGENT: 不支持的 AI 编程工具 "${agent}"`);
  }
  return adapter.configFiles();
}

/** 关键配置项（`all` 时取并集）。 */
export function agentCriticalKeys(agent: string): string[] {
  if (agent === 'all') {
    return [...new Set(AGENT_ADAPTERS.flatMap((adapter) => adapter.criticalKeys))];
  }
  const adapter = resolveAgentAdapter(agent);
  return adapter ? [...adapter.criticalKeys] : [];
}

/** 承载 MCP 定义的键（`all` 时取并集）。 */
export function agentMcpKeys(agent: string): string[] {
  if (agent === 'all') {
    return [...new Set(AGENT_ADAPTERS.flatMap((adapter) => adapter.mcpKeys))];
  }
  const adapter = resolveAgentAdapter(agent);
  return adapter ? [...adapter.mcpKeys] : [];
}

/** 主目录下是否存在该工具的任意配置文件 / 语义目录。 */
export async function isAgentInstalled(root: string, agent: string): Promise<boolean> {
  const adapter = resolveAgentAdapter(agent);
  if (!adapter) {
    return false;
  }
  const declared = new Set([
    ...adapter.configFiles().map((file) => file.relPath),
    ...semanticPaths(agentSemanticProfile(adapter.id)),
  ]);
  for (const relPath of declared) {
    const abs = path.join(root, ...relPath.split('/'));
    if (await pathExists(abs)) {
      return true;
    }
  }
  return false;
}

/** 已安装的工具 id 列表（只包含检测到配置文件的工具）。 */
export async function detectInstalledAgents(root: string): Promise<string[]> {
  const installed: string[] = [];
  for (const adapter of AGENT_ADAPTERS) {
    if (await isAgentInstalled(root, adapter.id)) {
      installed.push(adapter.id);
    }
  }
  return installed;
}
