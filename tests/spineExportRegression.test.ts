import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { exportSpine4 } from '../src/core/export/spine4';
import { sampleSpineBoneTrack } from '../src/core/import/spineBoneTracks';
import { scanWorkspaceManifest } from '../src/mcp/workspace';
import { validateSpineExport } from '../src/tools/spineValidate';
import type { DbSkeletonData, DbTextureAtlasData } from '../src/core/types';

function makeRig(animations: DbSkeletonData['armature'][number]['animation']): {
  doc: DbSkeletonData;
  tex: DbTextureAtlasData;
} {
  const doc: DbSkeletonData = {
    frameRate: 24,
    name: 'test_rig',
    version: '5.5',
    compatibleVersion: '5.5',
    armature: [
      {
        type: 'Armature',
        frameRate: 24,
        name: 'armatureName',
        bone: [
          { name: 'root' },
          { name: 'torso', parent: 'root', length: 80, transform: { x: 0, y: -60 } },
          { name: 'arm', parent: 'torso', length: 100, transform: { x: 0, y: -80 } },
          { name: 'tip', parent: 'arm', length: 40, transform: { x: 100, y: 0 } },
        ],
        slot: [{ name: 'body', parent: 'torso' }],
        skin: [{ slot: [{ name: 'body', display: [{ name: 'part' }] }] }],
        animation: animations,
      },
    ],
  };
  const tex: DbTextureAtlasData = {
    name: 'test_rig',
    imagePath: 'test_rig_tex.png',
    width: 64,
    height: 64,
    SubTexture: [{ name: 'part', x: 0, y: 0, width: 32, height: 32 }],
  };
  return { doc, tex };
}

describe('Spine 4.2 export & validation regressions', () => {
  it('evaluates Spine 4.x equal-endpoint bezier curves with p3 = start (not 1)', () => {
    // 1. Flat curve (1 -> 1) with bezier control points must remain 1.0 throughout
    const flatKeys = [
      { time: 0, x: 1, y: 1, curve: [0, 1, 0.6767, 1, 0, 1, 0.6767, 1] },
      { time: 1.1667, x: 1, y: 1 },
    ];
    for (const t of [0, 0.25, 0.5, 0.9, 1.125, 1.1667]) {
      expect(sampleSpineBoneTrack(flatKeys, 'scale', 'x', '4.2.43', t)).toBeCloseTo(1, 5);
      expect(sampleSpineBoneTrack(flatKeys, 'scale', 'y', '4.2.43', t)).toBeCloseTo(1, 5);
    }

    // 2. Non-flat equal-endpoint hump (0 -> 0 with control y = 2) rises in the middle and returns to 0
    const humpKeys = [
      { time: 0, value: 0, curve: [0.33, 2, 0.67, 2] },
      { time: 1, value: 0 },
    ];
    const mid = sampleSpineBoneTrack(humpKeys, 'rotate', 'value', '4.2.43', 0.5)!;
    const nearEnd = sampleSpineBoneTrack(humpKeys, 'rotate', 'value', '4.2.43', 0.99)!;
    expect(mid).toBeGreaterThan(1.4);
    expect(mid).toBeLessThan(1.6);
    expect(nearEnd).toBeGreaterThan(0);
    expect(nearEnd).toBeLessThan(0.1);
  });

  it('curves: "auto" stays accurate when mixing constant bezier segments, stepped holds, and eased curves', () => {
    const { doc, tex } = makeRig([
      {
        name: 'mixed',
        duration: 28,
        playTimes: 1,
        bone: [
          {
            name: 'torso',
            scaleFrame: [
              { duration: 28, tweenEasing: 0, curve: [0, 0, 0.58, 1], x: 1, y: 1 },
              { duration: 0, tweenEasing: 0, x: 1, y: 1 },
            ],
            rotateFrame: [
              { duration: 8, tweenEasing: 0, curve: [0.42, 0, 0.58, 1], rotate: 0 },
              { duration: 4, tweenEasing: Number.NaN, rotate: 25 },
              { duration: 16, tweenEasing: 0, curve: [0, 0, 0.58, 1], rotate: -15 },
              { duration: 0, tweenEasing: 0, rotate: 0 },
            ],
          },
          {
            name: 'arm',
            rotateFrame: [
              { duration: 10, tweenEasing: 0, curve: [0.12, 0, 0.08, 1], rotate: 10 },
              { duration: 4, tweenEasing: Number.NaN, rotate: -40 },
              { duration: 14, tweenEasing: 0, curve: [0.42, 0, 0.58, 1], rotate: 30 },
              { duration: 0, tweenEasing: 0, rotate: 10 },
            ],
          },
        ],
      },
    ]);

    const res = exportSpine4(doc, { version: '4.2', texture: tex, images: './', curves: 'auto' });
    // Constant scale segment should omit redundant curve
    const torsoScale = ((res.json.animations as Record<string, { bones: Record<string, { scale: Array<Record<string, unknown>> }> }>).mixed.bones.torso.scale);
    expect(torsoScale[0].curve).toBeUndefined();

    const val = validateSpineExport(res.json, res.atlas, doc, tex);
    expect(val.ok).toBe(true);
    expect(val.maxBoneError).toBeLessThan(0.5);
  });

  it('unwraps rotateFrame segments crossing |Δrot| > 180° (shortest arc, loop, spin, clockwise, stepped)', () => {
    const { doc, tex } = makeRig([
      {
        name: 'cross180_linear_and_bezier',
        duration: 24,
        playTimes: 0,
        bone: [
          {
            name: 'arm',
            rotateFrame: [
              { duration: 8, tweenEasing: 0, rotate: -150 },
              { duration: 8, tweenEasing: 0, curve: [0.42, 0, 0.58, 1], rotate: 150 },
              { duration: 8, tweenEasing: 0, rotate: -150 },
              { duration: 0, tweenEasing: 0, rotate: -150 },
            ],
          },
        ],
      },
      {
        name: 'spin_360_and_clockwise',
        duration: 24,
        playTimes: 0,
        bone: [
          {
            name: 'arm',
            rotateFrame: [
              { duration: 8, tweenEasing: 0, rotate: 0 },
              { duration: 8, tweenEasing: 0, rotate: 120 },
              { duration: 8, tweenEasing: 0, rotate: -120 },
              { duration: 0, tweenEasing: 0, rotate: 0 },
            ],
          },
          {
            name: 'tip',
            rotateFrame: [
              { duration: 12, tweenEasing: 0, rotate: 10, clockwise: 1 },
              { duration: 12, tweenEasing: Number.NaN, rotate: 20 },
              { duration: 0, tweenEasing: 0, rotate: -170 },
            ],
          },
        ],
      },
      {
        name: 'bone_all_cross180',
        duration: 16,
        playTimes: 1,
        bone: [
          {
            name: 'arm',
            frame: [
              { duration: 8, tweenEasing: 0, transform: { x: 10, skX: 170, skY: 170 } },
              { duration: 8, tweenEasing: 0, transform: { skX: -170, skY: -170 } },
              { duration: 0, tweenEasing: 0, transform: { skX: 170, skY: 170 } },
            ],
          },
        ],
      },
    ]);

    for (const curves of ['auto', 'bake'] as const) {
      const res = exportSpine4(doc, { version: '4.2', texture: tex, images: './', curves });
      const val = validateSpineExport(res.json, res.atlas, doc, tex);
      expect(val.ok).toBe(true);
      expect(val.maxBoneError).toBeLessThan(0.5);

      const anims = res.json.animations as Record<string, { bones: Record<string, { rotate: Array<{ time?: number; value: number }> }> }>;
      // -150 -> 150 shortest arc in DB is -150 -> -210; negated for Spine is 150 -> 210
      const r0 = anims.cross180_linear_and_bezier.bones.arm.rotate;
      expect(r0[0].value).toBeCloseTo(150, 3);
      expect(r0.find((k) => Math.abs((k.time ?? 0) - 8 / 24) < 1e-3)?.value).toBeCloseTo(210, 3);

      // 0 -> 120 -> -120 -> 0 in DB unwraps to 0 -> 120 -> 240 -> 360; negated for Spine is 0 -> -120 -> -240 -> -360
      const spin = anims.spin_360_and_clockwise.bones.arm.rotate;
      expect(spin[spin.length - 1].value).toBeCloseTo(-360, 3);

      // BoneAll frame[] 170 -> -170 -> 170 unwraps to 170 -> 190 -> 170; negated for Spine is -170 -> -190 -> -170
      const ball = anims.bone_all_cross180.bones.arm.rotate;
      expect(ball[0].value).toBeCloseTo(-170, 3);
      expect(ball[1].value).toBeCloseTo(-190, 3);
      expect(ball[2].value).toBeCloseTo(-170, 3);
    }
  });
});

