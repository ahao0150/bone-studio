import type { CSSProperties, RefObject } from 'react';
import type { SlotOrderMode } from '../../core/editing';

export interface StageContextMenuState {
  x: number;
  y: number;
  bone: string | null;
  slot: string | null;
}

export interface AppContextMenusProps {
  stageMenu: StageContextMenuState | null;
  stageMenuRef: RefObject<HTMLDivElement>;
  stageMenuStyle: CSSProperties;
  editMode: 'armature' | 'animation';
  sheetEditing: boolean;
  lockedBones: Set<string>;
  hiddenBones: Set<string>;
  onClose: () => void;
  onInsertBone: (bone: string) => void;
  onInsertSlot: (bone: string) => void;
  onInsertBBox: (bone: string) => void;
  onDuplicateBone: (bone: string) => void;
  onCopyBone: (bone: string) => void;
  onPasteBone: (bone: string) => void;
  onSelectivePaste: (bone: string) => void;
  onSetParent: (bone: string) => void;
  onCopyTransform: () => void;
  onPasteTransform: () => void;
  onRenameSelection: () => void;
  onDeleteBone: (bone: string) => void;
  onToggleLockBone: (bone: string) => void;
  onToggleHideBone: (bone: string) => void;
  onApplyBonePattern: (name: string, mode: 'others' | 'irrelevant' | 'related', kind: 'hide' | 'lock') => void;
  onShowAll: () => void;
  onSelectRelative: (kind: 'parent' | 'child' | 'brother') => void;
  onSelectChildSlots: (bone: string) => void;
  onInvertBoneSelection: () => void;
  onDeleteSlot: (slot: string) => void;
  onReorderSlot: (slot: string, mode: SlotOrderMode) => void;
  onCopySlotProperty: (slot: string) => void;
  onPasteSlotProperty: (slot: string) => void;
  onSwapImage: (slot: string) => void;
  onApplySlotPattern: (slot: string, kind: 'hide' | 'lock') => void;
  onShowInLibrary: (slot: string) => void;
  onConvertToMesh: (slot: string) => void;
  onConvertToImage: (slot: string) => void;
  onConvertToSymbol: (slot: string) => void;
  onCopyDisplay: (slot: string) => void;
  onPasteDisplay: (slot: string) => void;
  onSwitchDisplay: (slot: string) => void;
  onDeleteDisplay: (slot: string) => void;
  onSelectAllSlots: () => void;
  onInvertSlotSelection: () => void;
}

