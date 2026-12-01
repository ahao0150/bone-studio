/**
 * 桌面全量构建脚本：
 *   1) 生成专属多分辨率应用图标（tools/desktop/icon.png & icon.ico & public/favicon.png）
 *   2) 构建 MCP server（dist-mcp/server.js）
 *   3) 打包桌面内嵌后端（dist-desktop/local-server.mjs）
 *   4) 打包 5 个精选原创示例工程到 dist-desktop/samples/
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'dist-desktop');
const SAMPLES_OUT = join(OUT, 'samples');
const FEATURED_SAMPLES = [
  'slime-2d',
  'pelican-bicycle',
  'archer-2d',
  'samurai-2d',
  'kunge-basketball',
];

function runNode(script, args = []) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: ROOT, stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status || 1);
}

console.log('[build-desktop] 1/4 生成应用图标…');
runNode(join(ROOT, 'tools', 'desktop', 'gen-icon.mjs'));

console.log('[build-desktop] 2/4 构建内置 MCP Server…');
runNode(join(ROOT, 'tools', 'build-mcp.mjs'));

console.log('[build-desktop] 3/4 打包桌面内嵌服务 (dist-desktop/local-server.mjs)…');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const require = createRequire(join(ROOT, 'package.json'));
const esbuild = require('esbuild');
const targetMjs = join(OUT, 'local-server.mjs');
const stubUnusedPiAiPlugin = {
  name: 'stub-unused-pi-ai-providers',
  setup(build) {
    build.onResolve({ filter: /^\.\/(azure-openai-responses|google-vertex|mistral|openai-codex-responses|amazon-bedrock)\.js$/ }, (args) => {
      if (args.importer.replace(/\\/g, '/').includes('@mariozechner/pi-ai/dist/providers')) {
        return { path: args.path, namespace: 'stub-unused-pi-ai' };
      }
      return undefined;
    });
    build.onLoad({ filter: /.*/, namespace: 'stub-unused-pi-ai' }, (args) => {
      const name = args.path.replace(/^\.\//, '');
      const warnFn = `() => { throw new Error('Provider module ${name} is not bundled in desktop build'); }`;
      return {
        contents: `export const streamAzureOpenAIResponses = ${warnFn};
export const streamSimpleAzureOpenAIResponses = ${warnFn};
export const streamGoogleVertex = ${warnFn};
export const streamSimpleGoogleVertex = ${warnFn};
export const streamMistral = ${warnFn};
export const streamSimpleMistral = ${warnFn};
export const streamOpenAICodexResponses = ${warnFn};
export const streamSimpleOpenAICodexResponses = ${warnFn};
export const streamBedrock = ${warnFn};
export const streamSimpleBedrock = ${warnFn};
export default {};`,
        loader: 'js',
      };
    });
  },
};

await esbuild.build({
  entryPoints: [join(ROOT, 'src', 'desktop', 'localServer.ts')],
  outfile: targetMjs,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'none',
  plugins: [stubUnusedPiAiPlugin],
  // 兼容少数仍调用 CJS require(...) 的依赖包
  banner: {
    js: "import { createRequire as __bsCreateRequire } from 'node:module';\nconst require = __bsCreateRequire(import.meta.url);",
  },
});
if (!existsSync(targetMjs)) {
  console.error('[build-desktop] 缺少产物:', targetMjs);
  process.exit(1);
}

console.log('[build-desktop] 4/4 收集精选内置示例…');
mkdirSync(SAMPLES_OUT, { recursive: true });
const samples = [];
for (const name of FEATURED_SAMPLES) {
  const srcDir = join(ROOT, 'projects', name);
  if (!existsSync(srcDir)) continue;
  const files = readdirSync(srcDir);
  const ske = files.find((f) => f.endsWith('_ske.json'));
  const tex = files.find((f) => f.endsWith('_tex.json'));
  const img = files.find((f) => f.endsWith('_tex.png'));
  if (!ske || !tex || !img) continue;
  const dstDir = join(SAMPLES_OUT, name);
  mkdirSync(dstDir, { recursive: true });
  for (const file of [ske, tex, img, ...(files.includes('cover.png') ? ['cover.png'] : [])]) {
    copyFileSync(join(srcDir, file), join(dstDir, file));
  }
  samples.push({
    name,
    skeleton: `${name}/${ske}`,
    texture: `${name}/${tex}`,
    image: `${name}/${img}`,
  });
}
writeFileSync(join(SAMPLES_OUT, 'manifest.json'), JSON.stringify({ samples }, null, 2) + '\n', 'utf8');
console.log(`[build-desktop] 完成：${samples.length} 个内置示例已打包至 dist-desktop/samples`);
