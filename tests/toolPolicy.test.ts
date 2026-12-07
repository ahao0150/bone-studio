import { describe, expect, it } from 'vitest';
import { RAIL_TOOLS, STRUCTURE_MESH_TOOLS, TOOLS, TRANSFORM_TOOLS } from '../src/ui/chrome';
import {
  buildToolLocks,
  resolveFallbackTool,
  toolLockReason,
  type ToolAvailabilityContext,
} from '../src/ui/app/toolPolicy';

const BASE_CTX: ToolAvailabilityContext = {
  editMode: 'armature',
  playing: false,
  readonlyMode: false,
  hasMesh: true,
  meshEditMode: false,
};

describe('toolPolicy', () => {
  it('streamlines RAIL_TOOLS to 6 core tools without redundant Z/X/C/V while keeping all 14 in TOOLS', () => {
    expect(TOOLS).toHaveLength(14);
    expect(RAIL_TOOLS.map((t) => t.id)).toEqual([
      'select', 'pose', 'bone', 'weight',
      'mesh', 'pan',
    ]);
    for (const id of [...STRUCTURE_MESH_TOOLS, ...TRANSFORM_TOOLS]) {
      expect(RAIL_TOOLS.some((t) => t.id === id)).toBe(false);
    }
  });

  it('locks bone in animation mode and keeps it enabled in armature mode', () => {
    expect(toolLockReason('bone', BASE_CTX)).toBeUndefined();
    expect(toolLockReason('bone', { ...BASE_CTX, editMode: 'animation' })).toContain('骨架装配');
  });

  it('enables weight and mesh in both armature and animation modes when a mesh exists', () => {
    expect(toolLockReason('weight', BASE_CTX)).toBeUndefined();
    expect(toolLockReason('weight', { ...BASE_CTX, editMode: 'animation' })).toBeUndefined();
    expect(toolLockReason('mesh', BASE_CTX)).toBeUndefined();
    expect(toolLockReason('mesh', { ...BASE_CTX, editMode: 'animation' })).toBeUndefined();
  });

  it('locks weight, mesh, and structure mesh tools when no mesh exists', () => {
    const noMesh = { ...BASE_CTX, hasMesh: false };
    expect(toolLockReason('weight', noMesh)).toContain('没有网格');
    expect(toolLockReason('mesh', noMesh)).toContain('没有网格');
    for (const id of STRUCTURE_MESH_TOOLS) {
      expect(toolLockReason(id, noMesh)).toContain('没有网格');
    }
  });

  it('locks structure mesh tools in animation mode', () => {
    const anim = { ...BASE_CTX, editMode: 'animation' as const };
    for (const id of STRUCTURE_MESH_TOOLS) {
      expect(toolLockReason(id, anim)).toContain('骨架装配');
    }
  });

  it('keeps pan unlocked during playback while locking editing tools', () => {
    const playing = { ...BASE_CTX, playing: true };
    expect(toolLockReason('pan', playing)).toBeUndefined();
    expect(toolLockReason('select', playing)).toBe('播放中已禁用');
    expect(toolLockReason('move', playing)).toBe('播放中已禁用');
    expect(toolLockReason('weight', playing)).toBe('播放中已禁用');
  });

  it('locks everything except select and pan in readonly mode', () => {
    const ro = { ...BASE_CTX, readonlyMode: true };
    expect(toolLockReason('select', ro)).toBeUndefined();
    expect(toolLockReason('pan', ro)).toBeUndefined();
    expect(toolLockReason('move', ro)).toBe('只读观看模式');
    expect(toolLockReason('weight', ro)).toBe('只读观看模式');
  });

  it('buildToolLocks aggregates tools by reason in priority order', () => {
    const locks = buildToolLocks({ ...BASE_CTX, editMode: 'animation', hasMesh: false });
    const boneLock = locks.find((l) => l.ids.includes('bone'));
    expect(boneLock?.reason).toContain('骨架装配');
    const meshLock = locks.find((l) => l.ids.includes('weight'));
    expect(meshLock?.ids).toEqual(['weight', 'mesh']);
  });

  it('resolveFallbackTool falls back on mode/mesh locks but preserves tool during playback', () => {
    expect(resolveFallbackTool('bone', { ...BASE_CTX, editMode: 'animation' })).toBe('select');
    expect(resolveFallbackTool('weight', { ...BASE_CTX, hasMesh: false })).toBe('select');
    expect(resolveFallbackTool('meshAdd', { ...BASE_CTX, editMode: 'animation' })).toBe('select');
    expect(resolveFallbackTool('move', { ...BASE_CTX, playing: true })).toBe('move');
    expect(resolveFallbackTool('pose', { ...BASE_CTX, playing: true })).toBe('pose');
  });
});
