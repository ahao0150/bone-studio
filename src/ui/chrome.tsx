import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { t } from '../i18n';
import { getDesktopBridge } from './app/desktopBridge';

export type ToolId =
  | 'select' | 'pose' | 'bone' | 'weight'
  | 'move' | 'rotate' | 'scale' | 'free'
  | 'mesh' | 'meshAdd' | 'meshDelete' | 'meshEdge' | 'meshOutline'
  | 'pan';

export interface ToolDef {
  id: ToolId;
  name: string;
  key: string;
  icon: string;
  hint: string;
}

/** Tool list follows the original DragonBones single-key bindings. */
export const TOOLS: ToolDef[] = [
  { id: 'select', name: '选择', key: 'Q', icon: 'cursor', hint: '选择骨骼 / 槽位 / 显示对象' },
  { id: 'pose', name: '姿态', key: 'W', icon: 'star', hint: '拖骨骼摆姿态（装配模式改绑定姿态，动画模式写关键帧）' },
  { id: 'bone', name: '创建骨骼', key: 'E', icon: 'bone', hint: '在舞台拖拽绘制新骨骼（仅骨架装配模式）' },
  { id: 'weight', name: '权重', key: 'R', icon: 'drop', hint: '编辑网格顶点权重（装配/动画模式均可用）' },
  { id: 'move', name: '平移', key: 'Z', icon: 'move', hint: '平移骨骼（拖动写关键帧）' },
  { id: 'rotate', name: '旋转', key: 'X', icon: 'rotate', hint: '拖骨片旋转（红拨杆同效）' },
  { id: 'scale', name: '缩放', key: 'C', icon: 'scale', hint: '拖绿块 / 骨片自由缩放（宽高各改各的）' },
  { id: 'free', name: '自由变换', key: 'V', icon: 'free', hint: '黄点缩放，红绿箭头分轴平移，按住骨片自由平移' },
  // 网格三工具是上下文快捷键：进入网格模式后 B/N/M 才切换它们，非网格模式下 B/N/M 是选父/子/兄弟
  { id: 'mesh', name: '网格编辑', key: 'B', icon: 'mesh', hint: '网格编辑 / FFD 变形（装配模式打开编辑栏，动画模式拖顶点做 FFD）' },
  { id: 'meshAdd', name: '添加网格点', key: 'N', icon: 'meshPlus', hint: '在网格边线上插入顶点（网格模式下 N）' },
  { id: 'meshDelete', name: '删除网格点', key: 'M', icon: 'meshMinus', hint: '删除网格顶点与相关三角形（网格模式下 M）' },
  // 官方 TOOL_ADD_EDGE(9)：两点画一条手绘边（点已有边则删除）
  { id: 'meshEdge', name: '添加边线', key: 'K', icon: 'grid', hint: '依次点两个顶点画一条边线；点已有的边线则删除它' },
  // 官方 TOOL_OUTLINE(3) / Mesh.tool.outline：连续点轮廓，点回起点闭合后重建网格
  { id: 'meshOutline', name: '重绘网格边线', key: 'L', icon: 'meshOutline', hint: '依次点击轮廓点，点回起点闭合即重建网格（会清空已有点 / 权重 / FFD 关键帧）' },
  { id: 'pan', name: '抓手', key: 'H', icon: 'hand', hint: '拖动舞台（或鼠标中键；时间轴聚焦时 H = 下一关键帧）' },
];

/** 播放中锁死的工具。抓手与适应窗口不在这张表里，播放时仍可用。 */
export const PLAYBACK_LOCKED_TOOLS: readonly ToolId[] = TOOLS
  .map((entry) => entry.id)
  .filter((id) => id !== 'pan');

/**
 * 会改网格拓扑或边线的工具。动画制作里锁住，且收在悬浮 MeshEditorBar 内，不常驻左栏。
 * `mesh`（拖顶点）不在这里：动画模式下它写的是 FFD 偏移，不改基础网格。
 */
export const STRUCTURE_MESH_TOOLS: readonly ToolId[] = ['meshAdd', 'meshDelete', 'meshEdge', 'meshOutline'];

