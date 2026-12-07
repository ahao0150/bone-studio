import { describe, expect, it } from 'vitest';
import { Player } from '../src/core/player';
import { emptySkeleton } from '../src/core/project/newProject';
import {
  collectClipboardRegionNames,
  copyBonesToClipboard,
  copyDisplayToClipboard,
  copySlotsToClipboard,
  isObjectClipboardPayload,
  pasteObjectClipboard,
} from '../src/core/objectClipboard';

function makeSourceDoc() {
  return {
    name: 'sourceProject',
    version: '5.5',
    compatibleVersion: '5.5',
    frameRate: 24,
    armature: [
      {
        name: 'Hero',
        type: 'armature',
        frameRate: 24,
        bone: [
          { name: 'root', transform: { x: 0, y: 0 }, length: 20 },
          { name: 'torso', parent: 'root', transform: { x: 10, y: 20 }, length: 40 },
          { name: 'arm', parent: 'torso', transform: { x: 15, y: -5 }, length: 30 },
          { name: 'hand', parent: 'arm', transform: { x: 30, y: 0 }, length: 15 },
        ],
        slot: [
          { name: 'cape', parent: 'torso', displayIndex: 0, blendMode: 'multiply', color: { aM: 80, rM: 100, gM: 90, bM: 100 } },
          { name: 'sleeve', parent: 'arm', displayIndex: 0, blendMode: 'normal' },
          { name: 'badge', parent: 'hand', displayIndex: 0, blendMode: 'normal' },
          { name: 'hit', parent: 'hand', displayIndex: 0 },
        ],
        skin: [{
          name: 'default',
          slot: [
            {
              name: 'cape',
              display: [{
                type: 'mesh',
                name: 'cape_img',
                path: 'cape_img',
                vertices: [-10, -10, 10, -10, 0, 10],
                uvs: [0, 0, 1, 0, 0.5, 1],
                triangles: [0, 1, 2],
                weights: [1, 1, 1, 2, 1, 0.4, 2, 0.6, 1, 2, 1],
                bonePose: [1, 1, 0, 0, 1, 10, 20, 2, 1, 0, 0, 1, 25, 15],
                weightBones: [1, 2],
              }],
            },
            {
              name: 'sleeve',
              display: [
                { type: 'image', name: 'sleeve_a', path: 'sleeve_a' },
                { type: 'image', name: 'sleeve_b', path: 'sleeve_b' },
              ],
            },
            {
              name: 'badge',
              display: [{ type: 'armature', name: 'SubProp' }],
            },
            {
              name: 'hit',
              display: [{ type: 'boundingBox', subType: 'polygon', vertices: [-5, -5, 5, -5, 5, 5, -5, 5] }],
            },
          ],
        }],
        ik: [
          { name: 'arm_ik', bone: 'arm', target: 'hand', chain: 1, bendPositive: true, weight: 1 },
          { name: 'outside_ik', bone: 'root', target: 'torso', chain: 1 },
        ],
        animation: [
          {
            name: 'idle',
            duration: 10,
            bone: [
              { name: 'torso', frame: [{ duration: 10, x: 1, y: 2 }] },
              { name: 'arm', frame: [{ duration: 10, skX: 15, skY: 15 }] },
            ],
            slot: [
              { name: 'cape', displayFrame: [{ duration: 10, value: 0 }] },
            ],
            ffd: [
              { slot: 'cape', name: 'cape_img', frame: [{ duration: 10, vertices: [1, 0] }] },
            ],
          },
          {
            name: 'walk',
            duration: 8,
            bone: [
              { name: 'arm', frame: [{ duration: 8, skX: -10, skY: -10 }] },
            ],
          },
        ],
      },
      {
        name: 'SubProp',
        type: 'armature',
        frameRate: 24,
        bone: [{ name: 'root' }],
        slot: [{ name: 'prop_slot', parent: 'root', displayIndex: 0 }],
        skin: [{ name: 'default', slot: [{ name: 'prop_slot', display: [{ type: 'image', name: 'prop_img', path: 'prop_img' }] }] }],
        animation: [],
      },
    ],
  };
}

function makeTargetDoc(withAnims = true) {
  return {
    name: 'targetProject',
    version: '5.5',
    compatibleVersion: '5.5',
    frameRate: 24,
    armature: [{
      name: 'Target',
      type: 'armature',
      frameRate: 24,
      bone: [
        { name: 'root', transform: { x: 0, y: 0 }, length: 20 },
        { name: 'body', parent: 'root', transform: { x: 0, y: 50 }, length: 30 },
      ],
      slot: [{ name: 'existing_slot', parent: 'body', displayIndex: 0 }],
      skin: [{ name: 'default', slot: [{ name: 'existing_slot', display: [{ type: 'image', name: 'bg', path: 'bg' }] }] }],
      animation: withAnims
        ? [
            { name: 'idle', duration: 10, bone: [], slot: [], ffd: [] },
            { name: 'walk', duration: 8, bone: [], slot: [] },
          ]
        : [{ name: 'run', duration: 6, bone: [], slot: [] }],
    }],
  };
}

