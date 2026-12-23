import type { Plugin } from 'vite';
import { rejectCrossSiteRequest } from '../src/desktop/requestGuard';

/** Dev server：拒绝跨站网页 / DNS rebinding 对本机接口与工程文件的访问 */
export function localGuardPlugin(): Plugin {
  return {
    name: 'bone-studio-local-guard',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (rejectCrossSiteRequest(req, res)) return;
        next();
      });
    },
  };
}
