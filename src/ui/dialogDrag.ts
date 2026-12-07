/**
 * 全站弹窗标题栏拖拽移动控制器（事件委托，零侵入各独立弹窗组件）。
 *
 * 覆盖：
 * - 标准 `.dialog-panel > .panel-head`
 * - 颜色选择器 `.color-picker > .color-picker-head`
 * - 自定义窗口 `[data-dialog-window] > .panel-head`（如 `TextureViewer`）
 *
 * 通过 CSS 独立属性 `translate`（`--dialog-dx` / `--dialog-dy`）叠加位移，
 * 避免与 `.dialog-panel` 入场动画或 `.color-picker` 居中 `transform` 冲突。
 */

export const DIALOG_HANDLE_SELECTOR =
  '.dialog-panel > .panel-head, .color-picker > .color-picker-head, [data-dialog-window] > .panel-head';
export const DIALOG_ROOT_SELECTOR = '.dialog-panel, .color-picker, [data-dialog-window]';
export const DIALOG_INTERACTIVE_SELECTOR =
  'button, a, input, select, textarea, [role="button"], [data-dialog-no-drag]';

const DRAGGING_CLASS = 'bs-dialog-dragging';

export interface DialogRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DialogOffset {
  x: number;
  y: number;
}

/**
 * 将弹窗偏移量钳位到视口安全范围内：
 * - 顶边不越出视口上沿（`top >= 0`），保证标题栏始终可抓取
 * - 底边至少保留标题栏高度在视口内（`top <= vh - headerHeight`）
 * - 左右至少保留 `minVisibleX`（默认 80px）在视口内
 */
export function clampDialogOffset(params: {
  baseRect: DialogRect;
  headerHeight: number;
  viewport: { width: number; height: number };
  offset: DialogOffset;
  minVisibleX?: number;
}): DialogOffset {
  const { baseRect, headerHeight, viewport, offset } = params;
  const vw = Math.max(0, Number.isFinite(viewport.width) ? viewport.width : 0);
  const vh = Math.max(0, Number.isFinite(viewport.height) ? viewport.height : 0);
  const width = Math.max(0, Number.isFinite(baseRect.width) ? baseRect.width : 0);

  const minVis = Math.min(params.minVisibleX ?? 80, width, vw / 2);
  const rawMinLeft = minVis - width;
  const rawMaxLeft = vw - minVis;
  const minLeft = Math.min(rawMinLeft, rawMaxLeft);
  const maxLeft = Math.max(rawMinLeft, rawMaxLeft);
  const clampedLeft = Math.min(maxLeft, Math.max(minLeft, baseRect.left + offset.x));

  const safeHeaderH = Math.max(
    24,
    Math.min(headerHeight > 0 && Number.isFinite(headerHeight) ? headerHeight : 34, vh),
  );
  const minTop = 0;
  const maxTop = Math.max(0, vh - safeHeaderH);
  const clampedTop = Math.min(maxTop, Math.max(minTop, baseRect.top + offset.y));

  return {
    x: Math.round(clampedLeft - baseRect.left) || 0,
    y: Math.round(clampedTop - baseRect.top) || 0,
  };
}

/** 标题栏内可交互子控件（关闭按钮、链接、输入等）不触发拖拽。 */
export function isDialogDragBlockedTarget(target: EventTarget | null, handle: Element): boolean {
  if (!target || typeof (target as { closest?: unknown }).closest !== 'function') return true;
  const blocked = (target as Element).closest(DIALOG_INTERACTIVE_SELECTOR);
  return Boolean(blocked && handle.contains(blocked));
}

export function readDialogOffset(dialog: HTMLElement): DialogOffset {
  const x = Number(dialog.dataset.dialogX);
  const y = Number(dialog.dataset.dialogY);
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
  };
}

export function applyDialogOffset(dialog: HTMLElement, offset: DialogOffset): void {
  const x = Math.round(offset.x) || 0;
  const y = Math.round(offset.y) || 0;
  if (x === 0 && y === 0) {
    dialog.style.removeProperty('--dialog-dx');
    dialog.style.removeProperty('--dialog-dy');
    delete dialog.dataset.dialogX;
    delete dialog.dataset.dialogY;
    delete dialog.dataset.dialogMoved;
    return;
  }
  dialog.style.setProperty('--dialog-dx', `${x}px`);
  dialog.style.setProperty('--dialog-dy', `${y}px`);
  dialog.dataset.dialogX = String(x);
  dialog.dataset.dialogY = String(y);
  dialog.dataset.dialogMoved = 'true';
}

