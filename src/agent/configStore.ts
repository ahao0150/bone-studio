import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  AgentApiType,
  AgentConfig,
  AgentThinkingLevel,
  McpServerConfig,
  ModelProfile,
  PermissionMode,
  PromptPreset,
  ProviderTemplate,
} from './types';

export const BUILTIN_MCP_ID = 'bone-studio';

export const PROVIDER_TEMPLATES: ProviderTemplate[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    provider: 'deepseek',
    api: 'openai-completions',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    contextWindow: 128000,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: false,
    needsApiKey: true,
  },
  {
    id: 'openai',
    name: 'OpenAI',
    provider: 'openai',
    api: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    supportsImage: true,
    needsApiKey: true,
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    provider: 'anthropic',
    api: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    contextWindow: 200000,
    maxTokens: 8192,
    reasoning: true,
    supportsImage: true,
    needsApiKey: true,
  },
  {
    id: 'google',
    name: 'Google Gemini',
    provider: 'google',
    api: 'google-generative-ai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    contextWindow: 1000000,
    maxTokens: 8192,
    reasoning: true,
    supportsImage: true,
    needsApiKey: true,
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    provider: 'openrouter',
    api: 'openai-completions',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4.5',
    contextWindow: 200000,
    maxTokens: 8192,
    reasoning: true,
    supportsImage: true,
    needsApiKey: true,
  },
  {
    id: 'ollama',
    name: 'Ollama (本地)',
    provider: 'ollama',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5-coder:14b',
    contextWindow: 32768,
    maxTokens: 4096,
    reasoning: false,
    supportsImage: false,
    needsApiKey: false,
  },
  {
    id: 'custom-openai',
    name: '自定义 OpenAI 兼容端点',
    provider: 'custom-openai',
    api: 'openai-completions',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    contextWindow: 128000,
    maxTokens: 8192,
    reasoning: false,
    supportsImage: true,
    needsApiKey: true,
  },
];

export const BUILTIN_PROMPT_PRESETS: PromptPreset[] = [
  {
    id: 'general-studio',
    name: '龙骨动画全能助手',
    builtin: true,
    prompt: '协助用户完成 BoneStudio 2D 骨骼动画全流程：分析素材、搭建骨骼树与插槽、自动蒙皮与网格优化、制作流畅的关键帧与曲线动画，并主动渲染检查最终画面效果。',
  },
  {
    id: 'rigging-expert',
    name: '骨骼绑定与网格专家',
    builtin: true,
    prompt: '专注于规范化骨骼拓扑、父子层级与 IK 约束设计，合理划分刚体插槽与变形网格（mesh_create / weights_auto / weld_joints），确保关节弯折自然无穿帮。',
  },
  {
    id: 'animator-polish',
    name: '动作设计与曲线打磨',
    builtin: true,
    prompt: '专注于角色动态节奏、预备与缓冲（anticipation / overshoot）、二级动作与贝塞尔缓动曲线打磨，修改后渲染关键帧图片检查剪影与弧线。',
  },
  {
    id: 'coding-terminal',
    name: '脚本与工程助手',
    builtin: true,
    prompt: '擅长通过脚本、文件读写和终端命令批量生成或处理美术资源、SVG 部件拆解、图集与自动化构建流程。',
  },
];

function defaultProfiles(): ModelProfile[] {
  return [
    {
      id: 'default-deepseek',
      name: 'DeepSeek Chat',
      provider: 'deepseek',
      api: 'openai-completions',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      contextWindow: 128000,
      maxTokens: 8192,
      reasoning: false,
      supportsImage: false,
      thinkingLevel: 'off',
    },
    {
      id: 'default-openai',
      name: 'OpenAI GPT-4o',
      provider: 'openai',
      api: 'openai-completions',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      model: 'gpt-4o',
      contextWindow: 128000,
      maxTokens: 16384,
      reasoning: false,
      supportsImage: true,
      thinkingLevel: 'off',
    },
    {
      id: 'default-claude',
      name: 'Claude Sonnet 4.5',
      provider: 'anthropic',
      api: 'anthropic-messages',
      baseUrl: 'https://api.anthropic.com',
      apiKey: '',
      model: 'claude-sonnet-4-5',
      contextWindow: 200000,
      maxTokens: 8192,
      reasoning: true,
      supportsImage: true,
      thinkingLevel: 'medium',
    },
    {
      id: 'default-gemini',
      name: 'Gemini 2.5 Flash',
      provider: 'google',
      api: 'google-generative-ai',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: '',
      model: 'gemini-2.5-flash',
      contextWindow: 1000000,
      maxTokens: 8192,
      reasoning: true,
      supportsImage: true,
      thinkingLevel: 'medium',
    },
  ];
}

