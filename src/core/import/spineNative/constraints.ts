/**
 * Spine 约束解析：IK / 变换 / 路径 / 物理 / 滑块。
 *
 * 与官方 SkeletonJson 的字段语义一致（bendPositive → bendDirection ±1 等），
 * 产出对象带 `__kind` 供自研 `is()` 判断。
 */
import type { RuntimeBoneData, RuntimeConstraint } from '../spineRuntimeTypes';
import { num, str, type Raw } from './util';

export interface ConstraintResult {
  all: RuntimeConstraint[];
  ik: RuntimeConstraint[];
  transform: RuntimeConstraint[];
  path: RuntimeConstraint[];
  physics: RuntimeConstraint[];
}

const blendModes = ['normal', 'additive', 'multiply', 'screen'];

export function dbBlendMode(value: unknown): number {
  const mode = str(value) === 'add' ? 'additive' : str(value);
  const i = blendModes.indexOf(mode);
  return i < 0 ? 0 : i;
}

type Bone = (name: string) => RuntimeBoneData;

function setupOf(source: Record<string, unknown>): Record<string, unknown> {
  return { ...source };
}

function parseIk(raw: Raw, bone: Bone): RuntimeConstraint {
  const setup = {
    mix: num(raw.mix, 1), softness: num(raw.softness),
    bendDirection: raw.bendPositive === false ? -1 : 1,
    compress: Boolean(raw.compress), stretch: Boolean(raw.stretch), uniform: Boolean(raw.uniform),
  };
  return {
    __kind: 'IkConstraintData', name: str(raw.name), order: num(raw.order),
    skinRequired: Boolean(raw.skin),
    bones: (raw.bones ?? []).map((n: string) => bone(n)),
    target: bone(str(raw.target)),
    ...setup, setupPose: setupOf(setup),
    isConstraintData: true,
  } as unknown as RuntimeConstraint;
}

function parseTransform(raw: Raw, bone: Bone): RuntimeConstraint {
  // Spine 4.x：mixY 缺省时取 mixX，mixScaleY 缺省时取 mixScaleX
  const mixX = num(raw.mixX ?? raw.translateMix, 1);
  const mixScaleX = num(raw.mixScaleX ?? raw.scaleMix, 1);
  const setup = {
    rotate: num(raw.rotation), x: num(raw.x), y: num(raw.y),
    scaleX: num(raw.scaleX, 1), scaleY: num(raw.scaleY, 1), shearY: num(raw.shearY),
    mixRotate: num(raw.mixRotate ?? raw.rotateMix, 1),
    mixX,
    mixY: raw.mixY !== undefined ? num(raw.mixY) : mixX,
    mixScaleX,
    mixScaleY: raw.mixScaleY !== undefined ? num(raw.mixScaleY) : mixScaleX,
    mixShearY: num(raw.mixShearY ?? raw.shearMix, 1),
    local: Boolean(raw.local), relative: Boolean(raw.relative),
  };
  return {
    __kind: 'TransformConstraintData', name: str(raw.name), order: num(raw.order),
    skinRequired: Boolean(raw.skin),
    bones: (raw.bones ?? []).map((n: string) => bone(n)),
    target: bone(str(raw.source ?? raw.target)),
    ...setup, setupPose: setupOf(setup),
    isConstraintData: true,
  } as unknown as RuntimeConstraint;
}

function parsePath(raw: Raw, bone: Bone): RuntimeConstraint {
  const setup = {
    position: num(raw.position), spacing: num(raw.spacing),
    rotationMode: str(raw.rotateMode ?? raw.rotate) || 'tangent',
    positionMode: str(raw.positionMode) || 'percent',
    spacingMode: str(raw.spacingMode) || 'length',
    offsetRotation: num(raw.rotation ?? raw.offsetRotation),
    mixRotate: num(raw.mixRotate ?? raw.rotateMix, 1), mixX: num(raw.mixX ?? raw.translateMix, 1), mixY: num(raw.mixY ?? raw.mixX ?? raw.translateMix, 1),
    mixSpacing: num(raw.mixSpacing, 1), mixPosition: 1,
  };
  return {
    __kind: 'PathConstraintData', name: str(raw.name), order: num(raw.order),
    skinRequired: Boolean(raw.skin),
    bones: (raw.bones ?? []).map((n: string) => bone(n)),
    slot: str(raw.target),
    target: bone(str(raw.target)),
    ...setup, setupPose: setupOf(setup),
    isConstraintData: true,
  } as unknown as RuntimeConstraint;
}

