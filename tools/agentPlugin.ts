import type { Plugin } from 'vite';
import { resolve } from 'node:path';
import { createAgentRouter } from '../src/agent/httpRoutes';
import { fallbackMcpServerPath } from '../src/agent/mcpHub';

export interface AgentPluginOptions {
  projectsRoot: () => string;
  dataDir?: string;
}

export function agentPlugin(options: AgentPluginOptions): Plugin {
  const repoRoot = resolve('.');
  const dataDir = options.dataDir
    ?? (process.env.BONESTUDIO_AGENT_DATA?.trim() ? resolve(process.env.BONESTUDIO_AGENT_DATA.trim()) : resolve(repoRoot, '.agent-data'));
  const router = createAgentRouter({
    dataDir,
    resolver: {
      getMcpServerPath: () => fallbackMcpServerPath(repoRoot),
      getProjectsDir: () => options.projectsRoot(),
      getAppRoot: () => repoRoot,
      getExecPath: () => process.execPath,
      isPackaged: () => false,
    },
    getDefaultWorkspaceRoot: () => options.projectsRoot(),
  });

  return {
    name: 'bone-studio-agent-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const urlPath = (req.url ?? '/').split('?')[0];
        if (!urlPath.startsWith('/api/agent/')) {
          next();
          return;
        }
        void router.handleRequest(req, res, urlPath).then((handled) => {
          if (!handled) next();
        }, next);
      });
      server.httpServer?.once('close', () => {
        void router.dispose();
      });
    },
  };
}
