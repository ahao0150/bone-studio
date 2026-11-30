/**
 * 界面主题应用：把偏好设置里的 `theme` 解析成实际生效的深/浅色，
 * 挂到 `<html data-theme="dark|light">`（CSS 见 `styles/01-tokens-base.css`）。
 *
 * 约定：
 *   - CSS 只认 `data-theme="dark" | "light"`，不做 `prefers-color-scheme` 分支，
 *     跟随系统时由这里的 matchMedia 监听负责改写属性，避免样式层两套判定打架。
 *   - `data-theme-pref` 保留原始偏好（`system` / `dark` / `light`），供调试与首帧判断。
 */
import { useEffect, useState } from 'react';
import type { ThemePreference } from '../../core/project/settings';

export type ResolvedTheme = 'dark' | 'light';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function systemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(DARK_QUERY).matches;
}

/** 偏好 → 实际主题（纯函数，便于单测与设置页展示）。 */
export function resolveTheme(pref: ThemePreference, systemDark = systemPrefersDark()): ResolvedTheme {
  if (pref === 'dark') return 'dark';
  if (pref === 'light') return 'light';
  return systemDark ? 'dark' : 'light';
}

/** 把主题写到文档根节点；`applyTheme` 单独导出便于测试与首屏同步调用。 */
export function applyTheme(pref: ThemePreference, root: HTMLElement = document.documentElement): ResolvedTheme {
  const resolved = resolveTheme(pref);
  root.dataset.theme = resolved;
  root.dataset.themePref = pref;
  root.style.colorScheme = resolved;
  return resolved;
}

/**
 * 跟随系统时监听系统亮暗变化；固定深/浅色不挂监听。
 * 返回**当前生效**的主题，供需要随亮暗联动的组件（如舞台默认底）订阅。
 */
export function useThemePreference(pref: ThemePreference): ResolvedTheme {
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(pref));
  useEffect(() => {
    const sync = () => setResolved(applyTheme(pref));
    sync();
    if (pref !== 'system') return;
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(DARK_QUERY);
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync);
      return () => media.removeEventListener('change', sync);
    }
    // 旧 Safari 只有 addListener
    media.addListener(sync);
    return () => media.removeListener(sync);
  }, [pref]);
  return resolved;
}
