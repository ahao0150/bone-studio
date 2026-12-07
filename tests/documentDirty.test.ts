/**
 * 未保存判定：改为比较撤销栈顶快照后，保存/编辑的状态机必须仍然正确。
 */
import { describe, expect, it } from 'vitest';
import { historyTopSig, isDocumentDirty, type OpenDocument } from '../src/ui/app/appHelpers';

function docWith(stack: string[], index: number, savedSignature?: string): OpenDocument {
  return {
    id: 'd1', name: 'demo', collabKey: 'demo',
    player: null as never, atlasUrl: null, texture: null,
    history: { stack, index },
    savedSignature,
  } as OpenDocument;
}

describe('未保存判定', () => {
  it('栈顶与保存快照一致时不算脏', () => {
    expect(isDocumentDirty(docWith(['A', 'B'], 1, 'B'))).toBe(false);
  });

  it('编辑后栈顶变了就算脏', () => {
    expect(isDocumentDirty(docWith(['A', 'B', 'C'], 2, 'B'))).toBe(true);
  });

  it('撤销回保存点后重新算干净', () => {
    expect(isDocumentDirty(docWith(['A', 'B', 'C'], 1, 'B'))).toBe(false);
  });

  it('保存后把栈顶记为基准即可转干净', () => {
    const doc = docWith(['A', 'B', 'C'], 2, 'B');
    expect(isDocumentDirty(doc)).toBe(true);
    doc.savedSignature = historyTopSig(doc);
    expect(isDocumentDirty(doc)).toBe(false);
  });

  it('没有保存指纹时退回 dirty 标记', () => {
    expect(isDocumentDirty(docWith([], -1, undefined))).toBe(false);
    const dirtyDoc = { ...docWith([], -1, undefined), dirty: true } as OpenDocument;
    expect(isDocumentDirty(dirtyDoc)).toBe(true);
  });

  it('空栈不会崩', () => {
    expect(() => isDocumentDirty(docWith([], -1, 'X'))).not.toThrow();
  });
});