export function maskApiKey(key?: string): string {
  const raw = (key ?? '').trim();
  if (!raw) return '';
  if (raw.length <= 8) return '*'.repeat(raw.length);
  return `${raw.slice(0, 4)}****${raw.slice(-4)}`;
}

function isValidApi(api: unknown): api is AgentApiType {
  return (
    api === 'openai-completions' ||
    api === 'openai-responses' ||
    api === 'anthropic-messages' ||
    api === 'google-generative-ai'
  );
}

function isValidThinking(val: unknown): val is AgentThinkingLevel {
  return val === 'off' || val === 'minimal' || val === 'low' || val === 'medium' || val === 'high';
}

function isValidPermission(val: unknown): val is PermissionMode {
  return val === 'ask' || val === 'workspace' || val === 'auto';
}

function sanitizeProfile(raw: Partial<ModelProfile>, fallbackId: string): ModelProfile {
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '未命名模型',
    provider: typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : 'custom',
    api: isValidApi(raw.api) ? raw.api : 'openai-completions',
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '',
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    model: typeof raw.model === 'string' ? raw.model.trim() : '',
    contextWindow: Number.isFinite(raw.contextWindow) && Number(raw.contextWindow) > 0 ? Number(raw.contextWindow) : 128000,
    maxTokens: Number.isFinite(raw.maxTokens) && Number(raw.maxTokens) > 0 ? Number(raw.maxTokens) : 8192,
    reasoning: Boolean(raw.reasoning),
    supportsImage: raw.supportsImage !== false,
    thinkingLevel: isValidThinking(raw.thinkingLevel) ? raw.thinkingLevel : 'off',
    headers: raw.headers && typeof raw.headers === 'object' ? { ...raw.headers } : undefined,
  };
}

function sanitizeMcpServer(raw: Partial<McpServerConfig>, fallbackId: string): McpServerConfig | null {
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : fallbackId;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
  const transport = raw.transport === 'http' || raw.transport === 'sse' ? raw.transport : 'stdio';
  if (transport === 'stdio' && !raw.builtin && !(typeof raw.command === 'string' && raw.command.trim())) {
    return null;
  }
  if ((transport === 'http' || transport === 'sse') && !(typeof raw.url === 'string' && raw.url.trim())) {
    return null;
  }
  return {
    id,
    name,
    enabled: raw.enabled !== false,
    builtin: Boolean(raw.builtin),
    transport,
    command: typeof raw.command === 'string' ? raw.command.trim() : undefined,
    args: Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string') : undefined,
    env: raw.env && typeof raw.env === 'object' ? { ...raw.env } : undefined,
    cwd: typeof raw.cwd === 'string' && raw.cwd.trim() ? raw.cwd.trim() : undefined,
    url: typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : undefined,
    headers: raw.headers && typeof raw.headers === 'object' ? { ...raw.headers } : undefined,
  };
}

export function createDefaultConfig(): AgentConfig {
  const profiles = defaultProfiles();
  return {
    activeProfileId: profiles[0].id,
    profiles,
    permissionMode: 'ask',
    includeBoneSkill: true,
    includeEditorContext: true,
    activePromptPresetId: BUILTIN_PROMPT_PRESETS[0].id,
    customSystemPrompt: '',
    promptPresets: [...BUILTIN_PROMPT_PRESETS],
    mcpServers: [
      {
        id: BUILTIN_MCP_ID,
        name: 'BoneStudio 内置 MCP',
        enabled: true,
        builtin: true,
        transport: 'stdio',
      },
    ],
  };
}

export class AgentConfigStore {
  private readonly filePath: string;
  private config: AgentConfig;

  constructor(dataDir: string) {
    this.filePath = join(dataDir, 'agent-config.json');
    this.config = this.load();
  }

