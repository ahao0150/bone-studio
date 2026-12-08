/**
 * 自研 Spine 运行时：解析 + 骨架状态 + 动画求值，实现 SpineRuntime 接口。
 * 不含任何官方运行时依赖；.skel 二进制暂不支持（提示导出 JSON）。
 */
import type { RuntimeAnimation, RuntimeData, RuntimeSkeleton, SpineRuntime } from '../spineRuntimeTypes';
import type { SpineInput, SpineVersion } from '../spineSource';
import { readSkeletonBinary } from './binary';
import { parseSpineJson, type ParseResult } from './parse';
import { NativeSkeleton } from './skeleton';

function detectVersion(data: RuntimeData): SpineVersion {
  const match = (data.version ?? '').match(/^(3\.8|4\.[0-3])/);
  return (match?.[1] ?? '4.2') as SpineVersion;
}

function collectPaths(data: RuntimeData): Set<string> {
  const paths = new Set<string>();
  for (const skin of data.skins) {
    for (const { attachment } of skin.getAttachments()) {
      const a = attachment as unknown as { __kind?: string; region?: { name: string }; path?: string };
      if (a.__kind !== 'RegionAttachment' && a.__kind !== 'MeshAttachment') continue;
      const name = a.region?.name ?? a.path;
      if (name) paths.add(name);
    }
  }
  return paths;
}

export class NativeSpineRuntime implements SpineRuntime {
  readonly version: SpineVersion;
  readonly data: RuntimeData;
  readonly paths: Set<string>;
  private readonly parsed: ParseResult;

  constructor(parsed: ParseResult) {
    this.parsed = parsed;
    this.data = parsed;
    this.version = detectVersion(parsed);
    this.paths = collectPaths(parsed);
  }

  is(value: object, className: string): boolean {
    return (value as { __kind?: string })?.__kind === className;
  }

  create(): RuntimeSkeleton {
    return new NativeSkeleton(this.data);
  }

  apply(
    skeleton: RuntimeSkeleton, animation: RuntimeAnimation | null, time: number,
    previous: number, _physics?: 'reset' | 'update' | 'pose', beforeWorld?: (skeleton: NativeSkeleton) => void,
  ): void {
    const native = skeleton as unknown as NativeSkeleton;
    const delta = previous >= 0
      ? Math.min(Math.max(0, time - previous), 1)
      : Math.min(Math.max(0, time), 1);
    native.setToSetupPose();
    if (animation) native.setAnimation(animation, time);
    beforeWorld?.(native);
    native.updateWorldTransform(delta);
  }
}

/** 从 JSON 或 .skel 构建自研运行时。 */
export function readNativeSpineRuntime(input: SpineInput): NativeSpineRuntime {
  if (input instanceof Uint8Array) {
    // .skel：先解码成 Spine JSON 结构，再走同一套解析
    return new NativeSpineRuntime(parseSpineJson(readSkeletonBinary(input)));
  }
  return new NativeSpineRuntime(parseSpineJson(input));
}
