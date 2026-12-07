import { Texture } from 'pixi.js';
import type { Player } from '../../core/player';
import type { BoneTransformValues } from '../../core/editing';
import type { GroupTargetSnapshot, GroupTransformPatch } from '../../core/multiTransform';
import type { Mat2D } from '../../core/runtime/math';
import type { ToolId } from '../chrome';

export const WEIGHT_PIE_PX = 9;
export const WEIGHT_PIE_HIT = 16;
export const MIN_SCALE = 0.03;
export const MAX_SCALE = 24;
export const RULER_STEP_X = 56;
export const RULER_STEP_Y = 40;

export interface StageStats {
  items: number;
  fps: number;
  ms: number;
}

export interface StageViewProps {
  player: Player | null;
  atlasUrl: string | null;
  /** 图集像素已预乘 alpha（Spine `pma: true`）：纹理上传时不再预乘一次 */
  pma?: boolean;
  showBones: boolean;
  onion?: boolean;
  onionPrev?: boolean;
  onionNext?: boolean;
  onionBefore?: number;
  onionAfter?: number;
  background: string;
  hiddenSlots: Set<string>;
  lockedBones?: Set<string>;
  hideImages?: boolean;
  showFrameBorder?: boolean;
  disableBonePick?: boolean;
  disableSlotPick?: boolean;
  onSelectSlot?: (name: string) => void;
  boneColor?: string;
  imageSmooth?: boolean;
  transformSpace?: 'world' | 'parent' | 'local';
  guides?: Array<{ axis: 'x' | 'y'; value: number }>;
  onGuidesChange?: (guides: Array<{ axis: 'x' | 'y'; value: number }>) => void;
  showGuides?: boolean;
  selectedBone: string | null;
  onSelectBone: (name: string | null) => void;
  scale: number;
  onScaleChange: (scale: number) => void;
  fitToken: number;
  tool: ToolId;
  version?: number;
  onBeginEdit?: (bone?: string) => void;
  onEditBone?: (name: string, patch: Partial<BoneTransformValues>) => void;
  onEditSlot?: (name: string, patch: Partial<BoneTransformValues>) => void;
  onPaintWeight?: (slot: string, vertex: number) => void;
  weightVertex?: number | null;
  onClearWeightVertex?: () => void;
  onCreateBone?: (from: { x: number; y: number }, to: { x: number; y: number }) => void;
  onMeshVertexMove?: (slot: string, vertex: number, x: number, y: number) => void;
  onMeshVertexRemove?: (slot: string, vertex: number) => void;
  onMeshEdgeAdd?: (slot: string, a: number, b: number, t: number) => void;
  onMeshVertexInsertInside?: (slot: string, x: number, y: number) => void;
  ffdMode?: boolean;
  onFfdModeChange?: (value: boolean) => void;
  onFfdVertexMove?: (slot: string, vertex: number, dx: number, dy: number) => void;
  onMeshLineToggle?: (slot: string, a: number, b: number) => void;
  onOutlineComplete?: (points: Array<{ x: number; y: number }>) => void;
  meshEditSlot?: string | null;
  selectedMeshVertices?: Set<number>;
  onSelectMeshVertices?: (next: Set<number>) => void;
  selectedSlot?: string | null;
  bboxMode?: 'add' | 'delete' | null;
  weightBonePick?: boolean;
  onAddWeightBone?: (bone: string) => void;
  ikTargetPick?: boolean;
  onPickIkTarget?: (bone: string) => void;
  onBBoxAddEdge?: (a: number, b: number) => void;
  onBBoxDeletePoint?: (index: number) => void;
  selectedBones?: Set<string>;
  anatomyMode?: boolean;
  hiddenBones?: Set<string>;
  lockedSlots?: Set<string>;
  selectedSlots?: Set<string>;
  onToggleBone?: (name: string) => void;
  onToggleSlot?: (name: string) => void;
  onSelectBonesRect?: (names: string[]) => void;
  onSelectRect?: (result: { bones: string[]; slots: string[]; additive?: boolean }) => void;
  onEditGroup?: (patch: GroupTransformPatch) => void;
  readonlyMode?: boolean;
  onStageContextMenu?: (info: { x: number; y: number; bone: string | null; slot: string | null }) => void;
  onRegionDrop?: (name: string, world: { x: number; y: number }) => void;
  onImageFileDrop?: (files: File[], world: { x: number; y: number }) => void;
  sheetDrag?: boolean;
  sheetSlot?: string | null;
  onSheetDrag?: (dx: number, dy: number) => void;
  onFocusArea?: (area: 'stage' | 'timeline') => void;
  onStats?: (stats: StageStats) => void;
  externalHover?: { kind: 'bone' | 'slot'; name: string } | null;
  /** GPU 后端偏好（偏好设置 → 渲染） */
  rendererPreference?: 'auto' | 'webgl' | 'webgpu';
  /** 高性能渲染（关抗锯齿 / 限制像素比 / 高功耗 GPU 优先） */
  highPerformance?: boolean;
}

export type StageDragMode =
  | 'pan' | 'bone' | 'slot' | 'group' | 'pick' | 'ikTarget' | 'outlinePick'
  | 'create' | 'meshVertex' | 'meshConnect' | 'meshMarquee' | 'outlineVertex'
  | 'guide' | 'marquee' | 'sheet';

export type StageGizmoKind =
  | 'move' | 'move-x' | 'move-y' | 'rotate' | 'scale' | 'scale-free' | 'scale-x' | 'scale-y';

