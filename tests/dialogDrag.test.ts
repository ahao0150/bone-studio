import { describe, expect, it } from 'vitest';
import { clampDialogOffset, isDialogDragBlockedTarget } from '../src/ui/dialogDrag';

describe('dialogDrag helpers', () => {
  const viewport = { width: 1280, height: 800 };
  const baseRect = { left: 400, top: 200, width: 480, height: 400 };

  it('keeps normal drag offset inside viewport bounds', () => {
    expect(
      clampDialogOffset({
        baseRect,
        headerHeight: 34,
        viewport,
        offset: { x: 140, y: 80 },
      }),
    ).toEqual({ x: 140, y: 80 });
  });

  it('clamps top edge so title bar cannot leave the top of viewport', () => {
    const clamped = clampDialogOffset({
      baseRect,
      headerHeight: 34,
      viewport,
      offset: { x: 0, y: -500 },
    });
    expect(clamped).toEqual({ x: 0, y: -200 });
    expect(baseRect.top + clamped.y).toBe(0);
  });

  it('clamps bottom edge so title bar remains grabbable inside viewport', () => {
    const clamped = clampDialogOffset({
      baseRect,
      headerHeight: 34,
      viewport,
      offset: { x: 0, y: 900 },
    });
    expect(clamped).toEqual({ x: 0, y: 566 });
    expect(baseRect.top + clamped.y).toBe(viewport.height - 34);
  });

  it('clamps horizontal edges while retaining minVisibleX inside viewport', () => {
    const leftClamped = clampDialogOffset({
      baseRect,
      headerHeight: 34,
      viewport,
      offset: { x: -1200, y: 0 },
    });
    expect(baseRect.left + leftClamped.x).toBe(80 - baseRect.width);

    const rightClamped = clampDialogOffset({
      baseRect,
      headerHeight: 34,
      viewport,
      offset: { x: 1500, y: 0 },
    });
    expect(baseRect.left + rightClamped.x).toBe(viewport.width - 80);
  });

  it('handles cumulative drag offsets without jumping', () => {
    const first = clampDialogOffset({
      baseRect,
      headerHeight: 34,
      viewport,
      offset: { x: 140, y: 80 },
    });
    const second = clampDialogOffset({
      baseRect,
      headerHeight: 34,
      viewport,
      offset: { x: first.x - 60, y: first.y - 30 },
    });
    expect(second).toEqual({ x: 80, y: 50 });
  });

  it('remains finite and safe on tiny viewports or oversized dialogs', () => {
    const tiny = clampDialogOffset({
      baseRect: { left: 10, top: 10, width: 700, height: 600 },
      headerHeight: 34,
      viewport: { width: 100, height: 20 },
      offset: { x: 500, y: -500 },
    });
    expect(Number.isFinite(tiny.x)).toBe(true);
    expect(Number.isFinite(tiny.y)).toBe(true);
    expect(10 + tiny.y).toBe(0);
  });

  it('blocks drag only for interactive descendants inside handle', () => {
    const makeNode = (tag: string, interactive: boolean) => {
      const node: {
        tagName: string;
        interactive: boolean;
        closest: (selector: string) => unknown;
        contains: (other: unknown) => boolean;
      } = {
        tagName: tag,
        interactive,
        closest: () => (interactive ? node : null),
        contains: (other) => other === node,
      };
      return node;
    };

    const closeBtn = makeNode('BUTTON', true);
    const titleSpan = makeNode('SPAN', false);
    const handle = {
      contains: (other: unknown) => other === closeBtn || other === titleSpan,
    } as unknown as Element;

    expect(isDialogDragBlockedTarget(closeBtn as unknown as EventTarget, handle)).toBe(true);
    expect(isDialogDragBlockedTarget(titleSpan as unknown as EventTarget, handle)).toBe(false);
    expect(isDialogDragBlockedTarget(null, handle)).toBe(true);
  });
});