function parsePhysics(raw: Raw, bone: Bone): RuntimeConstraint {
  const setup = {
    x: num(raw.x), y: num(raw.y), rotate: num(raw.rotate ?? raw.rotation), scaleX: num(raw.scaleX), shearX: num(raw.shearX),
    fps: num(raw.fps, 60), limit: num(raw.limit, 5000), inertia: num(raw.inertia, 0.5), strength: num(raw.strength, 100),
    damping: num(raw.damping, 0.85), mass: num(raw.mass, 1), wind: num(raw.wind), gravity: num(raw.gravity), mix: num(raw.mix, 1),
    mixX: num(raw.mixX ?? raw.x), mixY: num(raw.mixY ?? raw.y), mixRotate: num(raw.mixRotate ?? raw.rotate ?? raw.rotation),
    mixScaleX: num(raw.mixScaleX ?? raw.scaleX), mixShearX: num(raw.mixShearX ?? raw.shearX),
    mixInertia: num(raw.mixInertia, 1), mixStrength: num(raw.mixStrength, 1),
    mixDamping: num(raw.mixDamping, 1), mixMass: num(raw.mixMass, 1),
    mixWind: num(raw.mixWind, 1), mixGravity: num(raw.mixGravity, 1),
  };
  return {
    __kind: 'PhysicsConstraintData', name: str(raw.name), order: num(raw.order),
    skinRequired: Boolean(raw.skin),
    bone: bone(str(raw.bone)),
    ...setup, setupPose: setupOf(setup),
    isConstraintData: true,
  } as unknown as RuntimeConstraint;
}

function parseSlider(raw: Raw, bone: Bone): RuntimeConstraint {
  const setup = { x: num(raw.x), y: num(raw.y), rotate: num(raw.rotation), scaleX: num(raw.scaleX), shearX: num(raw.shearX), time: num(raw.time), mix: num(raw.mix, 1) };
  return {
    __kind: 'SliderData', name: str(raw.name), order: num(raw.order),
    skinRequired: Boolean(raw.skin),
    animation: str(raw.animation),
    bone: bone(str(raw.bone)),
    ...setup, setupPose: setupOf(setup),
    isConstraintData: true,
  } as unknown as RuntimeConstraint;
}

export function parseConstraints(
  json: Raw, bones: RuntimeBoneData[], boneIndex: Map<string, number>,
): ConstraintResult {
  const bone: Bone = (name) => {
    const at = boneIndex.get(name);
    return at === undefined ? (null as unknown as RuntimeBoneData) : bones[at];
  };
  const ik: RuntimeConstraint[] = [];
  const transform: RuntimeConstraint[] = [];
  const path: RuntimeConstraint[] = [];
  const physics: RuntimeConstraint[] = [];
  const all: RuntimeConstraint[] = [];

  // 4.3 之前：按类型分数组；4.3：统一 constraints + type
  for (const raw of (json.ik ?? []) as Raw[]) ik.push(parseIk(raw, bone));
  for (const raw of (json.transform ?? []) as Raw[]) transform.push(parseTransform(raw, bone));
  for (const raw of (json.path ?? []) as Raw[]) path.push(parsePath(raw, bone));
  for (const raw of (json.physics ?? []) as Raw[]) physics.push(parsePhysics(raw, bone));

  for (const raw of (json.constraints ?? []) as Raw[]) {
    switch (str(raw.type)) {
      case 'ik': ik.push(parseIk(raw, bone)); break;
      case 'transform': transform.push(parseTransform(raw, bone)); break;
      case 'path': path.push(parsePath(raw, bone)); break;
      case 'physics': physics.push(parsePhysics(raw, bone)); break;
      case 'slider': all.push(parseSlider(raw, bone)); break;
      default: break;
    }
  }
  for (const list of [ik, transform, path, physics]) for (const c of list) all.push(c);
  return { all, ik, transform, path, physics };
}

export { setupOf };
