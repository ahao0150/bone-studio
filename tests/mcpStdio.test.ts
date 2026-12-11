/**
 * 真实 stdio 端到端：起 dist-mcp/server.js（先 `npm run build:mcp`），握手 → tools/list → 新建工程 → 渲染。
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { DbSkeletonData } from '../src/core/types';
import { decodePng, encodePng } from '../src/tools/png';
// @ts-expect-error -- plain ESM helper without types
import { startMcp } from '../tools/mcp-client.mjs';

const SERVER = join(__dirname, '..', 'dist-mcp', 'server.js');

async function withJumpProject(run: (mcp: ReturnType<typeof startMcp>, dir: string, file: string) => Promise<void>) {
  const root = resolve(tmpdir());
  const dir = mkdtempSync(join(root, 'bs-mcp-jump-'));
  const mcp = startMcp({ BONESTUDIO_PROJECTS: dir });
  try {
    await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    await mcp.call('project_new', { name: 'pirate-fixture', frameRate: 24 });
    await mcp.call('bone_create', { name: 'hip', parent: 'root', y: -182 });
    await mcp.call('animation_create', { name: 'jump', duration: 24 });
    await run(mcp, dir, join(dir, 'pirate-fixture', 'pirate-fixture_ske.json'));
  } finally {
    await mcp.call('session_release', {});
    mcp.close();
    if (dirname(dir) === root) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

function jumpFromFile(file: string) {
  const doc = JSON.parse(readFileSync(file, 'utf8')) as DbSkeletonData;
  return doc.armature[0].animation!.find((anim) => anim.name === 'jump')!;
}

describe.skipIf(!existsSync(SERVER))('MCP over stdio', () => {
  it('binds a continuous arm, returns a bend preview, and persists one undoable edit', () => withJumpProject(async (mcp, dir, file) => {
    const width = 240, height = 56;
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const capX = Math.min(213, Math.max(26, x));
      if (Math.hypot(x - capX, y - 28) <= 22) rgba.set([230, 154, 63, 255], (y * width + x) * 4);
    }
    for (const [x, y] of [[20, 2], [21, 2], [20, 3]]) rgba[(y * width + x) * 4 + 3] = 4;
    const asset = join(dir, 'arm.png');
    writeFileSync(asset, encodePng({ width, height, rgba }));
    await mcp.call('bone_create', { name: 'upper_arm', parent: 'root', length: 120 });
    await mcp.call('bone_create', { name: 'forearm', parent: 'upper_arm', x: 120, length: 120 });
    await mcp.call('image_add', { file: asset, slot: 'arm', bone: 'upper_arm', x: 120 });
    await mcp.call('set_current_animation', { animation: 'jump' });

    const before = readFileSync(file, 'utf8');
    const history = await mcp.call('history_status');
    const out = join(dir, 'joint.png');
    const args = { slot: 'arm', parent: 'upper_arm', child: 'forearm', out };
    await expect(mcp.call('mesh_bind_joint', { ...args, parent: 'root' })).rejects.toThrow(/直接父子骨骼/);
    expect(existsSync(out)).toBe(false);
    await expect(mcp.call('mesh_bind_joint', { ...args, out: asset })).rejects.toThrow(/EEXIST/);
    expect(await mcp.call('history_status')).toEqual(history);
    expect(readFileSync(file, 'utf8')).toBe(before);

    const result = await mcp.request('tools/call', { name: 'mesh_bind_joint', arguments: { ...args, inline: true } });
    expect(result.isError, JSON.stringify(result.content[0])).not.toBe(true);
    const receipt = JSON.parse(result.content[0].text);
    expect(receipt).toMatchObject({
      slot: 'arm', bones: ['upper_arm', 'forearm'], angles: [null, 0, 45, 90], cellSize: [256, 256],
      synced: dirname(file), undoDepth: history.undoDepth + 1,
    });
    expect(receipt.setupIoU).toBeGreaterThan(0.98);
    expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    expect(Buffer.from(result.content[1].data, 'base64')).toEqual(readFileSync(out));
    const sheet = decodePng(readFileSync(out));
    expect([sheet.width, sheet.height]).toEqual([1024, 256]);
    const [x0, y0, x1, y1] = receipt.bounds;
    const scale = Math.min(240 / (x1 - x0), 240 / (y1 - y0));
    const x = Math.floor((124 - x0) * scale + (256 - (x1 - x0) * scale) / 2);
    const y = Math.floor((-5 - y0) * scale + (256 - (y1 - y0) * scale) / 2);
    expect(sheet.rgba[(y * sheet.width + 768 + x) * 4 + 3]).toBe(255);

    const after = readFileSync(file, 'utf8');
    const saved = JSON.parse(after).armature[0];
    expect(saved.animation).toEqual(JSON.parse(before).armature[0].animation);
    expect((await mcp.call('animations_list')).current).toBe('jump');
    expect(saved.skin[0].slot[0].display[0]).toMatchObject({ type: 'mesh', weights: expect.any(Array) });
    await mcp.call('history_undo');
    expect(readFileSync(file, 'utf8')).toBe(before);
    await mcp.call('history_redo');
    expect(readFileSync(file, 'utf8')).toBe(after);
    await mcp.call('session_release');
    await mcp.call('project_open', { name: 'pirate-fixture' });
    expect((await mcp.call('mesh_detail', { slot: 'arm' })).weightBones).toEqual(['upper_arm', 'forearm']);
  }));

  it('骨骼关键帧保存为数字，整批撤销或回滚', () => withJumpProject(async (mcp, _dir, file) => {
    const before = readFileSync(file, 'utf8');
    const written = await mcp.call('bone_keys', {
      animation: 'jump',
      keys: [
        { bone: 'hip', frame: 6, y: '24', x: '-1.5', rotation: '20', shear: '-2', scaleX: '1.25', scaleY: '0.75' },
        { bone: 'hip', frame: 12, y: 30, easing: ['0.25', 0, '0.75', 1] },
      ],
    });
    const timeline = jumpFromFile(file).bone![0];
    expect(timeline.translateFrame?.[1]).toMatchObject({ x: -1.5, y: 24 });
    expect(timeline.rotateFrame?.[1]).toMatchObject({ rotate: 20, skew: -2 });
    expect(timeline.scaleFrame?.[1]).toMatchObject({ x: 1.25, y: 0.75 });
    expect(timeline.translateFrame?.[2]).toMatchObject({ y: 30, curve: [0.25, 0, 0.75, 1] });
    await mcp.call('set_current_animation', { animation: 'jump' });
    const pose = await mcp.call('bone_transform_get', { bone: 'hip', frame: 6 });
    expect(pose.transform.y).toBe(-158);
    expect(written).toMatchObject({ animation: 'jump', written: 2, synced: dirname(file),
      diff: [{ animation: 'jump', boneTracks: [{ bone: 'hip', change: 'added', frames: [0, 6, 12] }] }],
    });
    const after = readFileSync(file, 'utf8');
    await mcp.call('history_undo');
    expect(readFileSync(file, 'utf8')).toBe(before);
    const history = await mcp.call('history_status');
    const error = await mcp.request('tools/call', { name: 'bone_keys', arguments: {
      animation: 'jump', keys: [{ bone: 'hip', frame: 6, y: 24 }, { bone: 'hip', frame: 12, y: '30px' }],
    } });
    expect(error.isError).toBe(true);
    expect(error.content[0].text).toContain('keys[1] 失败: y 必须是有限数字');
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await mcp.call('history_status')).toEqual(history);
    expect((await mcp.call('animation_detail', { animation: 'jump' })).bones).toEqual([]);
    await mcp.call('history_redo');
    expect(readFileSync(file, 'utf8')).toBe(after);

    await mcp.call('bone_key', { animation: 'jump', bone: 'hip', frame: 6, y: 24 });
    expect(jumpFromFile(file).bone![0].translateFrame).toEqual(timeline.translateFrame);
    const { tools } = await mcp.request('tools/list', {});
    expect(tools.find((tool: { name: string }) => tool.name === 'bone_key').inputSchema.required).toContain('animation');
    const input = tools.find((tool: { name: string }) => tool.name === 'bone_keys').inputSchema;
    expect(input.properties.keys.items.required).toEqual(['bone', 'frame']);
    for (const channel of ['frame', 'x', 'y', 'rotate', 'rotation', 'shear', 'scaleX', 'scaleY']) {
      expect(input.properties.keys.items.properties[channel].type).toBe('number');
    }
  }));

  it('通道键显式指定动画，越界整批回滚并保护末帧', () => withJumpProject(async (mcp, _dir, file) => {
    await mcp.call('animation_create', { name: 'die', duration: 48 });
    await mcp.call('bone_keys', { animation: 'idle', keys: [
      { bone: 'hip', frame: 0, rotate: 0 },
      { bone: 'hip', frame: 12, rotate: 1.8, easing: [0.42, 0, 0.58, 1] },
      { bone: 'hip', frame: 24, rotate: 0 },
    ] });
    await mcp.call('render_frame', { animation: 'die', frame: 30, out: join(dirname(file), 'die.png'), width: 16, height: 16 });
    const dieBefore = JSON.parse(readFileSync(file, 'utf8')).armature[0].animation.find((a: { name: string }) => a.name === 'die');
    const key = { bone: 'hip', frame: 23, rotate: 33 };
    const written = await mcp.call('bone_key', { ...key, animation: 'idle' });
    expect(await mcp.call('animations_list')).toMatchObject({ current: 'die', duration: 48 });
    expect(written).toMatchObject({ animation: 'idle', frame: 23, resolvedFrame: 23, warnings: [], diff: [
      { animation: 'idle', boneTracks: [{ bone: 'hip', change: 'modified', frames: [23] }] },
    ] });

    const baseline = readFileSync(file, 'utf8');
    const idle = JSON.parse(baseline).armature[0].animation.find((a: { name: string }) => a.name === 'idle');
    expect(idle.bone[0].rotateFrame.at(-1)).toMatchObject({ rotate: 0, duration: 0 });
    expect(idle.bone[0].rotateFrame[1].curve).toEqual([0.42, 0, 0.58, 1]);
    const history = await mcp.call('history_status');
    const tooLate = { ...key, frame: 26, rotate: 99 };
    await expect(mcp.call('bone_key', tooLate)).rejects.toThrow('animation is required; current=die');
    await expect(mcp.call('bone_key', { ...key, animation: 'die_v9_nonexistent' })).rejects.toThrow('unknown animation: die_v9_nonexistent');
    await expect(mcp.call('bone_key', { ...key, animation: 'idle', frame: -0.1 })).rejects.toThrow('frame -0.1 out of range');
    await expect(mcp.call('bone_key', { ...key, animation: 'idle', frame: 24.1 })).rejects.toThrow('frame 24.1 out of range');
    await expect(mcp.call('bone_keys', { keys: [tooLate] })).rejects.toThrow('keys[0] 失败: animation is required; current=die');
    await expect(mcp.call('bone_keys', { keys: [
      { ...tooLate, animation: 'die' },
      { ...tooLate, animation: 'idle' },
    ] })).rejects.toThrow('keys[1] 失败: frame 26 out of range');
    await expect(mcp.call('bone_keys', { animation: 'idle', clamp: true, keys: [
      { ...tooLate, clamp: false },
    ] })).rejects.toThrow('keys[0] 失败: frame 26 out of range');
    expect(readFileSync(file, 'utf8')).toBe(baseline);
    expect(await mcp.call('history_status')).toEqual(history);
    expect((await mcp.call('animation_detail', { animation: 'die' })).bones).toEqual(dieBefore.bone);

    const batch = await mcp.call('bone_keys', { animation: 'die', clamp: true, keys: [
      { ...tooLate, frame: 28 },
      { ...tooLate, animation: 'idle' },
    ] });
    expect(batch).toMatchObject({ animation: null, written: 2, undoDepth: history.undoDepth + 1,
      keys: [
        { index: 0, animation: 'die', bone: 'hip', resolvedFrame: 28, warnings: [] },
        { index: 1, animation: 'idle', bone: 'hip', resolvedFrame: 24, warnings: [
          { code: 'frame_clamped', clampedFrom: 26, clampedTo: 24 },
          { code: 'closing_key_overwritten', channels: ['rotate'] },
        ] },
      ],
      diff: [
        { animation: 'die', boneTracks: [{ bone: 'hip', change: 'added', frames: [0, 28] }] },
        { animation: 'idle', boneTracks: [{ bone: 'hip', change: 'modified', frames: [24] }] },
      ],
    });
    await mcp.call('history_undo');
    expect(readFileSync(file, 'utf8')).toBe(baseline);
    expect(await mcp.call('set_current_animation', { animation: 'idle' })).toMatchObject({ current: 'idle', duration: 24 });
    expect(await mcp.call('animations_list')).toMatchObject({ current: 'idle', duration: 24 });
    await expect(mcp.call('bone_key', key)).rejects.toThrow('animation is required; current=idle');
    await expect(mcp.call('set_current_animation', { animation: 'missing' })).rejects.toThrow('unknown animation: missing');
    const closing = await mcp.call('bone_key', { animation: 'idle', bone: 'hip', frame: 24, rotate: 2 });
    expect(closing).toMatchObject({ resolvedFrame: 24, warnings: [{ code: 'closing_key_overwritten', channels: ['rotate'] }] });
    const perKey = await mcp.call('bone_keys', { keys: [{ animation: 'die', ...key, frame: 29.6 }] });
    expect(perKey).toMatchObject({ animation: 'die', keys: [{ animation: 'die', resolvedFrame: 30 }] });
    expect(await mcp.call('animations_list')).toMatchObject({ current: 'idle' });
  }));

  it('插槽颜色关键帧按数值降低透明度，单独清除颜色轨道', () => withJumpProject(async (mcp, dir, file) => {
    const image = join(dir, 'shadow.png');
    const rgba = new Uint8Array(8 * 8 * 4);
    for (let offset = 0; offset < rgba.length; offset += 4) rgba.set([90, 150, 210, 255], offset);
    writeFileSync(image, encodePng({ width: 8, height: 8, rgba }));
    await mcp.call('image_add', { file: image, bone: 'root', slot: 'shadow' });
    const slot = { animation: 'jump', slot: 'shadow' };
    await mcp.call('slot_key', { ...slot, frame: 10, color: { rM: '80', gM: 100, bM: 60, aM: '100', rO: '-6' } });
    await mcp.call('slot_key', { ...slot, frame: 14, color: { aM: '25' } });
    await mcp.call('slot_key', { ...slot, frame: 18, attachment: '' });
    const track = jumpFromFile(file).slot![0];
    expect(track.colorFrame?.slice(1).map((key) => key.value)).toEqual([
      { rM: 80, gM: 100, bM: 60, aM: 100, rO: -6 },
      { rM: 80, gM: 100, bM: 60, aM: 25, rO: -6 },
    ]);

    // 旧版落盘的字符串颜色重开后也能正确采样和重写。
    const legacy = JSON.parse(readFileSync(file, 'utf8'));
    legacy.armature[0].animation.find((anim: { name: string }) => anim.name === 'jump').slot[0].colorFrame[1].value.rM = '80';
    writeFileSync(file, JSON.stringify(legacy));
    await mcp.call('project_open', { name: 'pirate-fixture' });
    const pixel = async (frame: number) => {
      const out = join(dir, 'render.png');
      await mcp.call('render_frame', { animation: 'jump', frame, out, background: 'transparent', width: 32, height: 32, bounds: [-4, -4, 4, 4] });
      const offset = (16 * 32 + 12) * 4;
      return Array.from(decodePng(readFileSync(out)).rgba.slice(offset, offset + 4));
    };
    expect(await pixel(10)).toEqual([72, 150, 126, 255]);
    expect(await pixel(12)).toEqual([72, 150, 126, 159]);
    expect(await pixel(14)).toEqual([72, 150, 126, 64]);

    const before = readFileSync(file, 'utf8');
    const error = await mcp.request('tools/call', { name: 'slot_key', arguments: { ...slot, frame: 10, color: { aM: '' } } });
    expect(error.isError).toBe(true);
    expect(error.content[0].text).toContain('color.aM 必须是有限数字');
    expect(readFileSync(file, 'utf8')).toBe(before);
    await expect(mcp.call('slot_key', { ...slot, frame: 10 })).rejects.toThrow('removeColor: true');
    expect(await mcp.call('slot_key', { ...slot, removeColor: true })).toMatchObject({ removedColor: true });
    expect(jumpFromFile(file).slot![0]).toEqual({ name: 'shadow', displayFrame: track.displayFrame });
    expect(await pixel(14)).toEqual([90, 150, 210, 255]);
    expect(await pixel(18)).toEqual([0, 0, 0, 0]);
    await mcp.call('history_undo');
    expect(jumpFromFile(file).slot![0]).toEqual(track);
    const { tools } = await mcp.request('tools/list', {});
    const color = tools.find((tool: { name: string }) => tool.name === 'slot_key').inputSchema.properties.color;
    for (const channel of ['aM', 'rM', 'gM', 'bM', 'aO', 'rO', 'gO', 'bO']) {
      expect(color.properties[channel].type).toBe('number');
    }
  }));

  it('按文件打开后显式报告关键帧未绑定工作区', () => withJumpProject(async (mcp, dir, file) => {
    const key = { animation: 'jump', bone: 'hip', frame: 6, y: 24 };
    const before = readFileSync(file, 'utf8');
    expect(await mcp.call('project_open', { file })).toMatchObject({ workspace: null, writeMode: 'unbound' });
    const error = await mcp.request('tools/call', { name: 'bone_key', arguments: key });
    expect(error.isError).toBe(true);
    expect(error.content[0].text).toContain('尚未绑定工作区');
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await mcp.call('history_status')).toMatchObject({ undoDepth: 0 });

    expect(await mcp.call('project_open', { file, sync: false })).toMatchObject({ workspace: null, writeMode: 'memory' });
    expect(await mcp.call('bone_key', key)).toMatchObject({ synced: null });
    expect(readFileSync(file, 'utf8')).toBe(before);

    const collab = join(dir, '.collab', 'pirate-mirror');
    expect(await mcp.call('project_save', { name: '@collab:pirate-mirror' })).toMatchObject({ dir: collab });
    expect(await mcp.call('project_open', { collabKey: '@collab:pirate-mirror' })).toMatchObject({ workspace: collab });
    expect(await mcp.call('bone_key', { ...key, frame: 12, y: 8 })).toMatchObject({ synced: collab });
    expect(jumpFromFile(join(collab, 'pirate-mirror_ske.json')).bone![0].translateFrame?.map((frame) => frame.y)).toEqual([0, 24, 8]);
    expect(readFileSync(file, 'utf8')).toBe(before);
  }));

  it('兼容旧文件中的骨骼和合并颜色关键帧', () => withJumpProject(async (mcp, _dir, file) => {
    await mcp.call('slot_create', { name: 'shadow', bone: 'root' });
    const legacy = JSON.parse(readFileSync(file, 'utf8'));
    const jump = legacy.armature[0].animation.find((anim: { name: string }) => anim.name === 'jump');
    jump.bone = [{ name: 'hip', translateFrame: [{ duration: 6, y: 0 }, { duration: 18, y: '24' }] }];
    jump.slot = [{ name: 'shadow', frame: [{ duration: 10, displayIndex: 0 }, { duration: 14, displayIndex: -1, color: { rM: '80', aM: '100' } }] }];
    writeFileSync(file, JSON.stringify(legacy));

    await mcp.call('project_open', { name: 'pirate-fixture' });
    await mcp.call('render_frame', { animation: 'jump', frame: 6, out: join(dirname(file), 'legacy.png'), width: 32, height: 32 });
    expect((await mcp.call('bone_transform_get', { bone: 'hip', frame: 6 })).transform.y).toBe(-158);
    const slot = { animation: 'jump', slot: 'shadow' };
    await mcp.call('slot_key', { ...slot, frame: 10, color: { aM: '25' } });
    expect(jumpFromFile(file).bone![0].translateFrame?.[1].y).toBe(24);
    expect(jumpFromFile(file).slot![0].frame![1]).toMatchObject({ duration: 14, displayIndex: -1, color: { rM: 80, aM: 25 } });
    await mcp.call('slot_key', { ...slot, removeColor: true });
    expect(jumpFromFile(file).slot![0].frame).toEqual([{ duration: 10, displayIndex: 0 }, { duration: 14, displayIndex: -1, tweenEasing: 0 }]);
  }));
  it('negotiates, lists tools and drives a project', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bs-stdio-'));
    const mcp = startMcp({ BONESTUDIO_PROJECTS: dir });
    try {
      const init = await mcp.request('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
      expect(init.protocolVersion).toBe('2025-06-18');
      const list = await mcp.request('tools/list', {});
      const names = list.tools.map((t: { name: string }) => t.name);
      for (const n of ['project_import', 'image_add', 'mesh_create', 'mesh_auto', 'weights_auto', 'bone_key', 'slot_key', 'ffd_key', 'ffd_keys', 'ffd_get', 'render_frame', 'render_animation', 'spine_export', 'editor_url', 'editor_screenshot', 'editor_tabs', 'session_release']) expect(names).toContain(n);
      const meshAutoTool = list.tools.find((t: { name: string }) => t.name === 'mesh_auto');
      expect(meshAutoTool.description).toContain('自动生成网格');
      expect(meshAutoTool.annotations.readOnlyHint).toBe(false);
      const ffdKeyTool = list.tools.find((t: { name: string }) => t.name === 'ffd_key');
      const ffdGetTool = list.tools.find((t: { name: string }) => t.name === 'ffd_get');
      expect(ffdKeyTool.description).toContain('偏移增量');
      expect(ffdKeyTool.annotations.readOnlyHint).toBe(false);
      expect(ffdGetTool.annotations.readOnlyHint).toBe(true);
      await mcp.call('project_new', { name: 'stdio' });
      await mcp.call('bone_create', { name: 'b1', parent: 'root', length: 50 });
      expect(existsSync(join(dir, 'stdio', '.lock'))).toBe(true);
      const rel = await mcp.call('session_release', {});
      expect(rel.released).toContain('stdio');
      expect(existsSync(join(dir, 'stdio', '.lock'))).toBe(false);
      await mcp.call('bone_key', { animation: 'idle', bone: 'b1', frame: 12, rotate: 30 });
      const boneDetail = await mcp.call('animation_detail', {});
      const b1Row = boneDetail.bones.find((b: { bone: string }) => b.bone === 'b1');
      expect(b1Row.keyCount).toBe(2);
      expect(b1Row.frames.map((f: { frame: number }) => f.frame)).toEqual([0, 12]);
      const out = join(dir, 'f.png');
      await mcp.call('render_frame', { out, frame: 6 });
      expect(readFileSync(out).subarray(1, 4).toString()).toBe('PNG');
      const undo = await mcp.call('history_undo', {});
      expect(undo.undone).toBe(true);

      // mesh_auto 端到端：加图 → 自动生成网格 → 检查顶点数与内点 → 一次撤销回到图片
      const autoPngPath = join(dir, 'blob.png');
      const blobRgba = new Uint8Array(64 * 64 * 4);
      for (let y = 8; y < 56; y++) {
        for (let x = 8; x < 56; x++) {
          const i = (y * 64 + x) * 4;
          blobRgba[i] = 180; blobRgba[i + 1] = 100; blobRgba[i + 2] = 220; blobRgba[i + 3] = 255;
        }
      }
      writeFileSync(autoPngPath, encodePng({ width: 64, height: 64, rgba: blobRgba }));
      await mcp.call('image_add', { file: autoPngPath, slot: 'blob', bone: 'b1' });
      const autoRes = await mcp.call('mesh_auto', { slot: 'blob', density: 3, interior: true });
      expect(autoRes.hull).toBeGreaterThanOrEqual(20);
      expect(autoRes.interiorVertices).toBeGreaterThan(0);
      expect(autoRes.triangles).toBeGreaterThan(0);
      const undoAuto = await mcp.call('history_undo', {});
      expect(undoAuto.undone).toBe(true);

      // FFD 端到端：加图 → 转网格 → 错长度显式报错 → 写 FFD → 读自检 → animation_detail → 一次撤销
      const pngPath = join(dir, 'ear.png');
      const rgba = new Uint8Array(32 * 32 * 4).fill(200);
      writeFileSync(pngPath, encodePng({ width: 32, height: 32, rgba }));
      await mcp.call('image_add', { file: pngPath, slot: 'ear', bone: 'b1' });
      await mcp.call('mesh_create', { slot: 'ear', cols: 2, rows: 2 }); // 9 vertices = 18 floats
      const badLen = await mcp.request('tools/call', { name: 'ffd_key', arguments: { slot: 'ear', frame: 6, vertices: [1, 2, 3, 4] } });
      expect(badLen.isError).toBe(true);
      expect(badLen.content[0].text).toContain('18');
      await mcp.call('ffd_keys', {
        slot: 'ear',
        keys: [
          { frame: 0, offset: 0, vertices: [0, 0] },
          { frame: 12, offset: 0, vertices: [12, -8] },
        ],
      });
      const ffdDetail = await mcp.call('animation_detail', {});
      expect(ffdDetail.ffd[0]).toMatchObject({ slot: 'ear', keys: 2 });
      const mid = await mcp.call('ffd_get', { slot: 'ear', frame: 6 });
      expect(mid.offsets.slice(0, 2)).toEqual([6, -4]);
      const undoFfd = await mcp.call('history_undo', {});
      expect(undoFfd.undone).toBe(true);
      const afterUndo = await mcp.call('animation_detail', {});
      expect(afterUndo.ffd).toHaveLength(0);
      // 内置技能库可检索到 FFD 文档
      const ffdGuide = await mcp.call('skill_guide', { topic: 'ffd' });
      expect(ffdGuide.content).toContain('ffd_key');
    } finally { mcp.close(); }
  }, 30000);

  it('supports MCP 2.0 capabilities: instructions, annotations, built-in skill, resources, prompts, completions and inline PNG', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bs-stdio-v2-'));
    const mcp = startMcp({ BONESTUDIO_PROJECTS: dir });
    try {
      const init = await mcp.request('initialize', { protocolVersion: '2025-11-25', capabilities: {} });
      expect(init.protocolVersion).toBe('2025-11-25');
      expect(init.serverInfo.version).toBe('2.0.0');
      expect(init.capabilities.resources).toBeTruthy();
      expect(init.capabilities.prompts).toBeTruthy();
      expect(init.capabilities.completions).toBeTruthy();
      expect(typeof init.instructions).toBe('string');
      expect(init.instructions).toContain('skill_guide');

      // tools/list: annotations + skill_guide
      const list = await mcp.request('tools/list', {});
      const guideTool = list.tools.find((t: { name: string }) => t.name === 'skill_guide');
      expect(guideTool).toBeTruthy();
      expect(guideTool.annotations.readOnlyHint).toBe(true);
      expect(guideTool.annotations.destructiveHint).toBe(false);
      const delTool = list.tools.find((t: { name: string }) => t.name === 'bone_delete');
      expect(delTool.annotations.destructiveHint).toBe(true);

      // skill_guide tool (no external skill installation required)
      const idx = await mcp.call('skill_guide', {});
      expect(idx.topics.map((t: { id: string }) => t.id)).toContain('coordinates');
      const coords = await mcp.call('skill_guide', { topic: 'coordinates' });
      expect(coords.content).toContain('layers_add');
      const all = await mcp.call('skill_guide', { topic: 'all' });
      expect(all.content.length).toBeGreaterThan(3000);

      // resources/list, resources/templates/list, resources/read
      const resList = await mcp.request('resources/list', {});
      expect(resList.resources.some((r: { uri: string }) => r.uri === 'bonestudio://skill/rigging')).toBe(true);
      const tmplList = await mcp.request('resources/templates/list', {});
      expect(tmplList.resourceTemplates.some((t: { uriTemplate: string }) => t.uriTemplate === 'bonestudio://skill/{topic}')).toBe(true);
      const riggingRes = await mcp.request('resources/read', { uri: 'bonestudio://skill/rigging' });
      expect(riggingRes.contents[0].text).toContain('zIndex');
      const wsRes = await mcp.request('resources/read', { uri: 'bonestudio://workspace/projects' });
      expect(JSON.parse(wsRes.contents[0].text).projects).toEqual([]);

      // prompts/list, prompts/get
      const promptList = await mcp.request('prompts/list', {});
      expect(promptList.prompts.some((p: { name: string }) => p.name === 'create-character')).toBe(true);
      const prompt = await mcp.request('prompts/get', { name: 'create-character', arguments: { concept: '机械猫' } });
      expect(prompt.messages[0].content.text).toContain('机械猫');
      expect(prompt.messages[0].content.text).toContain('layers_add');

      // completion/complete
      const comp = await mcp.request('completion/complete', {
        ref: { type: 'ref/resource', uri: 'bonestudio://skill/{topic}' },
        argument: { name: 'topic', value: 'co' },
      });
      expect(comp.completion.values).toContain('coordinates');

      // inline PNG image block in render_frame
      await mcp.call('project_new', { name: 'v2-inline' });
      const out = join(dir, 'inline.png');
      const rawRender = await mcp.request('tools/call', { name: 'render_frame', arguments: { out, setup: true, inline: true } });
      expect(rawRender.content.length).toBe(2);
      expect(rawRender.content[1].type).toBe('image');
      expect(rawRender.content[1].mimeType).toBe('image/png');
      expect(Buffer.from(rawRender.content[1].data, 'base64').subarray(1, 4).toString()).toBe('PNG');
    } finally { mcp.close(); }
  }, 30000);
});
