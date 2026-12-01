/**
 * 「写入动画数据后立即可见」回归 —— 运行时缓存失效。
 *
 * 症状：MCP `bone_key` 给某骨骼**新增**一条 5.x 组件时间轴后，`render_frame` 仍输出写入前的
 * 姿态，`project_open`（从磁盘反序列化出全新对象）才正确。根因是 `runtime/skeleton.ts` 的
 * `animationIndexes`（`WeakMap<DbAnimationData, AnimationIndex>`）按对象身份缓存 `name → timeline`，
 * 新增 / 删除 timeline 不会让缓存失效；`runtime/animation.ts` 的 `rotationCache`（按
 * `rotateFrame` 数组身份）与曲线预采样表（按帧对象身份）同理，帧被**原地**改后仍读旧值。
 *
 * 这里逐条钉住「写完立刻等于重新加载」：每个场景都拿当前内存姿态与
 * `JSON.parse(serializeSkeletonData(doc))` 新建 Player 的同帧姿态做深比较 —— 前者是渲染实际读到的
 * 世界矩阵，后者等价于 `project_open` 之后的结果。
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as studio from '../src/mcp/studio';
import { boneCreate, historyRedo, historyUndo } from '../src/mcp/tools';
import { Player } from '../src/core/player';
import { serializeSkeletonData } from '../src/core/parse/ske';
import { sampleTransformDelta, setBoneChannelTransform } from '../src/core/editing';
import { setKeyCurve } from '../src/core/curveEdit';
import { getCurveEasingValue } from '../src/core/runtime/animation';

const dir = mkdtempSync(join(tmpdir(), 'bs-live-'));
process.env.BONESTUDIO_PROJECTS = join(dir, 'projects');

const s: studio.StudioState = { player: null, path: '' };

function worlds(player: Player): number[][] {
  return player.skeleton.bones.map((bone) => Array.from(bone.world));
}

function activate(state: studio.StudioState, animation: string): Player {
  const player = state.player!;
  if (player.animation?.name !== animation) player.setAnimation(animation);
  player.setupPose = false;
  return player;
}

/** 渲染路径读到的姿态：current animation + seek(frame) + 骨架世界矩阵。 */
function live(state: studio.StudioState, animation: string, frame: number): number[][] {
  const player = activate(state, animation);
  player.seek(frame);
  return worlds(player);
}

/** 等价于 `project_open`：同一份数据重新序列化/反序列化成全新 Player 后取同帧姿态。 */
function reloaded(state: studio.StudioState, animation: string, frame: number): number[][] {
  const player = new Player(JSON.parse(serializeSkeletonData(state.player!.doc)), state.tex ?? null);
  player.setAnimation(animation);
  player.setupPose = false;
  player.seek(frame);
  return worlds(player);
}

beforeAll(() => {
  studio.projectNew(s, { name: 'live', frameRate: 24 });
  boneCreate(s, {
    name: 'hip', parent: 'root', length: 60,
    transform: { x: 0, y: -120, skX: -90, skY: -90 },
  });
});

