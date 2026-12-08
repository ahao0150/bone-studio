import { Icon } from '../icons';
import type { Player } from '../../core/player';
import type { BoneChannel, BoneTransformValues } from '../../core/editing';

const FIELDS: Array<{ key: keyof BoneTransformValues; label: string; icon: string; step: number; channel: BoneChannel }> = [
  { key: 'x', label: 'X', icon: 'move', step: 1, channel: 'translate' },
  { key: 'y', label: 'Y', icon: 'move', step: 1, channel: 'translate' },
  { key: 'skX', label: '旋转', icon: 'rotate', step: 1, channel: 'rotate' },
  { key: 'scX', label: '缩放 X', icon: 'scale', step: 0.01, channel: 'scale' },
  { key: 'scY', label: '缩放 Y', icon: 'scale', step: 0.01, channel: 'scale' },
  { key: 'skY', label: '倾斜', icon: 'anchor', step: 1, channel: 'rotate' },
];

export function PropertiesPanel({
  player, boneName, values, keyAtFrame, keyed, onChange, onToggleKey, onReset,
  ik, onAddIk, onRemoveIk, onIkPatch, onBeginIk, animationMode, ikKeyed, onToggleIkKey,
  ikTargetPick, onIkTargetPick, armatureMode, onLocateBone,
  boneLength, onBoneLength, locked, transformLocked, transformSpace, onTransformSpace,
}: {
  player: Player | null;
  boneName: string | null;
  values: BoneTransformValues | null;
  keyAtFrame: boolean;
  /** 三通道各自的「当前帧已有关键帧」状态（旗杆红/白，官方口径）；缺省时退回 `keyAtFrame` */
  keyed?: { translate: boolean; rotate: boolean; scale: boolean } | null;
  onChange: (key: keyof BoneTransformValues, value: number) => void;
  onToggleKey: (channel?: BoneChannel) => void;
  onReset: () => void;
  /**
   * 当前骨骼参与的 IK 约束。`role` 区分它是**链内骨骼**（含链末端与双骨的父级）还是**目标骨骼** ——
   * 官方对两者给两组不同的面板（`_906/_909.as:419-423`：`_1966` 查「作为目标」的约束、
   * `_1981` 查「在链内」的约束，标题分别是 `Property.ik.foldtarget`「IK约束目标」与 `Property.ik.fold`「IK约束」）。
   */
  ik?: {
    name: string; target: string; chain?: number; weight?: number;
    bendPositive?: boolean | number | string; role?: 'chain' | 'target';
  } | null;
  /** 「在骨骼末端生成约束目标」—— 官方 Property.ik.endPick */
  onAddIk?: (chain: number) => void;
  onRemoveIk?: (name: string) => void;
  /**
   * 改 IK 属性（官方 Property.ik.weight / bendDirection）。
   * `withHistory = false` 表示这是一次拖动中的连续改动（撤销点由 `onBeginIk` 在 pointerdown 时记）。
   */
  onIkPatch?: (patch: { weight?: number; bendPositive?: boolean }, withHistory?: boolean) => void;
  /** 拖 IK 权重进度条之前先记一笔撤销 */
  onBeginIk?: () => void;
  /** 动画制作模式下旗杆可点：在当前帧打 / 删 IK 关键帧 */
  animationMode?: boolean;
  /** 当前帧已有 IK 键（旗杆点亮） */
  ikKeyed?: boolean;
  onToggleIkKey?: () => void;
  /** 「设置约束目标」：进入后鼠标变十字，在舞台上点一根骨骼作为目标（官方 Property.ik.pick） */
  ikTargetPick?: boolean;
  onIkTargetPick?: (active: boolean) => void;
  /**
   * 骨架装配模式。官方的两个 IK 创建入口只在这时为真 ——
   * `_555/_570.as:276` 的 `_4418(_2873 == _715.ARMATURE)`，动画模式下整行 `enabled = false`。
   */
  armatureMode?: boolean;
  /** 官方的「点击目标 = 定位」：把选择集切到目标骨骼（`_908/_907.as:441-456`） */
  onLocateBone?: (name: string) => void;
  /** 骨骼显示长度（官方属性面板的「长度」；进入双骨 IK 求解与骨骼 overlay） */
  boneLength?: number;
  onBoneLength?: (value: number) => void;
  /** 播放中锁死位置 / 缩放 / 旋转 / 长度，避免改动正在播的动画 */
  locked?: boolean;
  /**
   * IK 链内的骨骼：local 会被 IK 求解覆盖（实测改完骨骼与目标都不动），
   * 所以六个变换字段整体锁死。要动就改 IK 的「目标」骨骼，或先删掉这条约束。
   */
  transformLocked?: boolean;
  /** 变换坐标系（官方 TransformPanel 的 World / Parent / Local 三个按钮） */
  transformSpace?: 'world' | 'parent' | 'local';
  onTransformSpace?: (space: 'world' | 'parent' | 'local') => void;
}) {
  if (!player || !boneName || !values) {
    return <div className="prop-empty">在舞台或工程面板中选择一根骨骼</div>;
  }
  const parent = player.skeleton.bones[player.skeleton.boneIndexByName.get(boneName) ?? 0]?.parent ?? -1;
  return (
    <>
      <div className="prop-group">
        <div className="group-head">
          <Icon name="move" size={12} />
          <span>变换坐标系</span>
        </div>
        <div className="prop-row prop-row-seg">
          <div className="seg-control seg-full" role="group" aria-label="变换坐标系">
            {([['world', '世界'], ['parent', '父'], ['local', '本地']] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={'seg-btn' + ((transformSpace ?? 'world') === id ? ' on' : '')}
                title={`官方 TransformPanel 的${label}坐标系（影响拖动时按哪个轴移动）`}
                onClick={() => onTransformSpace?.(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="prop-group">
        <div className="group-head">
          <Icon name="bone" size={12} />
          <span>骨骼</span>
        </div>
        <div className="prop-row">
          <span className="ico" />
          <span className="label">长度</span>
          <input
            type="number" step="1" min="0"
            title="骨骼长度（官方 Property.bone.length）：直接输入即可改，参与双骨 IK 求解与骨骼 overlay 绘制"
            value={boneLength ?? 0}
            disabled={!!locked}
            onChange={(event) => onBoneLength?.(Number(event.target.value))}
          />
          <span />
        </div>
      </div>
      <div className="prop-group ik-group">
        <div className="group-head">
          <Icon name="anchor" size={12} />
          {/* 官方标题按角色切换：被约束骨骼 → Property.ik.fold「IK约束」；目标骨骼 → Property.ik.foldtarget「IK约束目标」 */}
          <span>{ik?.role === 'target' ? 'IK 约束目标' : 'IK 约束'}</span>
          <span className="spacer" />
          {ik && (
            <button className="head-btn" data-ik-remove="" title="删除这条 IK 约束" onClick={() => onRemoveIk?.(ik.name)}>
              <Icon name="x" size={12} />
            </button>
          )}
        </div>
        {ik ? (
          <>
            <div className="prop-row" style={{ gridTemplateColumns: '1fr' }}>
              <span className="label">
                {ik.role === 'target'
                  ? `${ik.name} → 目标骨骼`
                  : `${ik.name} → 链 ${(ik.chain ?? 0) > 0 ? 2 : 1} 根骨骼`}
              </span>
            </div>
            {/* 「目标」行：官方把目标名做成可点的 Label —— 点击 = 把选择集切到目标骨骼（定位），
                选中目标骨骼自己时官方省略这一行（`_908/_907.as:234-246` removeElement）。 */}
            {ik.role !== 'target' && (
              <div className="prop-row" data-ik-row="target">
                <span className="ico"><Icon name="anchor" size={12} /></span>
                <span className="label">目标</span>
                <button
                  type="button"
                  className="ik-target-link"
                  data-ik-target-locate={ik.target}
                  title={`定位到目标骨骼 ${ik.target}（官方行为：点击「目标」把选择集切到它）`}
                  onClick={() => onLocateBone?.(ik.target)}
                >
                  {ik.target}
                </button>
                <span />
              </div>
            )}
            {/* 权重行：进度条拖动（官方 Property.ik.weight 的滑条），尾部棋杆在动画制作模式下打键。
                `.ik-group` 把值列让给滑条 + 百分数（见 styles.css）。 */}
            <div className="prop-row" data-ik-row="weight">
              <span className="ico"><Icon name="anchor" size={12} /></span>
              <span className="label">IK 权重</span>
              <span className="ik-weight">
                <input
                  type="range" min={0} max={1} step={0.01}
                  data-ik-weight={ik.weight ?? 1}
                  value={ik.weight ?? 1}
                  disabled={!!locked}
                  title="IK 权重（官方 Property.ik.weight）：拖动调节，0 表示不参与求解"
                  onPointerDown={() => onBeginIk?.()}
                  onChange={(event) => onIkPatch?.({ weight: Number(event.target.value) }, false)}
                />
                <span className="pct" data-ik-weight-pct={Math.round((ik.weight ?? 1) * 100)}>
                  {Math.round((ik.weight ?? 1) * 100)} %
                </span>
              </span>
              <button
                type="button"
                className={`prop-flag${ikKeyed ? ' on' : ''}`}
                data-ik-key="weight"
                disabled={!animationMode}
                title={animationMode
                  ? (ikKeyed ? '删除当前帧 IK 关键帧（权重与弯曲方向同一帧）' : '在当前帧打 IK 关键帧（权重与弯曲方向同一帧）')
                  : '切换到「动画制作」再打关键帧'}
                onClick={() => onToggleIkKey?.()}
              >
                <Icon name="flag" size={13} />
              </button>
            </div>
            <div className="prop-row" data-ik-row="bend">
              <span className="ico"><Icon name="anchor" size={12} /></span>
              <span className="label">弯曲方向</span>
              <button
                className={'chip' + (ik.bendPositive === false ? '' : ' on')}
                data-ik-bend={ik.bendPositive === false ? 'reverse' : 'forward'}
                title="官方 Property.ik.bendDirection：正向 / 反向"
                onClick={() => onIkPatch?.({ bendPositive: ik.bendPositive === false })}
              >
                {ik.bendPositive === false ? '反向' : '正向'}
              </button>
              {/* 官方 IK 帧同时存 weight + bend（`_35_13487.as:1960-1961`）：只有一面旗杆，放在权重行 */}
              <span aria-hidden="true" />
            </div>
          </>
        ) : (
          /* 官方的两个创建入口（`_906/_909.as:132-141`）：`Property.ik.endPick`「在骨骼末端生成约束目标」
             与 `Property.ik.pick`「设置约束目标 / Create IK by Pick」。仅骨架装配模式可用。 */
          <div className="prop-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <button
              className="chip"
              data-ik-end-pick=""
              disabled={!armatureMode}
              title={armatureMode
                ? '在骨骼末端生成约束目标'
                : '骨架装配模式下才能操作（Ctrl+Tab 切换）'}
              onClick={() => onAddIk?.(0)}
            >
              <Icon name="crosshair" size={12} /> 末端生成
            </button>
            <button
              className={'chip' + (ikTargetPick ? ' on' : '')}
              data-ik-pick=""
              disabled={!armatureMode}
              title={armatureMode
                ? (ikTargetPick
                  ? '退出设置约束目标'
                  : '设置约束目标：鼠标变十字后，在舞台上点一根骨骼作为这条约束的目标')
                : '骨架装配模式下才能操作（Ctrl+Tab 切换）'}
              onClick={() => onIkTargetPick?.(!ikTargetPick)}
            >
              <Icon name="anchor" size={12} /> 设置目标
            </button>
          </div>
        )}
      </div>
      <div className="prop-group">
        <div className="group-head">
          <Icon name="bone" size={12} />
          <span>{boneName}</span>
        </div>
        {FIELDS.map((field) => (
          <div className="prop-row" key={field.key}>
            <span className="ico"><Icon name={field.icon} size={12} /></span>
            <span className="label">{field.label}</span>
            <input
              type="number"
              step={field.step}
              value={Number(values[field.key].toFixed(3))}
              disabled={!!locked || !!transformLocked}
              title={transformLocked ? '该骨骼在 IK 约束链内：姿态由 IK 求解决定，改这里不会生效' : undefined}
              onChange={(event) => {
                const next = Number(event.target.value);
                if (Number.isFinite(next)) onChange(field.key, next);
              }}
            />
            <button
              type="button"
              className={`prop-flag${(keyed ? keyed[field.channel] : keyAtFrame) ? ' on' : ''}`}
              data-prop-key={field.key}
              disabled={player?.skeleton.armature.spineSource?.format === 'skel'}
              title={(keyed ? keyed[field.channel] : keyAtFrame) ? '删除当前帧这个属性的关键帧' : '在当前帧只打这个属性的关键帧'}
              onClick={() => onToggleKey(field.channel)}
            >
              <Icon name="flag" size={13} />
            </button>
          </div>
        ))}
        {transformLocked && (
          <div className="hint" data-ik-chain-lock="" style={{ paddingTop: 2, color: 'var(--rec)' }}>
            该骨骼在 IK 约束链内（{ik?.name ?? 'IK'} → 目标 {ik?.target ?? '—'}），姿态由约束求解决定，不能直接改；
            请改「目标」骨骼，或先删除这条约束。
          </div>
        )}
        <div className="group-head">
          <span className="link" onClick={onReset}>重置为绑定姿态</span>
          <span className="spacer" />
          <span className="muted">{parent >= 0 ? `父级 ${player.skeleton.bones[parent].name}` : '根骨骼'}</span>
        </div>
      </div>
      <div className="note">
        改数值只更新当前帧已经打过的关键帧。没有关键帧时，点右侧旗标或按 K 再打。
        导出时按 DragonBones 5.x 的 <code>duration</code> 帧时长累积计算，
        <code>tweenEasing: 0</code> 为线性补间。
      </div>
    </>
  );
}