const SOURCE_TEX = {
  name: 'src_tex',
  imagePath: 'src_tex.png',
  width: 64,
  height: 64,
  SubTexture: [
    { name: 'cape_img', x: 0, y: 0, width: 16, height: 16 },
    { name: 'sleeve_a', x: 16, y: 0, width: 16, height: 16 },
    { name: 'sleeve_b', x: 32, y: 0, width: 16, height: 16 },
    { name: 'prop_img', x: 48, y: 0, width: 16, height: 16 },
  ],
};

const TARGET_TEX = {
  name: 'dst_tex',
  imagePath: 'dst_tex.png',
  width: 32,
  height: 32,
  SubTexture: [{ name: 'bg', x: 0, y: 0, width: 16, height: 16 }],
};

const makeSourcePlayer = () => new Player(JSON.parse(JSON.stringify(makeSourceDoc())), JSON.parse(JSON.stringify(SOURCE_TEX)) as never);
const makeTargetPlayer = (withAnims = true) => new Player(JSON.parse(JSON.stringify(makeTargetDoc(withAnims))), JSON.parse(JSON.stringify(TARGET_TEX)) as never);

describe('cross-project objectClipboard', () => {
  it('collects unique region names and skips boundingBox and armature displays', () => {
    const src = makeSourcePlayer();
    const clip = copyBonesToClipboard(src, ['torso', 'arm'], 'doc-src')!;
    expect(isObjectClipboardPayload(clip)).toBe(true);
    expect(clip.rootBones).toEqual(['torso']);
    expect(clip.bones?.map((b) => b.name)).toEqual(['torso', 'arm', 'hand']);
    expect(clip.ik?.map((i) => i.name)).toEqual(['arm_ik']);
    expect(clip.childArmatures?.map((a) => a.name)).toEqual(['SubProp']);
    expect(collectClipboardRegionNames(clip).sort()).toEqual(['cape_img', 'prop_img', 'sleeve_a', 'sleeve_b']);
  });

  it('pastes bone subtree into another project with clean names, remapped mesh weights, ik, child armature and multi-animation tracks', () => {
    const src = makeSourcePlayer();
    const dst = makeTargetPlayer(true);
    const clip = copyBonesToClipboard(src, ['torso'], 'doc-src')!;

    const regionRenameMap = new Map([['cape_img', 'cape_img_1'], ['prop_img', 'prop_img_1']]);
    const res = pasteObjectClipboard(dst, clip, {
      targetBone: 'body',
      regionRenameMap,
      sameProject: false,
    })!;

    expect(res.kind).toBe('bone');
    expect(res.createdBones).toEqual(['torso', 'arm', 'hand']);
    expect(res.createdSlots).toEqual(['cape', 'sleeve', 'badge', 'hit']);
    expect(res.mergedArmatures).toEqual(['SubProp']);

    const arm = dst.skeleton.armature;
    expect(arm.bone.find((b) => b.name === 'torso')?.parent).toBe('body');
    expect(arm.bone.find((b) => b.name === 'arm')?.parent).toBe('torso');
    expect(arm.ik?.map((i) => ({ name: i.name, bone: i.bone, target: i.target }))).toEqual([
      { name: 'arm_ik', bone: 'arm', target: 'hand' },
    ]);

    const capeDisplay = arm.skin[0].slot.find((s) => s.name === 'cape')!.display[0];
    expect(capeDisplay.path).toBe('cape_img_1');
    const torsoIdx = arm.bone.findIndex((b) => b.name === 'torso');
    const armIdx = arm.bone.findIndex((b) => b.name === 'arm');
    // 权重索引重映射到目标骨架中的新下标 [torsoIdx, armIdx]
    expect(capeDisplay.weights).toEqual([1, torsoIdx, 1, 2, torsoIdx, 0.4, armIdx, 0.6, 1, armIdx, 1]);
    expect(capeDisplay.weightBones).toEqual([torsoIdx, armIdx]);
    expect(capeDisplay.bonePose?.[0]).toBe(torsoIdx);
    expect(capeDisplay.bonePose?.[7]).toBe(armIdx);

    // 边界框与元件引用不被 regionRenameMap 改写
    const hitDisplay = arm.skin[0].slot.find((s) => s.name === 'hit')!.display[0];
    expect(hitDisplay.type).toBe('boundingBox');
    const badgeDisplay = arm.skin[0].slot.find((s) => s.name === 'badge')!.display[0];
    expect(badgeDisplay.type).toBe('armature');
    expect(badgeDisplay.name).toBe('SubProp');
    const subPropDisplay = dst.doc.armatures.find((a) => a.name === 'SubProp')!.skin[0].slot[0].display[0];
    expect(subPropDisplay.path).toBe('prop_img_1');

    // 跨多条同名动画的轨道都合并过来了
    const idle = arm.animation!.find((a) => a.name === 'idle')!;
    const walk = arm.animation!.find((a) => a.name === 'walk')!;
    expect(idle.bone?.map((t) => t.name)).toEqual(['torso', 'arm']);
    expect(idle.slot?.map((t) => t.name)).toEqual(['cape']);
    expect(idle.ffd?.[0]).toMatchObject({ slot: 'cape', name: 'cape_img_1' });
    expect(walk.bone?.map((t) => t.name)).toEqual(['arm']);
  });

  it('uses _copy suffix on same-project paste and handles emptySkeleton() with empty skin array', () => {
    const src = makeSourcePlayer();
    const clip = copyBonesToClipboard(src, ['arm'], 'doc-src')!;

    // 同项目粘贴：重名自动加 _copy
    const sameRes = pasteObjectClipboard(src, clip, { targetBone: 'root', sameProject: true })!;
    expect(sameRes.createdBones).toEqual(['arm_copy', 'hand_copy']);
    expect(sameRes.createdSlots).toEqual(['sleeve_copy', 'badge_copy', 'hit_copy']);

    // 粘贴到无动画无 skin 的空工程（emptySkeleton）
    const blank = new Player(emptySkeleton({ name: 'Blank' }), null);
    const crossRes = pasteObjectClipboard(blank, clip, { sameProject: false })!;
    expect(crossRes.createdBones).toEqual(['arm', 'hand']);
    expect(blank.skeleton.armature.skin.length).toBe(1);
    expect(blank.skeleton.armature.skin[0].slot.some((s) => s.name === 'sleeve')).toBe(true);
  });

  it('strips skinning cleanly when weighted mesh is pasted without its weight bones, and falls back to active animation', () => {
    const src = makeSourcePlayer();
    const dst = makeTargetPlayer(false); // 只有 'run' 动画，名字不匹配 'idle'/'walk'
    const slotClip = copySlotsToClipboard(src, ['cape'], 'doc-src')!;
    const res = pasteObjectClipboard(dst, slotClip, { targetBone: 'body', sameProject: false })!;

    expect(res.kind).toBe('slot');
    expect(res.createdSlots).toEqual(['cape']);
    const pastedSlot = dst.skeleton.armature.slot.find((s) => s.name === 'cape')!;
    expect(pastedSlot.blendMode).toBe('multiply');
    expect(pastedSlot.color?.aM).toBe(80);
    const capeDisplay = dst.skeleton.armature.skin[0].slot.find((s) => s.name === 'cape')!.display[0];
    expect(capeDisplay.type).toBe('mesh');
    expect(capeDisplay.weights).toBeUndefined();
    expect(capeDisplay.bonePose).toBeUndefined();

    // 动画名不匹配时回退并入目标当前动画
    const runAnim = dst.skeleton.armature.animation![0];
    expect(runAnim.slot?.map((t) => t.name)).toEqual(['cape']);
    expect(runAnim.ffd?.map((t) => t.slot)).toEqual(['cape']);
  });

  it('pastes display into existing slot or creates a slot when pasted to bone/blank', () => {
    const src = makeSourcePlayer();
    const dst = makeTargetPlayer(true);
    const dispClip = copyDisplayToClipboard(src, 'sleeve', 1, 'doc-src')!;

    const intoExisting = pasteObjectClipboard(dst, dispClip, { targetSlot: 'existing_slot', sameProject: false })!;
    expect(intoExisting.targetSlot).toBe('existing_slot');
    expect(dst.skeleton.armature.skin[0].slot.find((s) => s.name === 'existing_slot')!.display.length).toBe(2);

    const ontoBlank = pasteObjectClipboard(dst, dispClip, {
      regionRenameMap: new Map([['sleeve_b', 'sleeve_b_2']]),
      sameProject: false,
    })!;
    expect(ontoBlank.createdSlots).toEqual(['sleeve_b']);
    const createdDisplay = dst.skeleton.armature.skin[0].slot.find((s) => s.name === 'sleeve_b')!.display[0];
    expect(createdDisplay.path).toBe('sleeve_b_2');
  });

  it('respects children: false and keyFrames: false options', () => {
    const src = makeSourcePlayer();
    const dst = makeTargetPlayer(true);
    const clip = copyBonesToClipboard(src, ['torso'], 'doc-src')!;
    const res = pasteObjectClipboard(dst, clip, {
      targetBone: 'body',
      children: false,
      keyFrames: false,
      sameProject: false,
    })!;
    expect(res.createdBones).toEqual(['torso']);
    expect(res.createdSlots).toEqual(['cape']);
    expect(res.addedTracks).toBe(0);
    expect(dst.skeleton.armature.animation![0].bone).toEqual([]);
  });
});