/**
 * 变换子模式（官方 `TransformBar` / Z/X/C/V）：挂在「选择 (Q)」大工具下的 4 种摇杆样式，
 * 不再在左侧主工具栏重复出现。
 */
export const TRANSFORM_TOOLS: readonly ToolId[] = ['move', 'rotate', 'scale', 'free'];

/**
 * 左侧工具栏精简集合（6 个主工具 + 适应窗口）：
 * 移除冗余的 Z/X/C/V（收口到底部变换条）与结构网格子工具（收口到悬浮 MeshEditorBar）。
 */
export const RAIL_TOOLS: readonly ToolDef[] = TOOLS.filter(
  (entry) => !STRUCTURE_MESH_TOOLS.includes(entry.id) && !TRANSFORM_TOOLS.includes(entry.id),
);

export interface ToolLock {
  ids: readonly ToolId[];
  reason: string;
}

/** 在这些工具前插入逻辑分组分隔线：选择/姿态/骨骼/权重 | 网格 | 抓手 | 适应窗口 */
const RAIL_SEP_BEFORE = new Set<ToolId>(['mesh', 'pan']);

function railEntryMeta(entry: ToolDef, editMode?: 'armature' | 'animation'): { name: string; hint: string } {
  if (entry.id === 'mesh') {
    return editMode === 'animation'
      ? { name: '网格 FFD 变形', hint: '拖动网格顶点写入当前帧 FFD 变形关键帧' }
      : { name: '网格编辑', hint: '打开网格编辑栏（加点 / 删点 / 连线 / 重绘轮廓）' };
  }
  if (entry.id === 'pose') {
    return editMode === 'animation'
      ? { name: '姿态', hint: '拖动骨骼旋转摆姿态并记录关键帧' }
      : { name: '姿态', hint: '拖动骨骼旋转调整绑定姿态' };
  }
  return { name: entry.name, hint: entry.hint };
}

export function ToolRail({
  tool, onTool, onFit, locks, editMode,
}: {
  tool: ToolId;
  onTool: (id: ToolId) => void;
  onFit: () => void;
  /** 按顺序匹配，先命中的原因生效（播放锁放前面）。 */
  locks?: readonly ToolLock[];
  editMode?: 'armature' | 'animation';
}) {
  const reasonFor = (id: ToolId): string | undefined => {
    for (const lock of locks ?? []) {
      if (lock.ids.includes(id)) return lock.reason;
    }
    return undefined;
  };
  return (
    <div className="toolrail">
      {RAIL_TOOLS.map((entry) => {
        const reason = reasonFor(entry.id);
        const meta = railEntryMeta(entry, editMode);
        const isActive = entry.id === tool
          || (entry.id === 'select' && TRANSFORM_TOOLS.includes(tool))
          || (entry.id === 'mesh' && STRUCTURE_MESH_TOOLS.includes(tool));
        return (
          <Fragment key={entry.id}>
            {RAIL_SEP_BEFORE.has(entry.id) && <div className="rail-sep" />}
            <button
              data-tool={entry.id}
              className={isActive ? 'active' : ''}
              disabled={reason !== undefined}
              title={reason
                ? `${t(meta.name)} (${entry.key}) — ${reason}`
                : `${t(meta.name)} (${entry.key}) — ${t(meta.hint)}`}
              onClick={() => { if (!reason) onTool(entry.id); }}
            >
              <Icon name={entry.icon} size={15} />
            </button>
          </Fragment>
        );
      })}
      <div className="rail-sep" />
      <button data-tool="fit" title="适应窗口 (F)" onClick={onFit}><Icon name="fit" size={15} /></button>
    </div>
  );
}

export interface MenuEntry {
  label?: string;
  accel?: string;
  onSelect?: () => void;
  disabled?: boolean;
  checked?: boolean;
  kind?: 'item' | 'sep';
  children?: MenuEntry[];
  rawLabel?: boolean;
  title?: string;
  dataHook?: string;
}

export interface MenuDef {
  label: string;
  items: MenuEntry[];
}