export interface StageDragState {
  mode: StageDragMode;
  guide?: number;
  guideAxis?: 'x' | 'y';
  bone?: string;
  slot?: string;
  gizmo?: StageGizmoKind;
  button?: number;
  originClientX?: number;
  originClientY?: number;
  originScreenX?: number;
  originScreenY?: number;
  canMarquee?: boolean;
  groupTransform?: {
    gizmo: StageGizmoKind;
    pivotWorld: { x: number; y: number };
    snapshot: GroupTargetSnapshot;
    originScreenX: number;
    originScreenY: number;
    startClientX: number;
    startClientY: number;
    startAngle: number;
    startDistance: number;
    startAxis: number;
    startAxisY: number;
  };
  startAngle?: number;
  startDistance?: number;
  startAxis?: number;
  startAxisY?: number;
  startValues?: BoneTransformValues;
  centerLocal?: { x: number; y: number };
  lastX: number;
  lastY: number;
  moved: boolean;
  from?: { x: number; y: number };
  connectFrom?: { slot: string; vertex: number };
  marqueeOrigin?: { x: number; y: number };
  mesh?: {
    slot: string;
    vertex: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    inv: [number, number, number, number] | null;
    group?: Array<{ vertex: number; originX: number; originY: number; inv: [number, number, number, number] | null }>;
  };
}

export interface StageStateSnapshot {
  player: Player | null;
  showBones: boolean;
  scale: number;
  tool: ToolId;
  selectedBone: string | null;
  hiddenSlots: Set<string>;
  lockedBones?: Set<string>;
  hideImages?: boolean;
  disableBonePick?: boolean;
  disableSlotPick?: boolean;
  onSelectSlot?: (name: string) => void;
  onion?: boolean;
  onionPrev?: boolean;
  onionNext?: boolean;
  onionBefore?: number;
  onionAfter?: number;
  onSelectBone: (name: string | null) => void;
  onEditBone?: (name: string, patch: Partial<BoneTransformValues>) => void;
  onEditSlot?: (name: string, patch: Partial<BoneTransformValues>) => void;
  anatomyMode: boolean;
  onBeginEdit?: (bone?: string) => void;
  onStats?: (stats: StageStats) => void;
  onCreateBone?: (from: { x: number; y: number }, to: { x: number; y: number }) => void;
  onMeshVertexMove?: (slot: string, vertex: number, x: number, y: number) => void;
  onMeshVertexRemove?: (slot: string, vertex: number) => void;
  onMeshEdgeAdd?: (slot: string, a: number, b: number, t: number) => void;
  onMeshVertexInsertInside?: (slot: string, x: number, y: number) => void;
  onMeshLineToggle?: (slot: string, a: number, b: number) => void;
  onOutlineComplete?: (points: Array<{ x: number; y: number }>) => void;
  meshEditSlot: string | null;
  onSelectMeshVertices?: (next: Set<number>) => void;
  selectedSlot?: string | null;
  selectedSlots?: Set<string>;
  bboxMode?: 'add' | 'delete' | null;
  weightBonePick: boolean;
  onAddWeightBone?: (bone: string) => void;
  onClearWeightVertex?: () => void;
  ikTargetPick: boolean;
  onPickIkTarget?: (bone: string) => void;
  onBBoxAddEdge?: (a: number, b: number) => void;
  onBBoxDeletePoint?: (index: number) => void;
  selectedBones?: Set<string>;
  onToggleBone?: (name: string) => void;
  onToggleSlot?: (name: string) => void;
  onSelectBonesRect?: (names: string[]) => void;
  onSelectRect?: (result: { bones: string[]; slots: string[]; additive?: boolean }) => void;
  onEditGroup?: (patch: GroupTransformPatch) => void;
  readonlyMode?: boolean;
  ffdMode?: boolean;
  onFfdModeChange?: (value: boolean) => void;
  onFfdVertexMove?: (slot: string, vertex: number, dx: number, dy: number) => void;
  guides?: Array<{ axis: 'x' | 'y'; value: number }>;
  onGuidesChange?: (guides: Array<{ axis: 'x' | 'y'; value: number }>) => void;
  showGuides?: boolean;
  transformSpace?: 'world' | 'parent' | 'local';
  version?: number;
  sheetDrag: boolean;
  sheetSlot: string | null;
  onSheetDrag?: (dx: number, dy: number) => void;
  showFrameBorder: boolean;
}

export function longestOutlineEdge(
  edges: Array<[number, number, number, number]> | undefined,
): [number, number, number, number] | null {
  let best: [number, number, number, number] | null = null;
  let bestLen = -1;
  for (const e of edges ?? []) {
    const len = (e[2] - e[0]) * (e[2] - e[0]) + (e[3] - e[1]) * (e[3] - e[1]);
    if (len > bestLen) { bestLen = len; best = e; }
  }
  return best;
}

export async function loadTexture(url: string, premultiplied = false): Promise<Texture | null> {
  try {
    const image = new Image();
    image.decoding = 'async';
    image.src = url;
    await image.decode();
    // PMA 图集的像素已预乘过 alpha，上传时不能再预乘一次，否则半透明边缘会变暗
    const texture = Texture.from(image);
    if (premultiplied) (texture.source as { alphaMode?: string }).alphaMode = 'premultiplied-alpha';
    return texture;
  } catch {
    return null;
  }
}

export function applyLinear(m: Mat2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
}

export function invertLinear(j: [number, number, number, number]): [number, number, number, number] | null {
  const [a, b, c, d] = j;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return null;
  return [d / det, -b / det, -c / det, a / det];
}
