import { describe, expect, it } from 'vitest';
import { Player } from '../src/core/player';
import { addMeshVertexOnEdge, classifyMeshEdges, findMeshForPlayer } from '../src/core/meshEdit';
import { computeSlotOutline, quadAngleDeg, quadToEdges } from '../src/core/slotOutline';
import type { DbTextureAtlasData } from '../src/core/types';

function makeSlotTestPlayer(opts: {
  boneSkX?: number;
  boneScX?: number;
  displayTransform?: { x?: number; y?: number; skX?: number; skY?: number; scX?: number; scY?: number };
  mesh?: boolean;
}) {
  const tex: DbTextureAtlasData = {
    name: 'test',
    imagePath: 'test.png',
    width: 128,
    height: 128,
    SubTexture: [{ name: 'part', x: 0, y: 0, width: 80, height: 40 }],
  };
  const display = opts.mesh
    ? {
        name: 'part',
        path: 'part',
        type: 'mesh',
        width: 80,
        height: 40,
        vertices: [-40, -20, 40, -20, 40, 20, -40, 20],
        uvs: [0, 0, 1, 0, 1, 1, 0, 1],
        triangles: [0, 1, 2, 0, 2, 3],
      }
    : {
        name: 'part',
        path: 'part',
        type: 'image',
        ...(opts.displayTransform ? { transform: opts.displayTransform } : {}),
      };
  const skeleton = {
    frameRate: 24,
    version: '5.5',
    armature: [
      {
        name: 'arm',
        bone: [
          { name: 'root' },
          {
            name: 'limb',
            parent: 'root',
            transform: { skX: opts.boneSkX ?? 0, skY: opts.boneSkX ?? 0, scX: opts.boneScX ?? 1, scY: 1 },
          },
        ],
        slot: [{ name: 'slotA', parent: 'limb' }],
        skin: [{ name: '', slot: [{ name: 'slotA', display: [display] }] }],
        animation: [],
      },
    ],
  };
  const player = new Player(skeleton, tex);
  player.setupPose = true;
  player.applyPose();
  return player;
}

describe('slotOutline (oriented selection & hover rectangles)', () => {
  it('returns an axis-aligned 0° quad matching region dimensions for unrotated image slots', () => {
    const player = makeSlotTestPlayer({});
    const item = player.renderItems().find((i) => i.slot === 'slotA');
    const geom = computeSlotOutline(item);

    expect(geom.rect).toBeUndefined();
    expect(geom.edges).toBeUndefined();
    expect(geom.quad).toEqual([-40, -20, 40, -20, 40, 20, -40, 20]);
    expect(quadAngleDeg(geom.quad!)).toBeCloseTo(0, 4);
  });

  it('aligns quad corners and angle with combined bone + display rotation (37° - 12° = 25°)', () => {
    const player = makeSlotTestPlayer({
      boneSkX: 37,
      displayTransform: { x: 10, y: -5, skX: -12, skY: -12 },
    });
    const item = player.renderItems().find((i) => i.slot === 'slotA');
    const geom = computeSlotOutline(item);

    expect(geom.rect).toBeUndefined();
    expect(geom.quad).toBeDefined();
    const q = geom.quad!;
    expect(quadAngleDeg(q)).toBeCloseTo(25, 3);

    // Top edge length = 80, left edge length = 40, orthogonal dot product ~ 0
    const tx = q[2] - q[0];
    const ty = q[3] - q[1];
    const lx = q[6] - q[0];
    const ly = q[7] - q[1];
    expect(Math.hypot(tx, ty)).toBeCloseTo(80, 3);
    expect(Math.hypot(lx, ly)).toBeCloseTo(40, 3);
    expect(tx * lx + ty * ly).toBeCloseTo(0, 3);
  });

  it('preserves exact skewed and mirrored parallelogram corners from RenderItem.positions', () => {
    const player = makeSlotTestPlayer({
      boneScX: -1,
      displayTransform: { skX: 30, skY: 15 },
    });
    const item = player.renderItems().find((i) => i.slot === 'slotA')!;
    const geom = computeSlotOutline(item);

    expect(geom.rect).toBeUndefined();
    expect(geom.quad).toBeDefined();
    for (let i = 0; i < 8; i++) {
      expect(geom.quad![i]).toBeCloseTo(item.positions[i], 4);
    }
  });

  it('returns boundary edges and points (not quad) for mesh slots', () => {
    const player = makeSlotTestPlayer({ boneSkX: 45, mesh: true });
    const item = player.renderItems().find((i) => i.slot === 'slotA');
    const geom = computeSlotOutline(item);

    expect(geom.quad).toBeUndefined();
    expect(geom.rect).toBeUndefined();
    expect(geom.edges).toHaveLength(4);
    expect(geom.points).toHaveLength(4);
  });

  it('follows the active display when a slot switches between different mesh layouts', () => {
    const player = makeSlotTestPlayer({ mesh: true });
    const slot = player.skeleton.armature.slot![0];
    const displays = player.skeleton.skinSlots.get('slotA')!.display!;
    displays.push({
      ...displays[0],
      vertices: [-40, -20, 40, -20, -40, 20, 40, 20],
      uvs: [0, 0, 1, 0, 0, 1, 1, 1],
      triangles: [0, 1, 2, 1, 3, 2],
    });
    slot.displayIndex = 1;

    const item = player.renderItems().find((i) => i.slot === 'slotA');
    const mesh = findMeshForPlayer(player, 'slotA')!;
    expect(mesh).toBe(displays[1]);
    expect(classifyMeshEdges(mesh).auto).toEqual([[1, 2]]);
    expect(computeSlotOutline(item).edges).toEqual([
      [-40, -20, 40, -20],
      [-40, -20, -40, 20],
      [40, -20, 40, 20],
      [-40, 20, 40, 20],
    ]);
    expect(addMeshVertexOnEdge(player.skeleton.armature, 'slotA', 1, 2, 0.5, undefined, mesh)).toBe(4);
    expect(displays[0].vertices).toHaveLength(8);
    expect(displays[1].vertices).toHaveLength(10);

    slot.displayIndex = -1;
    player.applyPose();
    expect(findMeshForPlayer(player, 'slotA')).toBeNull();
  });

  it('splits quad into 4 closed perimeter edges', () => {
    const q = [0, 0, 10, 5, 8, 15, -2, 10] as const;
    expect(quadToEdges([...q])).toEqual([
      [0, 0, 10, 5],
      [10, 5, 8, 15],
      [8, 15, -2, 10],
      [-2, 10, 0, 0],
    ]);
  });
});
