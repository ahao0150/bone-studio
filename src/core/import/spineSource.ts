import type { DbArmatureData, DbSkeletonData } from '../types';
import type { SpineJson } from './spineCommon';

export type SpineVersion = '3.8' | '4.0' | '4.1' | '4.2' | '4.3';
export type SpineInput = SpineJson | Uint8Array;

export const SPINE_FEATURES = {
  clipping: '裁剪和反向裁剪',
  sequence: '图像序列',
  tint: '双色着色',
  attachmentColor: '附件独立着色',
  point: '点附件',
  path: '路径附件或约束',
  transform: '变换约束',
  physics: '物理约束',
  slider: '滑块约束',
  ik: 'Spine 专有 IK 参数',
  skin: '皮肤专属骨骼或约束',
  linkedMesh: '关联式网格',
  weightedDeform: '逐骨骼权重网格变形',
  weightedBind: '逐骨骼网格绑定坐标',
  inherit: 'Spine 骨骼继承方式',
  drawOrderFolder: '绘制顺序文件夹',
  eventData: '事件参数或音频引用',
  visibility: 'Spine 槽位可见性',
  unknown: '当前版本无法识别的 Spine 数据',
} as const;

export type SpineFeature = keyof typeof SPINE_FEATURES;

export interface SpineSource {
  version: SpineVersion;
  /** JSON 原文或二进制原始字节（Base64）。 */
  data: string;
  format: 'json' | 'skel';
  features: SpineFeature[];
  regions: Array<{ path: string; width: number; height: number; alias?: string }>;
  /** 判断普通元件是否可重用保留的源数据。元件改名不影响 Spine 文件内容。 */
  revision: string;
  /** 是否已完成 DragonBones 帧烘焙（false 表示打开时走原生运行时直驱，跳过耗时逐帧烘焙）。 */
  baked?: boolean;
  /** 用户是否在编辑器里修改过 Spine 专有特性或源 JSON。 */
  edited?: boolean;
  /** 每次编辑 Spine 专有特性时递增，驱动原生运行时热刷新。 */
  editVersion?: number;
  /** 源骨架原点（Spine 的 skeleton.x / skeleton.y），导出时回写以保持位置。 */
  originX?: number;
  originY?: number;
}

export function usesNativeSpine(source: SpineSource | undefined): source is SpineSource {
  return Boolean(source && (source.format === 'skel' || source.features.length > 0 || source.baked === false || source.edited));
}

function readBinaryString(bytes: Uint8Array, start: number): { end: number; text: string } | null {
  let size = 0;
  let at = start;
  for (let shift = 0; shift < 28 && at < bytes.length; shift += 7) {
    const byte = bytes[at++];
    size += (byte & 127) * 2 ** shift;
    if (byte >= 128) continue;
    const end = at + Math.max(0, size - 1);
    return end <= bytes.length && size <= 128
      ? { end, text: new TextDecoder().decode(bytes.subarray(at, end)) }
      : null;
  }
  return null;
}

export function spineInputVersion(input: SpineInput): SpineVersion {
  let version = input instanceof Uint8Array ? '' : input.skeleton?.spine ?? '';
  if (input instanceof Uint8Array) {
    const modern = readBinaryString(input, 8)?.text ?? '';
    const hash = readBinaryString(input, 0);
    if (/^4\.\d+(?:\.|$)/.test(modern)) version = modern;
    else if (hash) version = readBinaryString(input, hash.end)?.text ?? '';
    if (!version) throw new Error('无法识别 Spine .skel 文件的版本');
  }
  if (!version) return '4.2';
  const target = version.match(/^(3\.8|4\.[0-3])(?:\.|$)/)?.[1];
  if (target) return target as SpineVersion;
  if (!(input instanceof Uint8Array) && /^3\.[0-7](?:\.|$)/.test(version)) return '3.8';
  throw new Error(`不支持的 Spine 版本 ${version}，请选择 3.8、4.2 或 4.3 导出的资源`);
}

export function encodeSpineSource(input: SpineInput): string {
  if (!(input instanceof Uint8Array)) return JSON.stringify(input);
  const chunks: string[] = [];
  for (let offset = 0; offset < input.length; offset += 8192) {
    chunks.push(String.fromCharCode(...input.subarray(offset, offset + 8192)));
  }
  return btoa(chunks.join(''));
}

export function decodeSpineSource(source: SpineSource): SpineInput {
  return source.format === 'skel'
    ? Uint8Array.from(atob(source.data), (c) => c.charCodeAt(0))
    : JSON.parse(source.data) as SpineJson;
}

export function spineProjectionRevision(armature: DbArmatureData): string {
  const { bone, slot, skin, animation, ik, frameRate } = armature;
  const json = JSON.stringify([bone, slot, skin, animation, ik, frameRate], (key, value) => key === 'textureName' ? undefined : value);
  let hash = 2166136261;
  for (let i = 0; i < json.length; i++) hash = Math.imul(hash ^ json.charCodeAt(i), 16777619);
  return `${json.length}-${(hash >>> 0).toString(16)}`;
}

let lazyBaker: ((armature: DbArmatureData) => boolean) | null = null;
export function registerLazySpineBaker(fn: (armature: DbArmatureData) => boolean): void {
  lazyBaker = fn;
}

export function materializeSpineForDragonBones(doc: DbSkeletonData): void {
  if (!lazyBaker) return;
  for (const armature of doc.armature) {
    if (armature.spineSource && armature.spineSource.baked === false && !armature.spineSource.features.length) {
      lazyBaker(armature);
    }
  }
}

export function dragonBonesExportIssues(doc: DbSkeletonData): string[] {
  return doc.armature.flatMap((armature) => {
    const features = armature.spineSource?.features;
    return features?.length ? [`${armature.name}（${features.map((f) => SPINE_FEATURES[f] ?? SPINE_FEATURES.unknown).join('、')}）`] : [];
  });
}

export function assertDragonBonesExport(doc: DbSkeletonData): void {
  const issues = dragonBonesExportIssues(doc);
  if (issues.length) throw new Error(`DragonBones 无法保留 ${issues.join('；')}。请导出 Spine。`);
  for (const armature of doc.armature) assertCurrentSpineProjection(armature);
}

export function serializeDragonBonesExport(doc: DbSkeletonData): string {
  assertDragonBonesExport(doc);
  const exportDoc = { ...doc, armature: doc.armature.map((armature) => armature.spineSource?.baked === false ? structuredClone(armature) : armature) };
  materializeSpineForDragonBones(exportDoc);
  return JSON.stringify({ ...exportDoc, armature: exportDoc.armature.map(({ spineSource, ...armature }) => armature) });
}

export function assertCurrentSpineProjection(armature: DbArmatureData): void {
  const source = armature.spineSource;
  if (usesNativeSpine(source) && source.revision !== spineProjectionRevision(armature)) {
    throw new Error('检测到未同步到 Spine 源数据的编辑。请撤销这些操作，再导出当前 Spine 元件。');
  }
}
