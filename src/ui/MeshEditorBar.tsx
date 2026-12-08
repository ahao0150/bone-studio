/**
 * 网格编辑悬浮工具栏（借鉴 Zipzi 2D 统一智能交互 + 保留官方 DragonBones 属性/钩子）。
 *
 * 保留所有既有 `data-*` 钩子：
 *   `data-mesh-editor-bar`、`data-mesh-deform`、`data-mesh-tool`、`data-mesh-reset-bar`、
 *   `data-mesh-density-bar`、`data-mesh-auto-bar`、`data-mesh-info`、`data-mesh-close`。
 */
import type { ToolId } from './chrome';
import { Icon } from './icons';

export interface MeshEditorBarProps {
  /** 正在编辑的网格槽位 */
  slot: string;
  /** 顶点数 */
  vertexCount: number;
  /** 三角形面数 */
  triangleCount?: number;
  /** 当前选中的顶点数 */
  selectedCount?: number;
  tool: ToolId;
  spine?: boolean;
  onTool: (id: ToolId) => void;
  /** 勾选=编辑变形层(FFD)；不勾=编辑基础网格并只显示当前网格 */
  deform: boolean;
  onDeform: (value: boolean) => void;
  /** 基础网格拖动顶点时是否联动更新 UV（固定贴图、改变覆盖范围） */
  uvLinked?: boolean;
  onUvLinked?: (value: boolean) => void;
  /** 自动生成边线时是否同步生成内部采样点 */
  interiorPoints?: boolean;
  onInteriorPoints?: (value: boolean) => void;
  density: number;
  onDensity: (value: number) => void;
  onAutoOutline: () => void;
  onDeleteSelected?: () => void;
  onReset: () => void;
  onClose: () => void;
}

const TOOL_BUTTONS: Array<{ id: ToolId; icon: string; label: string; hint: string }> = [
  { id: 'mesh', icon: 'cursor', label: '智能编辑 (B)', hint: '拖动点 / 框选多点 / 双击插点 / Ctrl+拖连线' },
  { id: 'meshAdd', icon: 'meshPlus', label: '加点 (N)', hint: '在边线或三角形内部插入顶点' },
  { id: 'meshDelete', icon: 'meshMinus', label: '删点 (M)', hint: '删除顶点并自动重三角化' },
  { id: 'meshEdge', icon: 'control', label: '连线 (K)', hint: '点击两顶点建立或移除约束边' },
];

