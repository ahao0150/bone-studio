/**
 * BoneStudio 桌面主进程 MCP 参数守卫（无外部依赖，便于单测直接引入）。
 *
 * 防止任何 AI / MCP 客户端在未生效 ELECTRON_RUN_AS_NODE=1 时，
 * 将 BoneStudio.exe 当作 Node 启动 MCP server 却误入 Electron GUI 主进程、
 * 抢占单实例锁或拉起桌面软件窗口。
 */

const MCP_FLAG = '--bonestudio-mcp';
const MCP_FLAGS = new Set([MCP_FLAG, '--mcp-server']);
const MCP_SCRIPT_RE = /(?:^|\/)(?:resources\/mcp|dist-mcp|src\/mcp)\/server\.(?:[cm]?js|ts)$/i;

function normalizeArgPath(arg) {
  return String(arg || '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/');
}

/**
 * 判断一组命令行参数是否属于 MCP Server 启动调用。
 * @param {string[]} argv 完整命令行数组（argv[0] 为可执行文件，从 argv[1] 开始检查）
 * @param {string} [knownMcpServerPath] 可选：已知的 MCP server 入口脚本绝对路径
 * @returns {boolean}
 */
function isMcpLaunchArgv(argv, knownMcpServerPath) {
  if (!Array.isArray(argv) || argv.length <= 1) return false;
  const targetNorm = knownMcpServerPath ? normalizeArgPath(knownMcpServerPath).toLowerCase() : null;
  for (let i = 1; i < argv.length; i += 1) {
    const raw = argv[i];
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (
      MCP_FLAGS.has(lower)
      || lower.startsWith(`${MCP_FLAG}=`)
      || lower.startsWith('--mcp-server=')
    ) {
      return true;
    }
    if (trimmed.startsWith('-')) continue;
    const norm = normalizeArgPath(trimmed).toLowerCase();
    if (MCP_SCRIPT_RE.test(norm)) return true;
    if (targetNorm && norm === targetNorm) return true;
  }
  return false;
}

module.exports = {
  MCP_FLAG,
  isMcpLaunchArgv,
};
