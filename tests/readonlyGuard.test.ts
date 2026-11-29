import { afterEach, describe, expect, it, vi } from 'vitest';
import { allowKey, allowTool, assertWritable, guard, installDomGuard, isReadonly, setReadonly } from '../src/core/readonlyGuard';

afterEach(() => setReadonly(false));

describe('readonly guard', () => {
  it('passes through when editable', () => {
    const fn = vi.fn(() => 5);
    expect(guard('x', fn)()).toBe(5);
    expect(assertWritable('x')).toBe(true);
    expect(allowTool('bone')).toBe(true);
    expect(allowKey({ key: 'Delete' })).toBe(true);
  });
  it('blocks commands, tools and editing shortcuts when readonly', () => {
    const blocked = vi.fn();
    setReadonly(true, blocked);
    expect(isReadonly()).toBe(true);
    const fn = vi.fn();
    expect(guard('commitDrag', fn)(1, 2)).toBeUndefined();
    expect(fn).not.toHaveBeenCalled();
    expect(blocked).toHaveBeenCalledWith('commitDrag');
    expect(assertWritable('undo')).toBe(false);
    expect(['select', 'pan'].every(allowTool)).toBe(true);
    expect(['pose', 'bone', 'weight', 'mesh', 'move', 'rotate'].some(allowTool)).toBe(false);
    for (const k of [{ key: ' ' }, { key: 't' }, { key: 'g' }, { key: 'ArrowLeft' }, { key: '=', ctrlKey: true }, { key: '0', metaKey: true }]) expect(allowKey(k)).toBe(true);
    for (const k of [{ key: 'z', ctrlKey: true }, { key: 'y', ctrlKey: true }, { key: 's', ctrlKey: true }, { key: 'e', ctrlKey: true }, { key: 'k' }, { key: 'Delete' }, { key: 'Backspace' }, { key: 'w' }, { key: 'Tab', ctrlKey: true }]) expect(allowKey(k)).toBe(false);
  });

  it('installDomGuard disables [data-ro-block] controls and cleanly restores them on cleanup without unlocking natively disabled ones', () => {
    type FakeCtrl = {
      disabled: boolean;
      attrs: Record<string, string>;
      setAttribute: (k: string, v: string) => void;
      removeAttribute: (k: string) => void;
    };
    const makeCtrl = (disabled: boolean): FakeCtrl => ({
      disabled,
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
    });
    const editableBtn = makeCtrl(false);
    const alreadyDisabledBtn = makeCtrl(true);
    const listeners = new Map<string, (e: unknown) => void>();
    const fakeRoot = {
      querySelectorAll(sel: string) {
        if (sel === '[data-ro-disabled]') return [editableBtn, alreadyDisabledBtn].filter((c) => 'data-ro-disabled' in c.attrs);
        return [editableBtn, alreadyDisabledBtn];
      },
      addEventListener(type: string, fn: (e: unknown) => void) { listeners.set(type, fn); },
      removeEventListener(type: string) { listeners.delete(type); },
    };
    const OrigMO = (globalThis as { MutationObserver?: unknown }).MutationObserver;
    (globalThis as { MutationObserver?: unknown }).MutationObserver = class {
      observe() { /* noop */ }
      disconnect() { /* noop */ }
    };
    try {
      setReadonly(true);
      const cleanup = installDomGuard(fakeRoot as unknown as HTMLElement, () => {});
      expect(editableBtn.disabled).toBe(true);
      expect(editableBtn.attrs['data-ro-disabled']).toBe('');
      expect(alreadyDisabledBtn.disabled).toBe(true);
      expect(alreadyDisabledBtn.attrs['data-ro-disabled']).toBeUndefined();

      cleanup();
      expect(editableBtn.disabled).toBe(false);
      expect(editableBtn.attrs['data-ro-disabled']).toBeUndefined();
      expect(alreadyDisabledBtn.disabled).toBe(true);
    } finally {
      (globalThis as { MutationObserver?: unknown }).MutationObserver = OrigMO;
    }
  });
});