export function MeshEditorBar({
  slot, vertexCount, triangleCount, selectedCount = 0, tool, spine = false, onTool, deform, onDeform,
  uvLinked = true, onUvLinked, interiorPoints = true, onInteriorPoints,
  density, onDensity, onAutoOutline, onDeleteSelected, onReset, onClose,
}: MeshEditorBarProps) {
  return (
    <div className="mesh-editor-bar" data-mesh-editor-bar={slot}>
      <div className="meb-head">
        <span className="meb-brand">
          <Icon name="mesh" size={13} />
          <span className="meb-title">编辑网格</span>
          <span className="meb-slot-pill" title={slot}>{slot}</span>
        </span>
        <div className="meb-seg" role="group" aria-label="编辑层级">
          <button
            type="button"
            className={`meb-seg-btn${!deform ? ' on' : ''}`}
            disabled={spine && deform}
            title="基础网格：修改顶点几何并隐藏其余干扰部件"
            onClick={() => onDeform(false)}
          >
            基础网格
          </button>
          <button
            type="button"
            className={`meb-seg-btn${deform ? ' on' : ''}`}
            disabled={spine && !deform}
            title="FFD 变形：拖动顶点写入当前帧的网格变形关键帧"
            onClick={() => onDeform(true)}
          >
            FFD 变形
            <input
              type="checkbox"
              className="meb-deform-input"
              data-mesh-deform={deform ? '1' : '0'}
              checked={deform}
              disabled={spine}
              aria-label="变形"
              onChange={(event) => onDeform(event.target.checked)}
            />
          </button>
        </div>
        <span className="meb-stats">
          <span className="meb-info" data-mesh-info={vertexCount}>
            {vertexCount} 点{triangleCount !== undefined ? ` · ${triangleCount} 面` : ''}
          </span>
          {selectedCount > 0 && (
            <span className="meb-sel-pill">
              已选 {selectedCount}
              {onDeleteSelected && !deform && (
                <button
                  type="button"
                  className="meb-sel-del"
                  data-mesh-del-selected=""
                  title="删除选中顶点 (Delete)"
                  onClick={onDeleteSelected}
                >
                  <Icon name="trash" size={11} />
                </button>
              )}
            </span>
          )}
        </span>
        <span
          className="meb-help"
          title="拖动顶点移动 · 拖空白处框选 · 双击插点 · Ctrl+拖顶点连线 · Delete 删除 · Esc 退出"
        >
          ?
        </span>
        <button className="meb-close" data-mesh-close="" title="退出网格编辑 (Esc)" onClick={onClose}>
          <Icon name="x" size={12} />
        </button>
      </div>
      <div className="meb-row">
        <div className="meb-group">
          {TOOL_BUTTONS.map((entry) => {
            const topoLocked = deform && entry.id !== 'mesh';
            return (
              <button
                key={entry.id}
                type="button"
                className={`meb-tool${tool === entry.id ? ' active' : ''}`}
                data-mesh-tool={entry.id}
                disabled={topoLocked}
                title={topoLocked ? '在骨架装配中修改网格拓扑' : `${entry.label}：${entry.hint}`}
                onClick={() => { if (!topoLocked) onTool(entry.id); }}
              >
                <Icon name={entry.icon} size={14} />
              </button>
            );
          })}
          <button
            type="button"
            className={`meb-tool${tool === 'meshOutline' ? ' active' : ''}`}
            data-mesh-tool="meshOutline"
            disabled={deform}
            title={deform
              ? '切换到「基础网格」才能修改网格拓扑'
              : (tool === 'meshOutline'
                ? '再次点击或按 Esc 取消重绘轮廓并恢复原网格'
                : '重绘轮廓 (L)：先移除已有顶点，在完整原图上依次绘制轮廓，点回起点闭合即裁剪输出')}
            onClick={() => { if (!deform) onTool(tool === 'meshOutline' ? 'mesh' : 'meshOutline'); }}
          >
            <Icon name="meshOutline" size={14} />
          </button>
        </div>
        <span className="meb-sep" />
        <label
          className={`meb-toggle${uvLinked && !deform ? ' on' : ''}${deform ? ' disabled' : ''}`}
          title="UV 联动：编辑基础网格时固定贴图位置，仅改变网格覆盖范围（借鉴 Zipzi 2D）"
        >
          <input
            type="checkbox"
            data-mesh-uv-link={uvLinked ? '1' : '0'}
            checked={uvLinked}
            disabled={deform}
            onChange={(event) => onUvLinked?.(event.target.checked)}
          />
          <span>UV 联动</span>
        </label>
        <span className="meb-sep" />
        {(!spine || !deform) && <div className="meb-group meb-gen">
          <span className="meb-label">密度</span>
          <input
            type="number"
            min={1}
            max={5}
            step={1}
            className="meb-density"
            data-mesh-density-bar=""
            title="密度 1~5：数值越大轮廓点与内部点越密"
            value={density}
            onChange={(event) => onDensity(Math.max(1, Math.min(5, Math.round(Number(event.target.value) || 1))))}
          />
          <label
            className={`meb-toggle${interiorPoints ? ' on' : ''}`}
            title="自动生成内部控制点：按六角网格在轮廓内采样，大幅提升蒙皮与 FFD 形变质量"
          >
            <input
              type="checkbox"
              data-mesh-interior={interiorPoints ? '1' : '0'}
              checked={interiorPoints}
              onChange={(event) => onInteriorPoints?.(event.target.checked)}
            />
            <span>内点</span>
          </label>
          <button
            type="button"
            className="meb-action primary"
            data-mesh-auto-bar=""
            title="按当前密度自动生成网格轮廓与内部三角网"
            onClick={onAutoOutline}
          >
            <Icon name="mesh" size={13} />
            <span>自动生成</span>
          </button>
          <button
            type="button"
            className="meb-tool"
            data-mesh-reset-bar=""
            title="重置：还原为覆盖整张图片的 4 个角点"
            onClick={onReset}
          >
            <Icon name="reset" size={13} />
          </button>
        </div>}
      </div>
    </div>
  );
}