export function AppContextMenus(props: AppContextMenusProps) {
  const { stageMenu, stageMenuRef, stageMenuStyle, editMode, sheetEditing, lockedBones, hiddenBones, onClose } = props;
  if (!stageMenu) return null;

  if (stageMenu.bone) {
    const bone = stageMenu.bone;
    return (
      <>
        <div className="stage-menu-backdrop" onClick={onClose} onContextMenu={onClose} />
        <div className="stage-menu" data-stage-menu={bone} ref={stageMenuRef} style={stageMenuStyle}>
          <div className="stage-menu-sub">
            <button type="button" data-stage-action="insert">插入</button>
            <div className="stage-submenu">
              <button data-stage-action="insertBone" onClick={() => { onClose(); props.onInsertBone(bone); }}>骨骼</button>
              <button data-stage-action="insertSlot" onClick={() => { onClose(); props.onInsertSlot(bone); }}>插槽</button>
              <button data-stage-action="insertBBox" onClick={() => { onClose(); props.onInsertBBox(bone); }}>边界框</button>
            </div>
          </div>
          <div className="stage-menu-scroll">
            <hr />
            <button data-stage-action="duplicate" onClick={() => { onClose(); props.onDuplicateBone(bone); }}>克隆</button>
            <button data-stage-action="copyBone" onClick={() => { onClose(); props.onCopyBone(bone); }}>复制</button>
            <button data-stage-action="pasteBone" onClick={() => { onClose(); props.onPasteBone(bone); }}>粘贴</button>
            <button data-stage-action="selectivePaste" onClick={() => { onClose(); props.onSelectivePaste(bone); }}>选择性粘贴</button>
            <button data-stage-action="setParent" onClick={() => { onClose(); props.onSetParent(bone); }}>设置父级</button>
            <button data-stage-action="copyTransform" onClick={() => { onClose(); props.onCopyTransform(); }}>复制变换</button>
            <button data-stage-action="pasteTransform" onClick={() => { onClose(); props.onPasteTransform(); }}>粘贴变换</button>
            <hr />
            <button data-stage-action="rename" onClick={() => { onClose(); props.onRenameSelection(); }}>重命名...</button>
            <button data-stage-action="delete" onClick={() => { onClose(); props.onDeleteBone(bone); }}>删除</button>
            <hr />
            <button data-stage-action="lock" onClick={() => { onClose(); props.onToggleLockBone(bone); }}>{lockedBones.has(bone) ? '解锁' : '锁定'}</button>
            <button data-stage-action="hideBone" onClick={() => { onClose(); props.onToggleHideBone(bone); }}>{hiddenBones.has(bone) ? '显示' : '隐藏'}</button>
            <button data-stage-action="hideOthers" onClick={() => { onClose(); props.onApplyBonePattern(bone, 'others', 'hide'); }}>隐藏其他</button>
            <button data-stage-action="hideIrrelevant" onClick={() => { onClose(); props.onApplyBonePattern(bone, 'irrelevant', 'hide'); }}>隐藏无关</button>
            <button data-stage-action="hideRelated" onClick={() => { onClose(); props.onApplyBonePattern(bone, 'related', 'hide'); }}>隐藏相关</button>
            <button data-stage-action="lockOthers" onClick={() => { onClose(); props.onApplyBonePattern(bone, 'others', 'lock'); }}>锁定其他</button>
            <button data-stage-action="lockIrrelevant" onClick={() => { onClose(); props.onApplyBonePattern(bone, 'irrelevant', 'lock'); }}>锁定无关</button>
            <button data-stage-action="lockRelated" onClick={() => { onClose(); props.onApplyBonePattern(bone, 'related', 'lock'); }}>锁定相关</button>
            <button data-stage-action="showAll" onClick={() => { onClose(); props.onShowAll(); }}>显示并解锁全部</button>
            <hr />
            <button data-stage-action="selectParent" onClick={() => { onClose(); props.onSelectRelative('parent'); }}>选择父级</button>
            <button data-stage-action="selectChildBones" onClick={() => { onClose(); props.onSelectRelative('child'); }}>选择子骨骼</button>
            <button data-stage-action="selectChildSlots" onClick={() => { onClose(); props.onSelectChildSlots(bone); }}>选择子插槽</button>
            <button data-stage-action="selectInverse" onClick={() => { onClose(); props.onInvertBoneSelection(); }}>反选</button>
          </div>
        </div>
      </>
    );
  }

  if (stageMenu.slot) {
    const slot = stageMenu.slot;
    return (
      <>
        <div className="stage-menu-backdrop" onClick={onClose} onContextMenu={onClose} />
        <div className="stage-menu" data-stage-slot-menu={slot} ref={stageMenuRef} style={stageMenuStyle}>
          <div className="stage-menu-scroll">
            <button data-stage-action="deleteSlot" onClick={() => { onClose(); props.onDeleteSlot(slot); }}>删除插槽</button>
            <hr />
            <button data-stage-action="bringForward" onClick={() => { onClose(); props.onReorderSlot(slot, 'forward'); }}>移到上一层</button>
            <button data-stage-action="sendBackward" onClick={() => { onClose(); props.onReorderSlot(slot, 'backward'); }}>移到下一层</button>
            <button data-stage-action="bringToFront" onClick={() => { onClose(); props.onReorderSlot(slot, 'front'); }}>移到最上层</button>
            <button data-stage-action="sendToBottom" onClick={() => { onClose(); props.onReorderSlot(slot, 'bottom'); }}>移到最下层</button>
            <hr />
            <button data-stage-action="copySlotProperty" onClick={() => { onClose(); props.onCopySlotProperty(slot); }}>复制插槽属性</button>
            <button data-stage-action="pasteSlotProperty" onClick={() => { onClose(); props.onPasteSlotProperty(slot); }}>粘贴插槽属性</button>
            <hr />
            <button
              data-stage-action="swapImage"
              disabled={editMode !== 'armature'}
              title={editMode === 'armature' ? '替换图片' : sheetEditing ? '序列帧不使用骨架装配' : '替换图片只在骨架装配模式下可用（Ctrl+Tab 切换）'}
              onClick={() => { props.onSwapImage(slot); }}
            >替换图片...</button>
            <button data-stage-action="hideOthersLayer" onClick={() => { onClose(); props.onApplySlotPattern(slot, 'hide'); }}>隐藏其他</button>
            <button data-stage-action="lockOthersLayer" onClick={() => { onClose(); props.onApplySlotPattern(slot, 'lock'); }}>锁定其他</button>
            <button data-stage-action="showInLibrary" onClick={() => { onClose(); props.onShowInLibrary(slot); }}>在资源库中显示</button>
            <hr />
            <button
              data-stage-action="convertToMesh"
              disabled={editMode !== 'armature'}
              title={editMode === 'armature' ? '转换为网格' : sheetEditing ? '序列帧不使用骨架装配' : '转换为网格只在骨架装配模式下可用（Ctrl+Tab 切换）'}
              onClick={() => { props.onConvertToMesh(slot); }}
            >转换为网格</button>
            <button data-stage-action="convertToImage" onClick={() => { onClose(); props.onConvertToImage(slot); }}>转换为图片</button>
            <button data-stage-action="convertToSymbol" onClick={() => { onClose(); props.onConvertToSymbol(slot); }}>转换为元件...</button>
            <hr />
            <button data-stage-action="copyDisplay" onClick={() => { onClose(); props.onCopyDisplay(slot); }}>复制显示对象</button>
            <button data-stage-action="pasteDisplay" onClick={() => { onClose(); props.onPasteDisplay(slot); }}>粘贴显示对象</button>
            <button data-stage-action="switchDisplay" onClick={() => { onClose(); props.onSwitchDisplay(slot); }}>切换显示对象</button>
            <button data-stage-action="deleteDisplay" onClick={() => { onClose(); props.onDeleteDisplay(slot); }}>删除显示对象</button>
            <hr />
            <button data-stage-action="selectAllSlots" onClick={() => { onClose(); props.onSelectAllSlots(); }}>选择全部插槽</button>
            <button data-stage-action="invertSlotSelection" onClick={() => { onClose(); props.onInvertSlotSelection(); }}>反选插槽</button>
          </div>
        </div>
      </>
    );
  }

  return null;
}