describe('workspace manifest dynamic scanning', () => {
  it('discovers projects from disk when manifest.json is absent and merges metadata when present', () => {
    const root = mkdtempSync(join(tmpdir(), 'bonestudio-ws-'));
    try {
      const addProj = (name: string) => {
        const sub = join(root, name);
        mkdirSync(sub, { recursive: true });
        writeFileSync(join(sub, `${name}_ske.json`), '{}');
        writeFileSync(join(sub, `${name}_tex.json`), '{}');
        writeFileSync(join(sub, `${name}_tex.png`), 'png');
      };
      addProj('demo-a');
      addProj('demo-b');
      mkdirSync(join(root, '.collab'), { recursive: true });
      mkdirSync(join(root, 'empty-dir'), { recursive: true });

      // Without manifest.json
      const scanned = scanWorkspaceManifest(root);
      expect(scanned.map((e) => e.name).sort()).toEqual(['demo-a', 'demo-b']);

      // With manifest.json containing metadata + a stale deleted entry
      writeFileSync(
        join(root, 'manifest.json'),
        JSON.stringify({
          samples: [
            { name: 'demo-a', skeleton: 'demo-a/demo-a_ske.json', texture: 'demo-a/demo-a_tex.json', image: 'demo-a/demo-a_tex.png', rev: 12345, source: 'mcp' },
            { name: 'ghost', skeleton: 'ghost/ghost_ske.json', texture: 'ghost/ghost_tex.json', image: 'ghost/ghost_tex.png', rev: 999 },
          ],
        }),
      );
      const merged = scanWorkspaceManifest(root);
      expect(merged.map((e) => e.name).sort()).toEqual(['demo-a', 'demo-b']);
      const demoA = merged.find((e) => e.name === 'demo-a')!;
      expect(demoA.rev).toBe(12345);
      expect(demoA.source).toBe('mcp');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
