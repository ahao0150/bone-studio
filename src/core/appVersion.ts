declare const __APP_VERSION__: string | undefined;

export const APP_VERSION: string = typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__
  ? __APP_VERSION__
  : '1.0.3';

export const GITHUB_REPO = 'ahao0150/bone-studio';
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;
export const GITHUB_LATEST_RELEASE_API = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;

export type UpdateStatus = 'available' | 'up-to-date' | 'no-release' | 'error';

export interface UpdateCheckResult {
  status: UpdateStatus;
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string;
  downloadUrl?: string | null;
  assetName?: string | null;
  publishedAt?: string | null;
  notes?: string | null;
  message?: string;
  error?: string;
}

function parseSemverParts(raw: string): [number, number, number] {
  const clean = raw.trim().replace(/^v/i, '').split(/[-+]/)[0] ?? '';
  const nums = clean.split('.').map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

/** 按 major.minor.patch 数值比较语义化版本：a > b 返回 1，a < b 返回 -1，相等返回 0。 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

interface GitHubAssetLike {
  name?: unknown;
  browser_download_url?: unknown;
}

interface GitHubReleaseLike {
  tag_name?: unknown;
  name?: unknown;
  html_url?: unknown;
  published_at?: unknown;
  body?: unknown;
  assets?: unknown;
}

export function parseGitHubRelease(raw: unknown, currentVersion = APP_VERSION): UpdateCheckResult {
  if (!raw || typeof raw !== 'object') {
    return {
      status: 'error',
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      releaseUrl: GITHUB_RELEASES_URL,
      error: 'GitHub Releases 响应格式无效',
    };
  }
  const rel = raw as GitHubReleaseLike;
  const tag = typeof rel.tag_name === 'string' && rel.tag_name.trim()
    ? rel.tag_name.trim()
    : (typeof rel.name === 'string' ? rel.name.trim() : '');
  if (!tag) {
    return {
      status: 'no-release',
      currentVersion,
      latestVersion: null,
      hasUpdate: false,
      releaseUrl: GITHUB_RELEASES_URL,
      message: 'GitHub Releases 尚未发布正式版本',
    };
  }

  const latestVersion = tag.replace(/^v/i, '');
  const releaseUrl = typeof rel.html_url === 'string' && rel.html_url
    ? rel.html_url
    : `${GITHUB_RELEASES_URL}/tag/${encodeURIComponent(tag)}`;

  const assets = Array.isArray(rel.assets) ? rel.assets as GitHubAssetLike[] : [];
  const exeAsset = assets.find((a) => typeof a?.name === 'string' && /\.exe$/i.test(a.name))
    ?? assets.find((a) => typeof a?.browser_download_url === 'string');

  const downloadUrl = typeof exeAsset?.browser_download_url === 'string' ? exeAsset.browser_download_url : null;
  const assetName = typeof exeAsset?.name === 'string' ? exeAsset.name : null;
  const publishedAt = typeof rel.published_at === 'string' ? rel.published_at : null;
  const notes = typeof rel.body === 'string' ? rel.body : null;
  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;

  return {
    status: hasUpdate ? 'available' : 'up-to-date',
    currentVersion,
    latestVersion,
    hasUpdate,
    releaseUrl,
    downloadUrl,
    assetName,
    publishedAt,
    notes,
  };
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  try {
    const localRes = await fetch('/api/update/check', { cache: 'no-store' });
    const ct = localRes.headers.get('content-type') ?? '';
    if (ct.includes('application/json')) {
      return (await localRes.json()) as UpdateCheckResult;
    }
  } catch {
    /* 非桌面环境，回退直连 GitHub API */
  }

  try {
    const ghRes = await fetch(GITHUB_LATEST_RELEASE_API, {
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (ghRes.status === 404) {
      return {
        status: 'no-release',
        currentVersion: APP_VERSION,
        latestVersion: null,
        hasUpdate: false,
        releaseUrl: GITHUB_RELEASES_URL,
        message: 'GitHub Releases 尚未发布正式版本',
      };
    }
    if (!ghRes.ok) {
      return {
        status: 'error',
        currentVersion: APP_VERSION,
        latestVersion: null,
        hasUpdate: false,
        releaseUrl: GITHUB_RELEASES_URL,
        error: `GitHub API 返回 HTTP ${ghRes.status}`,
      };
    }
    return parseGitHubRelease(await ghRes.json(), APP_VERSION);
  } catch (err) {
    return {
      status: 'error',
      currentVersion: APP_VERSION,
      latestVersion: null,
      hasUpdate: false,
      releaseUrl: GITHUB_RELEASES_URL,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