  private load(): AgentConfig {
    const base = createDefaultConfig();
    if (!existsSync(this.filePath)) return base;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, '')) as Partial<AgentConfig>;
      return this.normalize(parsed, base);
    } catch {
      return base;
    }
  }

  private normalize(raw: Partial<AgentConfig>, prev: AgentConfig): AgentConfig {
    const prevKeyById = new Map(prev.profiles.map((p) => [p.id, p.apiKey ?? '']));
    const profilesRaw = Array.isArray(raw.profiles) && raw.profiles.length > 0 ? raw.profiles : prev.profiles;
    const profiles = profilesRaw.map((entry, idx) => {
      const clean = sanitizeProfile(entry, `profile-${idx + 1}`);
      // 如果前端提交的 apiKey 为空或 undefined，但标记了保留原有 key（或者未显式清空），保留旧 key；
      // 显式传 clearApiKey 时才清空（见 updateFromClient）
      if (clean.apiKey === '' && entry.apiKey === undefined) {
        clean.apiKey = prevKeyById.get(clean.id) ?? '';
      }
      return clean;
    });
    const activeProfileId =
      typeof raw.activeProfileId === 'string' && profiles.some((p) => p.id === raw.activeProfileId)
        ? raw.activeProfileId
        : profiles[0].id;

    const builtinPromptIds = new Set(BUILTIN_PROMPT_PRESETS.map((p) => p.id));
    const userPresets = Array.isArray(raw.promptPresets)
      ? raw.promptPresets
          .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.prompt === 'string')
          .filter((p) => !builtinPromptIds.has(p.id))
          .map((p) => ({ id: p.id.trim(), name: p.name.trim(), prompt: p.prompt, builtin: false }))
      : prev.promptPresets.filter((p) => !p.builtin);

    const promptPresets = [...BUILTIN_PROMPT_PRESETS, ...userPresets];
    const activePromptPresetId =
      typeof raw.activePromptPresetId === 'string' && promptPresets.some((p) => p.id === raw.activePromptPresetId)
        ? raw.activePromptPresetId
        : promptPresets[0].id;

    const prevBuiltinMcp = prev.mcpServers.find((s) => s.id === BUILTIN_MCP_ID);
    const incomingMcp = Array.isArray(raw.mcpServers) ? raw.mcpServers : prev.mcpServers;
    const incomingBuiltin = incomingMcp.find((s) => s?.id === BUILTIN_MCP_ID);
    const builtinMcp: McpServerConfig = {
      id: BUILTIN_MCP_ID,
      name: 'BoneStudio 内置 MCP',
      enabled: incomingBuiltin ? incomingBuiltin.enabled !== false : (prevBuiltinMcp?.enabled ?? true),
      builtin: true,
      transport: 'stdio',
    };
    const otherMcp = incomingMcp
      .filter((s) => s && s.id !== BUILTIN_MCP_ID && !s.builtin)
      .map((s, idx) => sanitizeMcpServer(s, `mcp-${idx + 1}`))
      .filter((s): s is McpServerConfig => s !== null);

    return {
      activeProfileId,
      profiles,
      permissionMode: isValidPermission(raw.permissionMode) ? raw.permissionMode : prev.permissionMode,
      includeBoneSkill: typeof raw.includeBoneSkill === 'boolean' ? raw.includeBoneSkill : prev.includeBoneSkill,
      includeEditorContext:
        typeof raw.includeEditorContext === 'boolean' ? raw.includeEditorContext : prev.includeEditorContext,
      activePromptPresetId,
      customSystemPrompt:
        typeof raw.customSystemPrompt === 'string' ? raw.customSystemPrompt : prev.customSystemPrompt,
      promptPresets,
      mcpServers: [builtinMcp, ...otherMcp],
      defaultCwd: typeof raw.defaultCwd === 'string' && raw.defaultCwd.trim() ? raw.defaultCwd.trim() : prev.defaultCwd,
    };
  }

  get(): AgentConfig {
    return this.config;
  }

  getPublic(): AgentConfig {
    return {
      ...this.config,
      profiles: this.config.profiles.map((p) => ({
        ...p,
        apiKey: '',
        apiKeyMask: maskApiKey(p.apiKey),
        hasApiKey: Boolean(p.apiKey && p.apiKey.trim()),
      })),
    };
  }

  getActiveProfile(overrideId?: string): ModelProfile | undefined {
    const id = overrideId || this.config.activeProfileId;
    return this.config.profiles.find((p) => p.id === id) ?? this.config.profiles[0];
  }

  update(patch: Partial<AgentConfig> & { clearApiKeyIds?: string[] }): AgentConfig {
    const clearSet = new Set(Array.isArray(patch.clearApiKeyIds) ? patch.clearApiKeyIds : []);
    const prevKeyById = new Map(this.config.profiles.map((p) => [p.id, p.apiKey ?? '']));
    const nextPatch: Partial<AgentConfig> = { ...patch };
    if (Array.isArray(patch.profiles)) {
      nextPatch.profiles = patch.profiles.map((p) => {
        const incomingKey = typeof p.apiKey === 'string' ? p.apiKey.trim() : '';
        const keepOld = !clearSet.has(p.id) && incomingKey === '';
        return {
          ...p,
          apiKey: keepOld ? (prevKeyById.get(p.id) ?? '') : incomingKey,
        };
      });
    }
    this.config = this.normalize(nextPatch, this.config);
    this.save();
    return this.config;
  }

  private save(): void {
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.config, null, 2) + '\n', 'utf8');
  }
}
