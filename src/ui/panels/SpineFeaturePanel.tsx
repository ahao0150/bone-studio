import { useState } from 'react';
import type { Player } from '../../core/player';
import {
  addSpineConstraint, clippingDeformKeyFrames, hasBinaryOnlySpineSource, hasEditableSpineSource,
  listSpineClippings, listSpineConstraints, listSpineSequences, patchSpineConstraintSetup,
  readClippingVerticesAtFrame, readSequenceKeyAtFrame, readSpineConstraintAtFrame,
  removeClippingDeformKeyframe, removeSequenceKeyframe, removeSlotClipping, removeSlotSequence,
  removeSpineConstraint, removeSpineConstraintKeyframe, sequenceKeyFrames,
  setClippingDeformKeyframe, setSequenceKeyframe, setSpineConstraintKeyframe,
  spineConstraintKeyFrames, upsertSlotClipping, upsertSlotSequence,
  type SpineConstraintItem, type SpineConstraintKind, type SpineSequenceMode,
} from '../../core/import/spineEdit';
import { Icon } from '../icons';

const CONSTRAINT_LABELS: Record<SpineConstraintKind, string> = {
  transform: '变换约束',
  path: '路径约束',
  physics: '物理约束',
  slider: '滑块约束',
};

const SEQ_MODES: Array<{ id: SpineSequenceMode; label: string }> = [
  { id: 'hold', label: '保持 (hold)' },
  { id: 'once', label: '单次 (once)' },
  { id: 'loop', label: '循环 (loop)' },
  { id: 'pingpong', label: '往复 (pingpong)' },
  { id: 'onceReverse', label: '倒放单次' },
  { id: 'loopReverse', label: '倒放循环' },
  { id: 'pingpongReverse', label: '倒放往复' },
];

export interface SpineFeaturePanelProps {
  player: Player;
  animationMode: boolean;
  frame: number;
  selectedSlot?: string | null;
  selectedTrack?: string | null;
  onBeforeMutate?: () => void;
  onMutate: (label: string) => void;
}

