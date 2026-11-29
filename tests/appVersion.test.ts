import { describe, expect, it } from 'vitest';
import { compareSemver, parseGitHubRelease } from '../src/core/appVersion';

describe('appVersion', () => {
  it('compares semver strings numerically with optional v prefix', () => {
    expect(compareSemver('v1.0.1', '1.0.0')).toBe(1);
    expect(compareSemver('v1.2.0', 'v1.10.0')).toBe(-1);
    expect(compareSemver('v1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('v2.0.0-beta.1', '1.9.9')).toBe(1);
  });

  it('parses newer GitHub release and picks .exe installer asset', () => {
    const res = parseGitHubRelease({
      tag_name: 'v1.1.0',
      html_url: 'https://github.com/ahao0150/bone-studio/releases/tag/v1.1.0',
      published_at: '2026-12-01T00:00:00Z',
      body: 'Release notes',
      assets: [
        { name: 'SHA256SUMS.txt', browser_download_url: 'https://example.com/SHA256SUMS.txt' },
        { name: 'BoneStudio-Setup-1.1.0-x64.exe', browser_download_url: 'https://example.com/BoneStudio-Setup-1.1.0-x64.exe' },
      ],
    }, '1.0.0');
    expect(res.status).toBe('available');
    expect(res.hasUpdate).toBe(true);
    expect(res.latestVersion).toBe('1.1.0');
    expect(res.assetName).toBe('BoneStudio-Setup-1.1.0-x64.exe');
    expect(res.downloadUrl).toBe('https://example.com/BoneStudio-Setup-1.1.0-x64.exe');
  });

  it('reports up-to-date when release matches or is older than current', () => {
    const same = parseGitHubRelease({ tag_name: 'v1.0.0', assets: [] }, '1.0.0');
    expect(same.status).toBe('up-to-date');
    expect(same.hasUpdate).toBe(false);

    const older = parseGitHubRelease({ tag_name: 'v0.9.5', assets: [] }, '1.0.0');
    expect(older.status).toBe('up-to-date');
    expect(older.hasUpdate).toBe(false);
  });

  it('reports no-release when tag is missing', () => {
    const empty = parseGitHubRelease({}, '1.0.0');
    expect(empty.status).toBe('no-release');
    expect(empty.hasUpdate).toBe(false);
  });
});