describe('写入动画数据后立刻可见', () => {
  it('新增 translate 时间轴后立刻被采样，且姿态等于重新加载', () => {
    studio.animationCreate(s, { name: 'move', duration: 24, playTimes: 1 });
    studio.boneKey(s, { animation: 'move', bone: 'hip', frame: 12, y: -100 });
    const player = activate(s, 'move');
    expect(sampleTransformDelta(player, 'hip', 0).y).toBeCloseTo(0, 9);
    expect(sampleTransformDelta(player, 'hip', 12).y).toBeCloseTo(-100, 9);
    // 同一根骨骼的 x / scale 没写，不能被「连带」出来
    expect(sampleTransformDelta(player, 'hip', 12).x).toBeCloseTo(0, 9);
    expect(sampleTransformDelta(player, 'hip', 12).scX).toBeCloseTo(1, 9);
    expect(live(s, 'move', 12)).toEqual(reloaded(s, 'move', 12));
  });

  it('新增 rotate 时间轴、以及原地改帧值，都立刻被采样', () => {
    studio.animationCreate(s, { name: 'spin', duration: 24, playTimes: 1 });
    studio.boneKey(s, { animation: 'spin', bone: 'hip', frame: 12, rotate: 30 });
    const player = activate(s, 'spin');
    expect(sampleTransformDelta(player, 'hip', 12).skY).toBeCloseTo(30, 9);
    // 编辑器单通道 K 帧走 `setBoneChannelTransform`，它是**原地** Object.assign 到已有帧；
    // 展开后的旋转值按数组身份缓存，必须靠内容快照失效（bind skY = -90，写 0 即增量 90）
    expect(setBoneChannelTransform(player, 'hip', 'rotate', 12, {
      x: 0, y: -120, skX: 0, skY: 0, scX: 1, scY: 1,
    })).toBe(true);
    expect(sampleTransformDelta(player, 'hip', 12).skY).toBeCloseTo(90, 9);
    expect(live(s, 'spin', 12)).toEqual(reloaded(s, 'spin', 12));
  });

  it('已有 translate / scale 时间轴增删改立刻生效', () => {
    studio.animationCreate(s, { name: 'shift', duration: 24, playTimes: 1 });
    studio.boneKey(s, { animation: 'shift', bone: 'hip', frame: 12, x: 40, scaleX: 2 });
    const player = activate(s, 'shift');
    expect(sampleTransformDelta(player, 'hip', 12).x).toBeCloseTo(40, 9);
    expect(sampleTransformDelta(player, 'hip', 12).scX).toBeCloseTo(2, 9);
    // 改：同一帧覆盖
    studio.boneKey(s, { animation: 'shift', bone: 'hip', frame: 12, x: 15, scaleX: 0.5 });
    expect(sampleTransformDelta(player, 'hip', 12).x).toBeCloseTo(15, 9);
    expect(sampleTransformDelta(player, 'hip', 12).scX).toBeCloseTo(0.5, 9);
    expect(live(s, 'shift', 12)).toEqual(reloaded(s, 'shift', 12));
    // 删：12 帧的键删掉 → 回到 0 帧的初值（平移 0 / 缩放 1）
    studio.boneKey(s, { animation: 'shift', bone: 'hip', frame: 12, remove: true });
    expect(sampleTransformDelta(player, 'hip', 12).x).toBeCloseTo(0, 9);
    expect(sampleTransformDelta(player, 'hip', 12).scX).toBeCloseTo(1, 9);
    expect(live(s, 'shift', 12)).toEqual(reloaded(s, 'shift', 12));
  });

  it('删除整条时间轴后立刻回到绑定姿态', () => {
    studio.animationCreate(s, { name: 'drop', duration: 24, playTimes: 1 });
    studio.boneKey(s, { animation: 'drop', bone: 'hip', frame: 12, rotate: 45, y: -60 });
    const player = activate(s, 'drop');
    expect(sampleTransformDelta(player, 'hip', 12).skY).toBeCloseTo(45, 9);
    // 任意写入方直接摘 timeline（导入、撤销也这么干）：索引必须重建
    const anim = player.skeleton.armature.animation!.find((a) => a.name === 'drop')!;
    anim.bone = (anim.bone ?? []).filter((timeline) => timeline.name !== 'hip');
    expect(sampleTransformDelta(player, 'hip', 12).skY).toBeCloseTo(0, 9);
    expect(sampleTransformDelta(player, 'hip', 12).y).toBeCloseTo(0, 9);
    expect(live(s, 'drop', 12)).toEqual(reloaded(s, 'drop', 12));
  });

  it('改关键帧曲线后立刻按新曲线补间（预采样表失效）', () => {
    studio.animationCreate(s, { name: 'ease', duration: 20, playTimes: 1 });
    const player = activate(s, 'ease');
    const anim = player.skeleton.armature.animation!.find((a) => a.name === 'ease')!;
    // 4.x 整帧形态：0 帧 x=0、10 帧 x=100，bind x=0 ⇒ 增量即绝对值
    anim.bone = [{
      name: 'hip',
      frame: [
        { duration: 10, tweenEasing: 0, transform: { x: 0 } },
        { duration: 10, tweenEasing: 0, transform: { x: 100 } },
      ],
    }];
    expect(sampleTransformDelta(player, 'hip', 5).x).toBeCloseTo(50, 6);
    const first = [0, 0, 0.6, 1];
    expect(setKeyCurve(player, 'hip', 0, { kind: 'curve', points: first })).toBe(true);
    const expectedFirst = getCurveEasingValue(0.5, first, 10);
    expect(sampleTransformDelta(player, 'hip', 5).x).toBeCloseTo(100 * expectedFirst, 6);
    // 换一条曲线：帧对象身份不变，curve 数组被替换 → 表必须重建
    const second = [0.6, 0, 1, 1];
    expect(setKeyCurve(player, 'hip', 0, { kind: 'curve', points: second })).toBe(true);
    const expectedSecond = getCurveEasingValue(0.5, second, 10);
    expect(sampleTransformDelta(player, 'hip', 5).x).toBeCloseTo(100 * expectedSecond, 6);
    // 原地拖控制点：数组身份不变，值变了同样要失效
    const curve = anim.bone[0].frame![0].curve!;
    curve[2] = 0.2;
    const expectedDragged = getCurveEasingValue(0.5, curve, 10);
    expect(sampleTransformDelta(player, 'hip', 5).x).toBeCloseTo(100 * expectedDragged, 6);
    expect(live(s, 'ease', 5)).toEqual(reloaded(s, 'ease', 5));
  });

  it('新增 / 删除动画、改动画时长都立刻可见', () => {
    studio.animationCreate(s, { name: 'temp', duration: 40, playTimes: 1 });
    const player = s.player!;
    expect(player.animationNames()).toContain('temp');
    studio.animationUpdate(s, { animation: 'temp', duration: 60 });
    expect(player.skeleton.armature.animation!.find((a) => a.name === 'temp')!.duration).toBe(60);
    studio.animationUpdate(s, { animation: 'temp', remove: true });
    expect(player.animationNames()).not.toContain('temp');
  });

  it('history_undo / history_redo 之后同帧姿态立刻等于重新加载', () => {
    studio.animationCreate(s, { name: 'undoable', duration: 24, playTimes: 1 });
    studio.boneKey(s, { animation: 'undoable', bone: 'hip', frame: 12, y: -40 });
    expect(sampleTransformDelta(activate(s, 'undoable'), 'hip', 12).y).toBeCloseTo(-40, 9);
    const undone = historyUndo(s) as { undone: boolean };
    expect(undone.undone).toBe(true);
    expect(sampleTransformDelta(activate(s, 'undoable'), 'hip', 12).y).toBeCloseTo(0, 9);
    expect(live(s, 'undoable', 12)).toEqual(reloaded(s, 'undoable', 12));
    const redone = historyRedo(s) as { redone: boolean };
    expect(redone.redone).toBe(true);
    expect(sampleTransformDelta(activate(s, 'undoable'), 'hip', 12).y).toBeCloseTo(-40, 9);
    expect(live(s, 'undoable', 12)).toEqual(reloaded(s, 'undoable', 12));
  });
});

