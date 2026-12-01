import { useLayoutEffect, useState, type CSSProperties, type RefObject } from 'react';
import { fitStageMenu } from '../stageMenuFit';

export interface StageMenuTarget {
  x: number;
  y: number;
  bone: string | null;
  slot: string | null;
}

export function useStageMenuStyle(
  stageMenu: StageMenuTarget | null,
  stageMenuRef: RefObject<HTMLDivElement>,
): CSSProperties {
  const [fit, setFit] = useState<{ key: string; left: number; top: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!stageMenu) { setFit(null); return; }
    const menu = stageMenuRef.current;
    const viewer = document.querySelector('.viewer');
    if (!menu || !viewer) return;
    const nextFit = fitStageMenu(
      { x: stageMenu.x, y: stageMenu.y },
      { width: menu.offsetWidth, height: menu.offsetHeight },
      viewer.getBoundingClientRect(),
    );
    setFit({
      key: `${stageMenu.x}:${stageMenu.y}:${stageMenu.bone ?? ''}:${stageMenu.slot ?? ''}`,
      ...nextFit,
    });
  }, [stageMenu, stageMenuRef]);

  const activeKey = stageMenu ? `${stageMenu.x}:${stageMenu.y}:${stageMenu.bone ?? ''}:${stageMenu.slot ?? ''}` : '';
  const fitNow = stageMenu && fit && fit.key === activeKey ? fit : null;
  return {
    left: fitNow ? fitNow.left : stageMenu?.x,
    top: fitNow ? fitNow.top : stageMenu?.y,
    maxHeight: fitNow ? fitNow.maxHeight : undefined,
  };
}
