import type { Mat2D } from '../runtime/math';
import type { SpineVersion } from './spineSource';

export interface SpineColor { r: number; g: number; b: number; a: number }

export interface SpineBonePose {
  x: number; y: number; rotation: number; scaleX: number; scaleY: number; shearX: number; shearY: number;
  inherit?: number;
  a: number; b: number; c: number; d: number; worldX: number; worldY: number;
}

export interface RuntimeBoneData extends SpineBonePose {
  index: number; name: string; length: number; parent: RuntimeBoneData | null; skinRequired: boolean;
  setupPose?: SpineBonePose; transformMode?: number;
}

export interface RuntimeBone extends SpineBonePose {
  data: RuntimeBoneData; active: boolean; pose?: SpineBonePose; appliedPose?: SpineBonePose;
  ax: number; ay: number; arotation: number; ascaleX: number; ascaleY: number; ashearX: number; ashearY: number;
  matrix?: { a: number; b: number; c: number; d: number; tx: number; ty: number };
}

export interface RuntimeAttachment {
  name: string; path?: string; type?: number;
  x: number; y: number; width: number; height: number; rotation: number; scaleX: number; scaleY: number;
  color?: SpineColor;
  vertices: ArrayLike<number>; bones: number[] | null; worldVerticesLength: number;
  regionUVs: ArrayLike<number>; uvs: ArrayLike<number>; triangles: number[]; hullLength: number;
  region?: { name: string };
  sequence?: {
    regions: Array<{ name: string } | null>; setupIndex: number; count?: number;
    hasPathSuffix?: () => boolean; resolveIndex: (pose: RuntimeSlotPose) => number;
    getUVs: (index: number) => ArrayLike<number>;
  };
  getOffsets: (pose: RuntimeSlotPose) => ArrayLike<number>;
  getParentMesh?: () => RuntimeAttachment | null;
  getSourceMesh?: () => RuntimeAttachment | null;
  computeWorldVertices: (...args: unknown[]) => void;
}

export interface RuntimeSlotPose {
  color: SpineColor; darkColor: SpineColor | null; deform: number[];
  getAttachment(): RuntimeAttachment | null;
}

export interface RuntimeSlotData {
  index: number; name: string; boneData: RuntimeBoneData; attachmentName: string | null;
  blendMode: number; setupPose?: RuntimeSlotPose; visible?: boolean;
  color: SpineColor; darkColor: SpineColor | null;
}

export interface RuntimeSlot extends RuntimeSlotPose {
  data: RuntimeSlotData; bone: RuntimeBone; appliedPose?: RuntimeSlotPose;
}

export interface RuntimeSkin {
  name: string; bones: RuntimeBoneData[]; constraints: unknown[];
  getAttachments(): Array<{ name?: string; placeholder?: string; slotIndex: number; attachment: RuntimeAttachment }>;
}

export interface RuntimeTimeline {
  slotIndex?: number; attachment?: RuntimeAttachment; getAttachment?: () => RuntimeAttachment;
  frames?: ArrayLike<number>; vertices?: ArrayLike<number>[]; frameVertices?: ArrayLike<number>[];
  events?: Array<{ data: { name: string }; time: number; intValue: number; floatValue: number; stringValue: string }>;
  getCurvePercent?: (frame: number, ratio: number) => number;
  getCurveType?: (frame: number) => number;
  attachmentNames?: Array<string | null>;
}

export interface RuntimeAnimation {
  name: string; duration: number; timelines: RuntimeTimeline[];
  apply: (...args: unknown[]) => void;
}

export interface RuntimeConstraint {
  name: string; skinRequired?: boolean; setupPose?: RuntimeConstraint;
  softness?: number; compress?: boolean; stretch?: boolean; uniform?: boolean; scaleY?: boolean;
  bones: RuntimeBoneData[]; target: RuntimeBoneData; mix: number; bendDirection: number;
}

export interface RuntimeData {
  bones: RuntimeBoneData[]; slots: RuntimeSlotData[]; skins: RuntimeSkin[]; defaultSkin: RuntimeSkin | null;
  animations: RuntimeAnimation[];
  constraints?: RuntimeConstraint[]; ikConstraints?: RuntimeConstraint[]; transformConstraints?: RuntimeConstraint[];
  pathConstraints?: RuntimeConstraint[]; physicsConstraints?: RuntimeConstraint[];
  events: Array<{ intValue: number; floatValue: number; stringValue: string; audioPath?: string; setupPose?: { intValue: number; floatValue: number; stringValue: string } }>;
  version?: string; x: number; y: number; width: number; height: number; fps?: number;
}

export interface RuntimeSkeleton {
  bones: RuntimeBone[]; slots: RuntimeSlot[]; drawOrder: RuntimeSlot[] | { appliedPose: RuntimeSlot[] };
  ikConstraints?: Array<RuntimeConstraint & { data: RuntimeConstraint }>;
  constraints?: Array<RuntimeConstraint & { data: RuntimeConstraint; appliedPose: RuntimeConstraint }>;
  setToSetupPose(): void; setupPose(): void; setSkin(skin: RuntimeSkin | null): void;
  updateWorldTransform(physics?: number): void; update(delta: number): void;
}

export type RuntimeClass = abstract new (...args: never[]) => object;
export interface SpineRuntime {
  version: SpineVersion;
  data: RuntimeData;
  paths: Set<string>;
  is(value: object, className: string): boolean;
  create(): RuntimeSkeleton;
  apply(skeleton: RuntimeSkeleton, animation: RuntimeAnimation | null, time: number, previous: number, physics?: 'reset' | 'update' | 'pose'): void;
}

export function boneMatrix(bone: RuntimeBone): Mat2D {
  if (bone.matrix) {
    const { a, b, c, d, tx, ty } = bone.matrix;
    return [a, -b, -c, d, tx, -ty];
  }
  const p = bone.appliedPose ?? bone;
  return [p.a, -p.c, -p.b, p.d, p.worldX, -p.worldY];
}

export function drawSlots(skeleton: RuntimeSkeleton): RuntimeSlot[] {
  return Array.isArray(skeleton.drawOrder) ? skeleton.drawOrder : skeleton.drawOrder.appliedPose;
}
