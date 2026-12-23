/**
 * 本机 HTTP 服务（桌面内嵌服务 / Vite dev 中间件）的跨站请求防护。
 *
 * 服务只监听 127.0.0.1，但浏览器里的任意网页仍能向 http://127.0.0.1:<port> 发请求：
 *   - CSRF：跨站页面用 `text/plain` 表单 / fetch 发 POST（不触发预检），可删工程、改工作区、
 *     改 AI Agent 配置（permissionMode / MCP 启动命令）甚至借 Agent 执行命令；
 *   - DNS rebinding：攻击者域名解析到 127.0.0.1 后变成「同源」，可读配置、会话、工程文件。
 *
 * 规则：
 *   1. Host 必须是回环地址（127.0.0.0/8、localhost、[::1]），否则 403（挡 DNS rebinding）；
 *   2. 带 Origin 时，Origin 必须是回环来源（挡跨站页面的读写）；
 *   3. 没有 Origin 但 `Sec-Fetch-Site: cross-site` 的请求拒绝（挡 <img>/<script> 等跨站子资源发起的 GET）。
 * 本机进程（MCP server、curl、Node fetch）不带 Origin / Sec-Fetch-Site，且 Host 为回环地址，不受影响。
 */

export interface GuardHeaders {
  host?: string | string[];
  origin?: string | string[];
  'sec-fetch-site'?: string | string[];
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** 主机名是否为回环地址（不含端口） */
export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  // IPv4-mapped IPv6
  if (/^::ffff:127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

function hostHeaderHostname(host: string): string | null {
  const value = host.trim();
  if (!value) return null;
  try {
    return new URL(`http://${value}`).hostname;
  } catch {
    return null;
  }
}

/** 返回拒绝原因；允许时返回 null */
export function localRequestRejection(headers: GuardHeaders): string | null {
  const host = first(headers.host);
  if (host !== undefined) {
    const hostname = hostHeaderHostname(host);
    if (!hostname || !isLoopbackHostname(hostname)) return 'forbidden host';
  }
  const origin = first(headers.origin);
  if (origin !== undefined && origin !== '') {
    if (origin === 'null') return 'forbidden origin';
    try {
      const url = new URL(origin);
      if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !isLoopbackHostname(url.hostname)) {
        return 'forbidden origin';
      }
    } catch {
      return 'forbidden origin';
    }
  }
  const site = first(headers['sec-fetch-site']);
  if (site && site.toLowerCase() === 'cross-site' && (origin === undefined || origin === '')) {
    return 'cross-site request blocked';
  }
  return null;
}

interface GuardReq { headers: GuardHeaders }
interface GuardRes {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
}

/** 请求不合法时写 403 并返回 true（调用方应直接 return） */
export function rejectCrossSiteRequest(req: GuardReq, res: GuardRes): boolean {
  const reason = localRequestRejection(req.headers);
  if (!reason) return false;
  res.statusCode = 403;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify({ error: reason }));
  return true;
}