function resolveHandleAndDialog(
  target: EventTarget | null,
): { handle: HTMLElement; dialog: HTMLElement } | null {
  if (!target || typeof (target as { closest?: unknown }).closest !== 'function') return null;
  const handle = (target as Element).closest<HTMLElement>(DIALOG_HANDLE_SELECTOR);
  if (!handle) return null;
  const dialog = handle.parentElement;
  if (!dialog || !dialog.matches(DIALOG_ROOT_SELECTOR)) return null;
  if (isDialogDragBlockedTarget(target, handle)) return null;
  return { handle, dialog };
}

/** 在 `root` 上挂载全局弹窗拖拽监听，返回清理函数。 */
export function installDialogDrag(root: Document = document): () => void {
  let activeCleanup: (() => void) | null = null;

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    const hit = resolveHandleAndDialog(event.target);
    if (!hit) return;

    activeCleanup?.();

    const { handle, dialog } = hit;
    const startOffset = readDialogOffset(dialog);
    const rect = dialog.getBoundingClientRect();
    const headRect = handle.getBoundingClientRect();
    const baseRect: DialogRect = {
      left: rect.left - startOffset.x,
      top: rect.top - startOffset.y,
      width: rect.width,
      height: rect.height,
    };
    const startX = event.clientX;
    const startY = event.clientY;
    const pointerId = event.pointerId;
    let moved = false;
    let finished = false;

    try {
      handle.setPointerCapture(pointerId);
    } catch {
      // 合成事件或不支持 pointer capture 的环境忽略
    }

    dialog.dataset.dialogDragging = 'true';
    root.documentElement.classList.add(DRAGGING_CLASS);

    const onPointerMove = (moveEvent: PointerEvent) => {
      if (finished) return;
      if (!dialog.isConnected) {
        finish();
        return;
      }
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)) {
        moved = true;
      }
      const next = clampDialogOffset({
        baseRect,
        headerHeight: headRect.height,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        offset: { x: startOffset.x + dx, y: startOffset.y + dy },
      });
      applyDialogOffset(dialog, next);
    };

    const finish = () => {
      if (finished) return;
      finished = true;
      activeCleanup = null;
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
      try {
        if (handle.hasPointerCapture?.(pointerId)) {
          handle.releasePointerCapture(pointerId);
        }
      } catch {
        // 忽略已失效指针
      }
      delete dialog.dataset.dialogDragging;
      root.documentElement.classList.remove(DRAGGING_CLASS);

      // 拖拽松手在遮罩区域时，吞掉紧随其后的合成 click，避免误关弹窗
      if (moved) {
        const suppressClick = (clickEvent: MouseEvent) => {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
          window.removeEventListener('click', suppressClick, true);
        };
        window.addEventListener('click', suppressClick, true);
        window.setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);
      }
    };

    activeCleanup = finish;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  };

  const onDoubleClick = (event: MouseEvent) => {
    const hit = resolveHandleAndDialog(event.target);
    if (!hit) return;
    applyDialogOffset(hit.dialog, { x: 0, y: 0 });
  };

  const onResize = () => {
    const dialogs = root.querySelectorAll<HTMLElement>('[data-dialog-moved="true"]');
    for (const dialog of dialogs) {
      const current = readDialogOffset(dialog);
      const rect = dialog.getBoundingClientRect();
      const head = dialog.querySelector<HTMLElement>(':scope > .panel-head, :scope > .color-picker-head');
      const baseRect: DialogRect = {
        left: rect.left - current.x,
        top: rect.top - current.y,
        width: rect.width,
        height: rect.height,
      };
      const clamped = clampDialogOffset({
        baseRect,
        headerHeight: head?.getBoundingClientRect().height ?? 34,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        offset: current,
      });
      if (clamped.x !== current.x || clamped.y !== current.y) {
        applyDialogOffset(dialog, clamped);
      }
    }
  };

  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('dblclick', onDoubleClick);
  window.addEventListener('resize', onResize);

  return () => {
    activeCleanup?.();
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('dblclick', onDoubleClick);
    window.removeEventListener('resize', onResize);
    root.documentElement.classList.remove(DRAGGING_CLASS);
  };
}
