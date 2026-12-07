import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readNativeSpineRuntime } from '../src/core/import/spineNative/runtime';

const FIX = 'work/spine-compat-fixtures';

describe('.skel 解析', () => {
  for (const version of ['4.3'] as const) {
    it(`解析 ${version} 的 spineboy-pro.skel 并与 JSON 版结构一致`, () => {
      const bytes = new Uint8Array(readFileSync(`${FIX}/${version}/spineboy-pro.skel`));
      const runtime = readNativeSpineRuntime(bytes);
      const data = runtime.data;
      console.log(`SKEL ${version}: bones=${data.bones.length} slots=${data.slots.length} skins=${data.skins.length} anims=${data.animations.length}`);
      expect(data.bones.length).toBeGreaterThan(10);
      expect(data.slots.length).toBeGreaterThan(10);
      expect(data.animations.length).toBeGreaterThan(0);

      // 与同目录的 JSON 版对比骨骼与动画结构
      const json = JSON.parse(readFileSync(`${FIX}/${version}/spineboy-pro.json`, 'utf8'));
      const fromJson = readNativeSpineRuntime(json);
      expect(data.bones.map((b) => b.name)).toEqual(fromJson.data.bones.map((b) => b.name));
      expect(data.slots.map((s) => s.name)).toEqual(fromJson.data.slots.map((s) => s.name));
      expect(data.animations.map((a) => a.name)).toEqual(fromJson.data.animations.map((a) => a.name));
      for (let i = 0; i < data.bones.length; i++) {
        const a = data.bones[i];
        const b = fromJson.data.bones[i];
        expect(a.length).toBeCloseTo(b.length, 3);
        const pa = a.setupPose ?? a;
        const pb = b.setupPose ?? b;
        expect(pa.x).toBeCloseTo(pb.x, 3);
        expect(pa.y).toBeCloseTo(pb.y, 3);
        expect(pa.rotation).toBeCloseTo(pb.rotation, 3);
      }
    });
  }

  it('4.2 的 spineboy-pro.skel 被覆盖时与 JSON 一致，未覆盖时给出可读提示', () => {
    const bytes = new Uint8Array(readFileSync(`${FIX}/4.2/spineboy-pro.skel`));
    let data: ReturnType<typeof readNativeSpineRuntime>['data'];
    try {
      data = readNativeSpineRuntime(bytes).data;
    } catch (error) {
      expect((error as Error).message).toMatch(/not supported|Unsupported/);
      return;
    }
    const json = readNativeSpineRuntime(JSON.parse(readFileSync(`${FIX}/4.2/spineboy-pro.json`, 'utf8'))).data;
    expect(data.bones.map((b) => b.name)).toEqual(json.bones.map((b) => b.name));
    expect(data.slots.map((s) => s.name)).toEqual(json.slots.map((s) => s.name));
    expect((data.ikConstraints ?? []).map((c) => c.name)).toEqual((json.ikConstraints ?? []).map((c) => c.name));
    expect((data.transformConstraints ?? []).map((c) => c.name)).toEqual((json.transformConstraints ?? []).map((c) => c.name));
    for (let i = 0; i < (data.ikConstraints ?? []).length; i++) {
      expect(data.ikConstraints![i].mix ?? 1).toBeCloseTo(json.ikConstraints![i].mix ?? 1, 4);
      expect(data.ikConstraints![i].bones).toEqual(json.ikConstraints![i].bones);
      expect(data.ikConstraints![i].target).toBe(json.ikConstraints![i].target);
    }
  });

  it('4.2 样本的动画名与 JSON 版一致', () => {
    const dir = process.env.BONESTUDIO_SPINE42_SAMPLE;
    if (!dir) return;
    const bytes = new Uint8Array(readFileSync(`${dir}/char000204.skel`));
    const data = readNativeSpineRuntime(bytes).data;
    const json = readNativeSpineRuntime(JSON.parse(readFileSync(`${dir}/char000204.json`, 'utf8'))).data;
    expect(data.bones.map((b) => b.name)).toEqual(json.bones.map((b) => b.name));
    expect(data.slots.map((s) => s.name)).toEqual(json.slots.map((s) => s.name));
    expect(data.animations.map((a) => a.name)).toEqual(json.animations.map((a) => a.name));
    expect((data.transformConstraints ?? []).length).toBe((json.transformConstraints ?? []).length);
    expect((data.ikConstraints ?? []).length).toBe((json.ikConstraints ?? []).length);
  });

  it('渲染 .skel 一帧不抛错', () => {
    const bytes = new Uint8Array(readFileSync(`${FIX}/4.3/spineboy-pro.skel`));
    const runtime = readNativeSpineRuntime(bytes);
    const sk = runtime.create();
    expect(sk.bones.length).toBeGreaterThan(0);
    runtime.apply(sk, runtime.data.animations[0] ?? null, 0.5, -1);
    for (const bone of sk.bones) {
      expect(Number.isFinite(bone.worldX)).toBe(true);
      expect(Number.isFinite(bone.worldY)).toBe(true);
    }
  });
});