export function MenuBar({
  title, menus, right,
}: {
  title: string;
  menus: MenuDef[];
  right?: ReactNode;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [subOpen, setSubOpen] = useState<number | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSubOpen(null);
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!hostRef.current?.contains(event.target as Node)) {
        setOpen(null);
        setSubOpen(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(null);
      setSubOpen(null);
    };
    document.addEventListener('mousedown', close);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const closeAllMenus = () => {
    setOpen(null);
    setSubOpen(null);
  };

  const desktopBridge = getDesktopBridge();
  return (
    <div
      className={`menubar${desktopBridge ? ' is-desktop' : ''}`}
      ref={hostRef}
      onDoubleClick={(event) => {
        if (!desktopBridge) return;
        const target = event.target as HTMLElement;
        if (target.closest('button, select, input, a, .menu-pop')) return;
        void desktopBridge.toggleMaximize();
      }}
    >
      <div className="menubar-left">
        <span className="brand">
          <span className="brand-mark"><Icon name="logo" size={13} /></span>
          <span>{title}</span>
        </span>
        {menus.map((menu) => (
          <div key={menu.label} className={`menu-item${open === menu.label ? ' open' : ''}`}>
            <button
              onClick={() => setOpen(open === menu.label ? null : menu.label)}
              onMouseEnter={() => { if (open) setOpen(menu.label); }}
            >
              {t(menu.label)}
            </button>
            {open === menu.label && (
              <div className="menu-pop">
                {menu.items.map((entry, index) => {
                  if (entry.kind === 'sep') return <hr key={`sep-${index}`} />;
                  const hasChildren = Boolean(entry.children && entry.children.length > 0);
                  const displayLabel = entry.rawLabel ? (entry.label ?? '') : t(entry.label ?? '');
                  if (hasChildren) {
                    return (
                      <div
                        key={`${entry.label ?? ''}-${index}`}
                        className={`menu-sub-wrap${subOpen === index ? ' open' : ''}`}
                        onMouseEnter={() => { if (!entry.disabled) setSubOpen(index); }}
                      >
                        <button
                          type="button"
                          disabled={entry.disabled}
                          title={entry.title}
                          data-menu-item={entry.dataHook}
                          onClick={() => { if (!entry.disabled) setSubOpen(subOpen === index ? null : index); }}
                        >
                          <span>{displayLabel}</span>
                          <span className="menu-sub-arrow">›</span>
                        </button>
                        {subOpen === index && !entry.disabled && (
                          <div className="menu-pop menu-sub" data-menu-sub="">
                            {entry.children!.map((sub, subIdx) => (
                              sub.kind === 'sep' ? (
                                <hr key={`sub-sep-${subIdx}`} />
                              ) : (
                                <button
                                  key={`${sub.label ?? ''}-${subIdx}`}
                                  type="button"
                                  className={sub.checked ? 'checked' : undefined}
                                  disabled={sub.disabled}
                                  title={sub.title}
                                  data-menu-item={sub.dataHook}
                                  onClick={() => { closeAllMenus(); sub.onSelect?.(); }}
                                >
                                  <span className="menu-item-label">{sub.checked ? '✓ ' : ''}{sub.rawLabel ? (sub.label ?? '') : t(sub.label ?? '')}</span>
                                  {sub.accel && <kbd>{sub.accel}</kbd>}
                                </button>
                              )
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  }
                  return (
                    <button
                      key={`${entry.label ?? ''}-${index}`}
                      type="button"
                      className={entry.checked ? 'checked' : undefined}
                      disabled={entry.disabled}
                      title={entry.title}
                      data-menu-item={entry.dataHook}
                      onMouseEnter={() => setSubOpen(null)}
                      onClick={() => { closeAllMenus(); entry.onSelect?.(); }}
                    >
                      <span>{entry.checked ? '✓ ' : ''}{displayLabel}</span>
                      {entry.accel && <kbd>{entry.accel}</kbd>}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="menubar-right">
        {right}
      </div>
    </div>
  );
}

function WorkspaceModes({ mode, allowArmatureMode, onChange }: {
  mode: 'armature' | 'animation';
  allowArmatureMode: boolean;
  onChange: (mode: 'armature' | 'animation') => void;
}) {
  return (
    <div className="workbar" data-workbar="" role="group" aria-label="编辑模式">
      {([['armature', '骨架装配'], ['animation', '动画制作']] as const)
        .filter(([id]) => allowArmatureMode || id !== 'armature')
        .map(([id, label]) => (
          <button key={id} type="button" className={`worklink${mode === id ? ' active' : ''}`}
            data-work-mode={id} aria-pressed={mode === id}
            title={allowArmatureMode ? `${label}（Ctrl+Tab 切换）` : label}
            onClick={() => onChange(id)}>
            {label}
          </button>
        ))}
    </div>
  );
}

export function DocumentControls({
  mode, allowArmatureMode, onChangeMode, propertiesOpen, onToggleProperties,
  canUndo, canRedo, onUndo, onRedo, saveStatus,
}: {
  mode: 'armature' | 'animation';
  allowArmatureMode: boolean;
  onChangeMode: (mode: 'armature' | 'animation') => void;
  propertiesOpen: boolean;
  onToggleProperties: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  saveStatus: string;
}) {
  return (
    <div className="document-controls" role="group" aria-label="编辑工作区"
      onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation(); }}>
      <HeadButton dataHook="toggle-properties" icon="layers" title="属性面板" pressed={propertiesOpen} onClick={onToggleProperties} />
      <WorkspaceModes mode={mode} allowArmatureMode={allowArmatureMode} onChange={onChangeMode} />
      <div className="history-controls" role="group" aria-label="编辑历史">
        <HeadButton dataHook="undo" icon="undo" title="撤销（Ctrl+Z）" disabled={!canUndo} onClick={onUndo} />
        <HeadButton dataHook="redo" icon="redo" title="重做（Ctrl+Y）" disabled={!canRedo} onClick={onRedo} />
      </div>
      <span className="document-save-state" data-save-state={saveStatus}>
        <Icon name={saveStatus === '只读' ? 'lock' : 'save'} size={12} />
        <span>{saveStatus}</span>
      </span>
    </div>
  );
}

export function Tabs({
  tabs, active, onChange, tools,
}: {
  tabs: Array<{ id: string; name: string }>;
  active: string;
  onChange: (id: string) => void;
  tools?: ReactNode;
}) {
  return (
    <div className="tabs">
      {tabs.map((tab) => (
        <button key={tab.id} data-tab={tab.id} className={tab.id === active ? 'active' : ''} onClick={() => onChange(tab.id)}>
          {t(tab.name)}
        </button>
      ))}
      {tools && <div className="tab-tools">{tools}</div>}
    </div>
  );
}

export function Panel({
  title, icon, actions, children, className, bodyClassName,
}: {
  title: string;
  icon?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <div className={`panel${className ? ` ${className}` : ''}`}>
      <div className="panel-head">
        {icon && <Icon name={icon} size={13} />}
        <span className="panel-title">{t(title)}</span>
        <span className="spacer" />
        {actions}
      </div>
      <div className={`panel-body${bodyClassName ? ` ${bodyClassName}` : ''}`}>{children}</div>
    </div>
  );
}

export function HeadButton({
  icon, title, onClick, active, dataHook, disabled, pressed,
}: {
  icon: string; title: string; onClick?: () => void; active?: boolean; dataHook?: string;
  disabled?: boolean;
  /** 两态按钮（如「智能过滤」）：渲染 `aria-pressed` 与 `data-pressed`，供端到端断言 */
  pressed?: boolean;
}) {
  return (
    <button
      className={`head-btn${active ? ' on' : ''}`}
      data-head-btn={dataHook}
      data-pressed={pressed === undefined ? undefined : (pressed ? 'on' : 'off')}
      aria-pressed={pressed}
      aria-label={title}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} size={13} />
    </button>
  );
}

export function StatusBar({ children }: { children: ReactNode }) {
  return <div className="statusbar">{children}</div>;
}

export function Check({
  checked, onChange, label,
}: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      {label}
    </label>
  );
}