export function SpineFeaturePanel({
  player, animationMode, frame, selectedSlot, selectedTrack, onBeforeMutate, onMutate,
}: SpineFeaturePanelProps) {
  const arm = player.skeleton.armature;
  const source = arm.spineSource;
  const [newKind, setNewKind] = useState<SpineConstraintKind>('transform');
  const [selectedConstraint, setSelectedConstraint] = useState<string>('');
  if (!source) return null;

  if (hasBinaryOnlySpineSource(arm)) {
    return (
      <div className="prop-group" data-spine-feature-panel="">
        <div className="group-head">
          <Icon name="anchor" size={12} />
          <span>{`Spine ${source.version} 专有特性`}</span>
        </div>
        <div className="prop-row" style={{ gridTemplateColumns: '1fr' }}>
          <span className="label muted">此 .skel 可播放和按源版本导出。编辑请导入同版本的 Spine JSON。</span>
        </div>
      </div>
    );
  }
  if (!hasEditableSpineSource(arm)) return null;

  const version = source.version;
  const animName = player.animation?.name;
  const at = Math.round(frame);
  const skinName = player.skeleton.skinName || 'default';
  const constraints = listSpineConstraints(arm);
  const clippings = listSpineClippings(arm);
  const sequences = listSpineSequences(arm);
  const slotNames = (arm.slot ?? []).map((s) => s.name);
  const boneNames = (arm.bone ?? []).map((b) => b.name);
  const animNames = player.animationNames();

  // 如果时间轴选中了某条 Spine 约束轨道，优先聚焦它
  const trackFocused = selectedTrack?.startsWith('spine-')
    ? constraints.find((c) => selectedTrack === `spine-${c.kind}-${c.name}`)
    : undefined;
  const activeConstraint: SpineConstraintItem | undefined = trackFocused
    ?? constraints.find((c) => `${c.kind}:${c.name}` === selectedConstraint)
    ?? constraints[0];

  const commit = (run: () => boolean, label: string) => {
    onBeforeMutate?.();
    if (!run()) return;
    player.invalidateSpinePreview();
    onMutate(label);
  };

  const renderConstraintBody = (c: SpineConstraintItem) => {
    const vals = animationMode && animName
      ? readSpineConstraintAtFrame(arm, animName, c.kind, c.name, at)
      : {};
    const numProp = (k: string, def = 0) => (animationMode && animName && vals[k] !== undefined ? vals[k] : Number(c.props[k] ?? def));
    const isKeyed = (ch?: string) => Boolean(animationMode && animName && spineConstraintKeyFrames(arm, animName, c.kind, c.name, ch).includes(at));
    const toggleKey = (ch?: string) => {
      if (!animationMode || !animName) return;
      const keyed = isKeyed(ch);
      commit(
        () => (keyed
          ? removeSpineConstraintKeyframe(arm, animName, c.kind, c.name, at, ch)
          : setSpineConstraintKeyframe(arm, animName, c.kind, c.name, at, readSpineConstraintAtFrame(arm, animName, c.kind, c.name, at), ch)),
        keyed ? `删除 ${c.name} 第 ${at} 帧关键帧` : `设置 ${c.name} 第 ${at} 帧关键帧`,
      );
    };
    const updateNum = (field: string, value: number, ch?: string) => {
      if (!Number.isFinite(value)) return;
      if (animationMode && animName) {
        const cur = readSpineConstraintAtFrame(arm, animName, c.kind, c.name, at);
        commit(() => setSpineConstraintKeyframe(arm, animName, c.kind, c.name, at, { ...cur, [field]: value }, ch), `更新 ${c.name}.${field}`);
      } else {
        commit(() => patchSpineConstraintSetup(arm, c.kind, c.name, { [field]: value }), `更新约束 ${c.name}`);
      }
    };
    const numRow = (label: string, field: string, step: number, ch?: string, min?: number, max?: number) => {
      const keyed = isKeyed(ch);
      return (
        <div className="prop-row" key={`${c.kind}-${c.name}-${field}`}>
          <span className="ico" />
          <span className="label">{label}</span>
          <input
            type="number"
            step={step}
            min={min}
            max={max}
            data-spine-constraint-field={`${c.kind}:${c.name}:${field}`}
            value={Math.round(numProp(field) * 1000) / 1000}
            onChange={(e) => updateNum(field, Number(e.target.value), ch)}
          />
          <button
            type="button"
            className={`flag${keyed ? ' on' : ''}`}
            disabled={!animationMode || !animName}
            data-spine-constraint-key={`${c.kind}:${c.name}:${ch ?? 'all'}`}
            title={animationMode ? (keyed ? '删除当前帧关键帧' : '在当前帧打关键帧') : '切到动画制作打关键帧'}
            onClick={() => toggleKey(ch)}
          >
            <Icon name="key" size={11} />
          </button>
        </div>
      );
    };
    return (
      <div data-spine-constraint-editor={`${c.kind}:${c.name}`}>
        {c.kind === 'transform' && (
          <>
            <div className="prop-row">
              <span className="ico" />
              <span className="label">目标骨骼</span>
              <select
                value={c.target}
                disabled={animationMode}
                onChange={(e) => commit(() => patchSpineConstraintSetup(arm, 'transform', c.name, { target: e.target.value }), `修改 ${c.name} 目标`)}
              >
                {boneNames.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
              <span />
            </div>
            {numRow('旋转混合', 'mixRotate', 0.05, undefined, 0, 1)}
            {numRow('X 混合', 'mixX', 0.05, undefined, 0, 1)}
            {version !== '3.8' && numRow('Y 混合', 'mixY', 0.05, undefined, 0, 1)}
            {numRow('缩放X混合', 'mixScaleX', 0.05, undefined, 0, 1)}
            {version !== '3.8' && numRow('缩放Y混合', 'mixScaleY', 0.05, undefined, 0, 1)}
            {numRow('倾斜混合', 'mixShearY', 0.05, undefined, 0, 1)}
          </>
        )}
        {c.kind === 'path' && (
          <>
            <div className="prop-row">
              <span className="ico" />
              <span className="label">路径槽位</span>
              <select
                value={c.target}
                disabled={animationMode}
                onChange={(e) => commit(() => patchSpineConstraintSetup(arm, 'path', c.name, { target: e.target.value }), `修改 ${c.name} 路径槽位`)}
              >
                {slotNames.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <span />
            </div>
            {numRow('位置', 'position', 0.05, 'position')}
            {numRow('间距', 'spacing', 1, 'spacing')}
            {numRow('旋转混合', 'mixRotate', 0.05, 'mix', 0, 1)}
            {numRow('X 混合', 'mixX', 0.05, 'mix', 0, 1)}
          </>
        )}
        {c.kind === 'physics' && (
          <>
            {numRow('混合', 'mix', 0.05, 'mix', 0, 1)}
            {numRow('惯性', 'inertia', 0.05, 'inertia', 0, 10)}
            {numRow('强度', 'strength', 5, 'strength', 0, 1000)}
            {numRow('阻尼', 'damping', 0.05, 'damping', 0, 1)}
            {numRow('质量', 'mass', 0.1, 'mass', 0.01, 100)}
            {numRow('风力', 'wind', 0.5, 'wind')}
            {numRow('重力', 'gravity', 0.5, 'gravity')}
          </>
        )}
        {c.kind === 'slider' && (
          <>
            <div className="prop-row">
              <span className="ico" />
              <span className="label">驱动动画</span>
              <select
                value={String(c.props.animation ?? '')}
                disabled={animationMode}
                onChange={(e) => commit(() => patchSpineConstraintSetup(arm, 'slider', c.name, { animation: e.target.value }), `修改 ${c.name} 动画`)}
              >
                {animNames.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
              <span />
            </div>
            {numRow('时间', 'time', 0.05, 'time')}
            {numRow('混合', 'mix', 0.05, 'mix', 0, 1)}
          </>
        )}
      </div>
    );
  };

  const targetSlot = selectedSlot || slotNames[0] || '';
  const visibleClippings = selectedSlot ? clippings.filter((c) => c.slot === selectedSlot) : clippings;
  const visibleSequences = selectedSlot ? sequences.filter((s) => s.slot === selectedSlot) : sequences;

  return (
    <div data-spine-feature-panel="">
      {player.nativeSpine && selectedSlot && (
        <p className="dialog-note" data-spine-mesh-capabilities="">独立网格可在装配模式下拖点、加减顶点和重建拓扑，也可调整已有权重。</p>
      )}
      {/* 1. Spine 专有约束 */}
      <div className="prop-group" data-spine-constraints-group="">
        <div className="group-head">
          <Icon name="anchor" size={12} />
          <span>{`Spine 约束 (${constraints.length})`}</span>
          <span className="spacer" />
          <select
            style={{ width: 72, height: 18, fontSize: 11 }}
            value={newKind}
            data-spine-new-constraint-kind=""
            onChange={(e) => setNewKind(e.target.value as SpineConstraintKind)}
          >
            <option value="transform">变换</option>
            <option value="path">路径</option>
            {version !== '3.8' && <option value="physics">物理</option>}
            {version === '4.3' && <option value="slider">滑块</option>}
          </select>
          <button
            type="button"
            className="head-btn"
            data-spine-add-constraint=""
            title="新建 Spine 约束"
            onClick={() => {
              const name = `${newKind}_${constraints.length + 1}`;
              commit(() => addSpineConstraint(arm, newKind, { name }), `新建 ${CONSTRAINT_LABELS[newKind]} ${name}`);
              setSelectedConstraint(`${newKind}:${name}`);
            }}
          >
            +
          </button>
        </div>
        {constraints.length > 0 && activeConstraint ? (
          <>
            <div className="prop-row">
              <span className="ico" />
              <span className="label">约束</span>
              <select
                data-spine-constraint-select=""
                value={`${activeConstraint.kind}:${activeConstraint.name}`}
                onChange={(e) => setSelectedConstraint(e.target.value)}
              >
                {constraints.map((c) => (
                  <option key={`${c.kind}:${c.name}`} value={`${c.kind}:${c.name}`}>
                    {`[${CONSTRAINT_LABELS[c.kind].slice(0, 2)}] ${c.name}`}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="head-btn"
                data-spine-remove-constraint=""
                title="删除此约束"
                onClick={() => commit(() => removeSpineConstraint(arm, activeConstraint.kind, activeConstraint.name), `删除约束 ${activeConstraint.name}`)}
              >
                <Icon name="x" size={11} />
              </button>
            </div>
            {renderConstraintBody(activeConstraint)}
          </>
        ) : (
          <div className="prop-row" style={{ gridTemplateColumns: '1fr' }}>
            <span className="label muted">暂无 Spine 约束，点右上角 + 新建</span>
          </div>
        )}
      </div>

      {/* 2. Spine 裁剪（Clipping） */}
      <div className="prop-group" data-spine-clipping-group="">
        <div className="group-head">
          <Icon name="mesh" size={12} />
          <span>{`Spine 裁剪 (${visibleClippings.length})`}</span>
          <span className="spacer" />
          {targetSlot && (
            <button
              type="button"
              className="head-btn"
              data-spine-add-clipping=""
              title={`在槽位 ${targetSlot} 添加裁剪附件`}
              onClick={() => commit(() => upsertSlotClipping(arm, targetSlot, { end: slotNames[slotNames.length - 1] ?? '' }, skinName), `添加裁剪 ${targetSlot}`)}
            >
              +
            </button>
          )}
        </div>
        {visibleClippings.map((clip) => {
          const verts = animationMode && animName
            ? readClippingVerticesAtFrame(arm, animName, clip.skin, clip.slot, clip.attachment, at)
            : clip.vertices;
          const keyed = Boolean(animationMode && animName && clippingDeformKeyFrames(arm, animName, clip.skin, clip.slot, clip.attachment).includes(at));
          const vertexCount = Math.floor(verts.length / 2);
          return (
            <div key={`${clip.skin}:${clip.slot}:${clip.attachment}`} data-spine-clip-item={`${clip.slot}:${clip.attachment}`}>
              <div className="prop-row">
                <span className="ico" />
                <span className="label">{`${clip.slot}/${clip.attachment}`}</span>
                <select
                  data-spine-clip-end={`${clip.slot}:${clip.attachment}`}
                  value={clip.end}
                  onChange={(e) => commit(() => upsertSlotClipping(arm, clip.slot, { attachment: clip.attachment, end: e.target.value }, clip.skin), `修改裁剪结束槽位`)}
                >
                  <option value="">（末尾）</option>
                  {slotNames.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
                <button
                  type="button"
                  className={`flag${keyed ? ' on' : ''}`}
                  disabled={!animationMode || !animName}
                  data-spine-clip-key={`${clip.slot}:${clip.attachment}`}
                  title={animationMode ? (keyed ? '删除裁剪变形关键帧' : '打裁剪变形关键帧') : '切到动画制作打关键帧'}
                  onClick={() => {
                    if (!animationMode || !animName) return;
                    commit(
                      () => (keyed
                        ? removeClippingDeformKeyframe(arm, animName, clip.skin, clip.slot, clip.attachment, at)
                        : setClippingDeformKeyframe(arm, animName, clip.skin, clip.slot, clip.attachment, at, verts)),
                      keyed ? '删除裁剪变形关键帧' : '添加裁剪变形关键帧',
                    );
                  }}
                >
                  <Icon name="key" size={11} />
                </button>
              </div>
              {Array.from({ length: Math.min(vertexCount, 8) }, (_, vi) => (
                <div className="prop-row" key={vi}>
                  <span className="ico" />
                  <span className="label">{`顶点 ${vi + 1}`}</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <input
                      type="number"
                      step={1}
                      style={{ width: '50%' }}
                      data-spine-clip-vx={`${clip.slot}:${vi}`}
                      value={Math.round((verts[vi * 2] ?? 0) * 100) / 100}
                      onChange={(e) => {
                        const next = verts.slice();
                        next[vi * 2] = Number(e.target.value);
                        if (animationMode && animName) {
                          commit(() => setClippingDeformKeyframe(arm, animName, clip.skin, clip.slot, clip.attachment, at, next), '修改裁剪顶点关键帧');
                        } else {
                          commit(() => upsertSlotClipping(arm, clip.slot, { attachment: clip.attachment, vertices: next }, clip.skin), '修改裁剪顶点');
                        }
                      }}
                    />
                    <input
                      type="number"
                      step={1}
                      style={{ width: '50%' }}
                      data-spine-clip-vy={`${clip.slot}:${vi}`}
                      value={Math.round((verts[vi * 2 + 1] ?? 0) * 100) / 100}
                      onChange={(e) => {
                        const next = verts.slice();
                        next[vi * 2 + 1] = Number(e.target.value);
                        if (animationMode && animName) {
                          commit(() => setClippingDeformKeyframe(arm, animName, clip.skin, clip.slot, clip.attachment, at, next), '修改裁剪顶点关键帧');
                        } else {
                          commit(() => upsertSlotClipping(arm, clip.slot, { attachment: clip.attachment, vertices: next }, clip.skin), '修改裁剪顶点');
                        }
                      }}
                    />
                  </div>
                  {vi === 0 ? (
                    <button
                      type="button"
                      className="head-btn"
                      title="移除该槽位裁剪"
                      onClick={() => commit(() => removeSlotClipping(arm, clip.slot, clip.skin), `移除裁剪 ${clip.slot}`)}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  ) : <span />}
                </div>
              ))}
            </div>
          );
        })}
      </div>

      {/* 3. Spine 图像序列（Sequence） */}
      {version !== '3.8' && (
        <div className="prop-group" data-spine-sequence-group="">
          <div className="group-head">
            <Icon name="image" size={12} />
            <span>{`Spine 图像序列 (${visibleSequences.length})`}</span>
            <span className="spacer" />
            {targetSlot && (
              <button
                type="button"
                className="head-btn"
                data-spine-add-sequence=""
                title={`为槽位 ${targetSlot} 启用图像序列`}
                onClick={() => {
                  const attName = player.skeleton.skinSlots.get(targetSlot)?.display?.[0]?.name || targetSlot;
                  commit(() => upsertSlotSequence(arm, targetSlot, attName, { count: 2, start: 1, digits: 1, setup: 0 }, skinName), `启用图像序列 ${targetSlot}`);
                }}
              >
                +
              </button>
            )}
          </div>
          {visibleSequences.map((seq) => {
            const keyVal = readSequenceKeyAtFrame(arm, animName, seq.skin, seq.slot, seq.attachment, at);
            const keyed = Boolean(animationMode && animName && sequenceKeyFrames(arm, animName, seq.skin, seq.slot, seq.attachment).includes(at));
            return (
              <div key={`${seq.skin}:${seq.slot}:${seq.attachment}`} data-spine-seq-item={`${seq.slot}:${seq.attachment}`}>
                <div className="prop-row">
                  <span className="ico" />
                  <span className="label">{`${seq.slot}/${seq.attachment}`}</span>
                  <span className="muted" style={{ fontSize: 11 }}>{`共 ${seq.count} 帧`}</span>
                  <button
                    type="button"
                    className="head-btn"
                    title="关闭图像序列"
                    onClick={() => commit(() => removeSlotSequence(arm, seq.slot, seq.attachment, seq.skin), `移除图像序列 ${seq.slot}`)}
                  >
                    <Icon name="x" size={11} />
                  </button>
                </div>
                {!animationMode ? (
                  <>
                    <div className="prop-row">
                      <span className="ico" />
                      <span className="label">帧数 / 起始</span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input
                          type="number" min={1} step={1} style={{ width: '50%' }}
                          data-spine-seq-count={`${seq.slot}:${seq.attachment}`}
                          value={seq.count}
                          onChange={(e) => commit(() => upsertSlotSequence(arm, seq.slot, seq.attachment, { ...seq, count: Number(e.target.value) }, seq.skin), '修改序列帧数')}
                        />
                        <input
                          type="number" min={0} step={1} style={{ width: '50%' }}
                          data-spine-seq-start={`${seq.slot}:${seq.attachment}`}
                          value={seq.start}
                          onChange={(e) => commit(() => upsertSlotSequence(arm, seq.slot, seq.attachment, { ...seq, start: Number(e.target.value) }, seq.skin), '修改序列起始')}
                        />
                      </div>
                      <span />
                    </div>
                    <div className="prop-row">
                      <span className="ico" />
                      <span className="label">位数 / 装配</span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input
                          type="number" min={0} step={1} style={{ width: '50%' }}
                          data-spine-seq-digits={`${seq.slot}:${seq.attachment}`}
                          value={seq.digits}
                          onChange={(e) => commit(() => upsertSlotSequence(arm, seq.slot, seq.attachment, { ...seq, digits: Number(e.target.value) }, seq.skin), '修改序列位数')}
                        />
                        <input
                          type="number" min={0} step={1} style={{ width: '50%' }}
                          data-spine-seq-setup={`${seq.slot}:${seq.attachment}`}
                          value={seq.setup}
                          onChange={(e) => commit(() => upsertSlotSequence(arm, seq.slot, seq.attachment, { ...seq, setup: Number(e.target.value) }, seq.skin), '修改序列装配帧')}
                        />
                      </div>
                      <span />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="prop-row">
                      <span className="ico" />
                      <span className="label">播放模式</span>
                      <select
                        data-spine-seq-mode={`${seq.slot}:${seq.attachment}`}
                        value={keyVal.mode}
                        onChange={(e) => animName && commit(() => setSequenceKeyframe(arm, animName, seq.skin, seq.slot, seq.attachment, at, { ...keyVal, mode: e.target.value as SpineSequenceMode }), '修改序列模式关键帧')}
                      >
                        {SEQ_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                      </select>
                      <button
                        type="button"
                        className={`flag${keyed ? ' on' : ''}`}
                        disabled={!animName}
                        data-spine-seq-key={`${seq.slot}:${seq.attachment}`}
                        title={keyed ? '删除序列关键帧' : '在当前帧打序列关键帧'}
                        onClick={() => {
                          if (!animName) return;
                          commit(
                            () => (keyed
                              ? removeSequenceKeyframe(arm, animName, seq.skin, seq.slot, seq.attachment, at)
                              : setSequenceKeyframe(arm, animName, seq.skin, seq.slot, seq.attachment, at, keyVal)),
                            keyed ? '删除序列关键帧' : '添加序列关键帧',
                          );
                        }}
                      >
                        <Icon name="key" size={11} />
                      </button>
                    </div>
                    <div className="prop-row">
                      <span className="ico" />
                      <span className="label">帧号 / 延迟</span>
                      <div style={{ display: 'flex', gap: 4 }}>
                        <input
                          type="number" min={0} step={1} style={{ width: '50%' }}
                          data-spine-seq-index={`${seq.slot}:${seq.attachment}`}
                          value={keyVal.index}
                          onChange={(e) => animName && commit(() => setSequenceKeyframe(arm, animName, seq.skin, seq.slot, seq.attachment, at, { ...keyVal, index: Number(e.target.value) }), '修改序列帧号关键帧')}
                        />
                        <input
                          type="number" min={0} step={0.01} style={{ width: '50%' }}
                          data-spine-seq-delay={`${seq.slot}:${seq.attachment}`}
                          value={Math.round(keyVal.delay * 1000) / 1000}
                          onChange={(e) => animName && commit(() => setSequenceKeyframe(arm, animName, seq.skin, seq.slot, seq.attachment, at, { ...keyVal, delay: Number(e.target.value) }), '修改序列延迟关键帧')}
                        />
                      </div>
                      <span />
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
