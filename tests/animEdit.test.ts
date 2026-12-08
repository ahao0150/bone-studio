/**
 * 动画面板 (official 动画 panel): 添加 / 克隆 / 删除.
 *
 * The vendor's panel keeps the armature playable at all times — a new animation is
 * empty, a clone is an independent deep copy, and the last animation cannot be
 * deleted. These assertions pin that contract so the panel can't regress.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { restoreArmature, snapshotArmature } from '../src/core/editing';
import { Player } from '../src/core/player';
import {
  addAnimation, animationNames, cloneAnimation, removeAnimation, renameAnimation, reorderAnimation, setAnimationDuration, uniqueAnimationName,
} from '../src/core/animEdit';
import { exportSpineAsset } from '../src/core/export/spineAsset';
import { convertLoadedSpine } from '../src/core/import/spineConvert';
import { readNativeSpineRuntime } from '../src/core/import/spineNative/runtime';

const SAMPLES = process.env.BONESTUDIO_SAMPLES
  ?? 'samples';
const readJson = (path: string): unknown => JSON.parse(readFileSync(join(SAMPLES, path), 'utf8'));

function makePlayer(): Player {
  const player = new Player(readJson('Rooster_Ani/Rooster_An_ske.json'), readJson('Rooster_Ani/Rooster_An_tex.json') as never);
  player.setAnimation(player.animationNames()[0]);
  return player;
}

const entryFor = (player: Player, name: string) =>
  (player.skeleton.armature.animation ?? []).find((entry) => entry.name === name)!;

describe('动画面板 operations', () => {
  it('lists the animations the armature declares', () => {
    const player = makePlayer();
    expect(animationNames(player)).toEqual(player.animationNames());
    expect(animationNames(player).length).toBeGreaterThan(1);
    expect(animationNames(null)).toEqual([]);
  });

  it('adds an empty animation and de-duplicates the name', () => {
    const player = makePlayer();
    const before = animationNames(player).length;
    expect(addAnimation(player, 'Blink')).toBe('Blink');
    expect(addAnimation(player, 'Blink')).toBe('Blink_1');
    expect(animationNames(player).length).toBe(before + 2);
    const added = entryFor(player, 'Blink');
    expect(added.bone ?? []).toEqual([]);
    expect(added.slot ?? []).toEqual([]);
    expect(added.duration).toBe(40);
    expect(added.playTimes).toBe(1);
    expect(addAnimation(null, 'x')).toBeNull();
  });

  it('resolves duplicate animation names', () => {
    const player = makePlayer();
    const existing = animationNames(player)[0];
    expect(uniqueAnimationName(player, 'BrandNew')).toBe('BrandNew');
    expect(uniqueAnimationName(player, existing)).toBe(`${existing}_1`);
    expect(uniqueAnimationName(null, 'x')).toBe('x');
  });

  it('clones an animation as an independent deep copy', () => {
    const player = makePlayer();
    const source = player.animationNames()[0];
    const original = JSON.stringify(entryFor(player, source));
    const copy = cloneAnimation(player, source);
    expect(copy).toBe(`${source}_copy`);
    expect(JSON.stringify(entryFor(player, copy!))).toBe(original.replace(`"name":"${source}"`, `"name":"${copy}"`));
    const cloned = entryFor(player, copy!);
    if (cloned.bone && cloned.bone.length > 0 && cloned.bone[0].frame && cloned.bone[0].frame.length > 0) {
      cloned.bone[0].frame[0].duration = 999;
      expect(entryFor(player, source).bone?.[0].frame?.[0].duration).not.toBe(999);
    }
    expect(cloneAnimation(player, 'does-not-exist')).toBeNull();
    expect(cloneAnimation(null, source)).toBeNull();
  });

  it('never deletes the last animation', () => {
    const player = makePlayer();
    for (const name of [...player.animationNames()]) {
      if (player.animationNames().length > 1) expect(removeAnimation(player, name)).toBe(true);
    }
    expect(animationNames(player).length).toBe(1);
    const survivor = animationNames(player)[0];
    expect(removeAnimation(player, survivor)).toBe(false);
    expect(animationNames(player)).toEqual([survivor]);
    expect(removeAnimation(player, 'missing')).toBe(false);
    expect(removeAnimation(null, survivor)).toBe(false);
  });

  it('reorders an animation and leaves its data in place', () => {
    const player = makePlayer();
    const names = animationNames(player);
    const moved = names[0];
    const payload = JSON.stringify(entryFor(player, moved));
    expect(reorderAnimation(player, moved, names.length - 1)).toBe(true);
    expect(animationNames(player).at(-1)).toBe(moved);
    expect(animationNames(player).slice(0, -1)).toEqual(names.slice(1));
    expect(JSON.stringify(entryFor(player, moved))).toBe(payload);
    expect(reorderAnimation(player, moved, names.length - 1)).toBe(false);
    expect(reorderAnimation(player, 'missing', 0)).toBe(false);
    expect(reorderAnimation(null, moved, 0)).toBe(false);
  });

  it('retargets an animation duration in place', () => {
    const player = makePlayer();
    const name = player.animationNames()[0];
    expect(setAnimationDuration(player, name, 12.6)).toBe(true);
    expect(entryFor(player, name).duration).toBe(13);
    expect(setAnimationDuration(player, name, 0)).toBe(false);
    expect(setAnimationDuration(player, name, Number.NaN)).toBe(false);
    expect(setAnimationDuration(player, 'missing', 10)).toBe(false);
  });
});

describe('animation renaming', () => {
  it('preserves the current animation and retargets play actions', () => {
    const player = new Player({ frameRate: 24, armature: [{
      name: 'armature', bone: [{ name: 'root' }], slot: [], skin: [],
      defaultActions: [{ gotoAndPlay: 'idle' }, { type: 0, name: 'idle' }],
      animation: [
        { name: 'idle', duration: 8, bone: [{ name: 'root', frame: [{ duration: 8, transform: { x: 10 } }] }] },
        { name: 'attack', duration: 8, frame: [{ duration: 8, actions: [
          { type: 0, name: 'idle', gotoAndPlay: 'idle' }, { name: 'idle' },
        ] }] },
      ],
    }] });
    const animation = player.animation!;
    const keys = animation.bone;
    player.seek(3);

    expect(renameAnimation(player, 'idle', 'attack')).toBe(false);
    expect(renameAnimation(player, 'idle', ' ')).toBe(false);
    expect(renameAnimation(player, 'idle', 'idle')).toBe(false);
    expect(renameAnimation(player, 'missing', 'stand')).toBe(false);
    expect(renameAnimation(player, 'idle', ' stand ')).toBe(true);
    expect(animationNames(player)).toEqual(['stand', 'attack']);
    expect(player.animation).toBe(animation);
    expect(player.animation?.bone).toBe(keys);
    expect(player.position).toBe(3);
    expect(player.skeleton.armature.defaultActions).toEqual([{ gotoAndPlay: 'stand' }, { type: 0, name: 'stand' }]);
    expect(entryFor(player, 'attack').frame?.[0].actions).toEqual([
      { type: 0, name: 'stand', gotoAndPlay: 'stand' }, { name: 'idle' },
    ]);
  });

  it('撤销和重做改名时跟随活动动画并保留播放位置', () => {
    const player = new Player({ frameRate: 24, armature: [{
      name: 'armature', bone: [{ name: 'root' }], slot: [], skin: [],
      animation: [{ name: 'idle', duration: 8 }, { name: 'walk', duration: 20 }],
    }] });
    player.setAnimation('walk');
    player.seek(12);
    const before = snapshotArmature(player)!;
    expect(renameAnimation(player, 'walk', 'run')).toBe(true);
    const after = snapshotArmature(player)!;
    const historyOptions = { followAnimationRename: true };

    restoreArmature(player, before, historyOptions);
    expect([player.currentAnimationName(), player.position]).toEqual(['walk', 12]);
    restoreArmature(player, after, historyOptions);
    expect([player.currentAnimationName(), player.position]).toEqual(['run', 12]);

    player.setAnimation('idle');
    restoreArmature(player, before, historyOptions);
    expect(player.currentAnimationName()).toBe('idle');
  });

  it('preserves imported Spine timelines and renames them in the exported JSON', () => {
    const run = { bones: { root: { translate: [{ x: 0 }, { time: 1, x: 20 }] } } };
    const input = { skeleton: { spine: '4.2.00' }, bones: [{ name: 'root' }], animations: { idle: {}, run } };
    const { ske } = convertLoadedSpine(readNativeSpineRuntime(input), input, () => undefined, { name: 'test' });
    const player = new Player(ske);
    player.setAnimation('run');
    player.seek(12);
    const pose = player.skeleton.bones[0].world[4];
    expect(pose).toBeGreaterThan(0);

    expect(renameAnimation(player, 'run', 'sprint')).toBe(true);
    expect(player.currentAnimationName()).toBe('sprint');
    expect(player.skeleton.bones[0].world[4]).toBeCloseTo(pose);
    const output = exportSpineAsset(ske);
    if (output.extension !== 'json') throw new Error('Expected Spine JSON');
    expect(output.json.animations).toEqual({ idle: {}, sprint: run });
    expect(Object.keys(output.json.animations as object)).toEqual(['idle', 'sprint']);
  });

  it('keeps the baked timeline as the export source when it has local edits', () => {
    const input = { skeleton: { spine: '4.2.00' }, bones: [{ name: 'root' }], animations: { idle: {} } };
    const { ske } = convertLoadedSpine(readNativeSpineRuntime(input), input, () => undefined, { name: 'test', bake: true });
    const player = new Player(ske);
    expect(setAnimationDuration(player, 'idle', 12)).toBe(true);
    expect(exportSpineAsset(ske).original).toBe(false);

    expect(renameAnimation(player, 'idle', 'stand')).toBe(true);
    expect(player.duration).toBe(12);
    const output = exportSpineAsset(ske);
    expect(output.original).toBe(false);
    if (output.extension !== 'json') throw new Error('Expected Spine JSON');
    expect(Object.keys(output.json.animations as object)).toEqual(['stand']);
  });
});
