import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Player } from '../src/core/player';
import type { DbFfdTimeline } from '../src/core/types';
import { useMeshEditActions } from '../src/ui/app/useMeshEditActions';
import { useTimelineActions } from '../src/ui/app/useTimelineActions';

const SLOT = 'mesh';

function makePlayer(tracks: DbFfdTimeline[]) {
  const quad = {
    name: 'quad', type: 'mesh', vertices: [-10, -10, 10, -10, 10, 10, -10, 10],
    uvs: [0, 0, 1, 0, 1, 1, 0, 1], triangles: [0, 1, 2, 0, 2, 3],
  };
  const fan = {
    ...quad, name: 'fan', vertices: [...quad.vertices, 0, 0], uvs: [...quad.uvs, 0.5, 0.5],
    triangles: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4],
  };
  const skinSlot = { name: SLOT, display: [quad, fan] };
  return new Player({
    frameRate: 24, version: '5.5',
    armature: [{
      name: 'arm', bone: [{ name: 'root' }], slot: [{ name: SLOT, parent: 'root' }],
      skin: [{ name: '', slot: [skinSlot] }, { name: 'alt', slot: [structuredClone(skinSlot)] }],
      animation: [{
        name: 'switch', duration: 10, ffd: tracks,
        slot: [{ name: SLOT, displayFrame: [{ duration: 5, value: 0 }, { duration: 5, value: 1 }] }],
      }],
    }],
  }, {
    name: 'test', imagePath: 'test.png', width: 64, height: 64,
    SubTexture: [{ name: 'quad', x: 0, y: 0, width: 20, height: 20 },
      { name: 'fan', x: 20, y: 0, width: 20, height: 20 }],
  });
}

function editAt(player: Player, edit: (mesh: ReturnType<typeof useMeshEditActions>, timeline: ReturnType<typeof useTimelineActions>) => void) {
  const noop = () => {};
  const common = {
    player, playerRef: { current: player }, editModeRef: { current: 'animation' as const },
    selectedSlot: SLOT, setSelectedSlot: noop, deleteConfirmation: false, pushHistory: noop,
    runSlotEdit: (apply: (current: Player) => boolean) => apply(player), refresh: () => player.applyPose(),
    flash: noop, setNotice: noop, setModelVersion: noop, setConfirmAsk: noop,
  };
  let actions: Parameters<typeof edit> | undefined;
  function Harness() {
    const mesh = useMeshEditActions({
      ...common, editMode: 'animation', atlasUrl: null, version: 0, tool: 'mesh',
      setTool: noop, setSelectedSlots: noop, hiddenSlots: new Set(),
      boneVisibleFilter: false, requireArmatureMode: () => false,
    });
    const timeline = useTimelineActions({
      ...common, modelVersion: 0, selectedBone: null, selectedBones: new Set(),
      setSelectedBone: noop, setSelectedBones: noop, showTimeline: true, tlTab: 'timeline',
      changeEditMode: noop, requireAnimationMode: () => true, applyBoneTransform: () => false, locateBone: noop,
    });
    actions = [mesh, timeline];
    return null;
  }
  renderToStaticMarkup(createElement(Harness));
  edit(...actions!);
}

function track(name: string | undefined, skin: string | undefined, count: number, dx = 0): DbFfdTimeline {
  const vertices = new Array<number>(count * 2).fill(0);
  vertices[0] = dx;
  return { name, skin, slot: SLOT, frame: [{ duration: 10, vertices }] };
}

describe('切换不同顶点数的网格附件后编辑 FFD', () => {
  it('拖动第二个附件独有的顶点时，保留第一个附件和其他皮肤的轨道', () => {
    const player = makePlayer([track('quad', 'default', 4), track('fan', 'alt', 5), track('fan', 'default', 5)]);
    const tracks = player.animation!.ffd!;
    const untouched = structuredClone(tracks.slice(0, 2));
    expect(player.renderItems()[0].positions).toHaveLength(8);

    player.seek(5);
    const before = Array.from(player.renderItems()[0].positions);
    expect(before).toHaveLength(10);
    editAt(player, (mesh) => mesh.moveFfdVertex(SLOT, 4, 7, -2));

    expect(tracks.slice(0, 2)).toEqual(untouched);
    expect(tracks[2].frame?.[1].vertices?.slice(8)).toEqual([7, -2]);
    expect(Array.from(player.renderItems()[0].positions)).toEqual([...before.slice(0, 8), 7, -2]);
  });

  it('手动关键帧的新增和删除只作用于当前附件', () => {
    const player = makePlayer([track('quad', 'default', 4)]);
    const original = structuredClone(player.animation!.ffd![0]);
    player.seek(5);
    editAt(player, (_mesh, timeline) => {
      expect(timeline.ffdKeyed).toBe(false);
      timeline.toggleFfdKey();
    });
    expect(player.animation!.ffd![1]).toMatchObject({ name: 'fan', skin: 'default', slot: SLOT });
    expect(player.animation!.ffd![1].frame?.[1].vertices).toEqual(new Array<number>(10).fill(0));

    editAt(player, (_mesh, timeline) => {
      expect(timeline.ffdKeyed).toBe(true);
      timeline.toggleFfdKey();
    });
    expect(player.animation!.ffd).toEqual([original]);
  });

  it('从旧版共享轨道继承已有变形，拖动只写当前附件', () => {
    const player = makePlayer([track(undefined, undefined, 5, 3)]);
    const original = structuredClone(player.animation!.ffd![0]);
    const quadBefore = Array.from(player.renderItems()[0].positions);
    player.seek(5);
    const before = Array.from(player.renderItems()[0].positions);
    expect(before[0]).toBe(-7);

    editAt(player, (mesh) => mesh.moveFfdVertex(SLOT, 4, 7, -2));

    expect(player.animation!.ffd![0]).toEqual(original);
    expect(Array.from(player.renderItems()[0].positions)).toEqual([...before.slice(0, 8), 7, -2]);
    player.seek(0);
    expect(Array.from(player.renderItems()[0].positions)).toEqual(quadBefore);
  });
});
