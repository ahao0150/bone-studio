import type { DbArmatureData, DbSkeletonData, DbTextureAtlasData } from '../types';
import { ensureSpineAnimationsBaked } from '../import/spineConvert';
import { assertCurrentSpineProjection, decodeSpineSource, spineProjectionRevision, type SpineVersion } from '../import/spineSource';
import { serializeSpineAtlas } from './atlas';
import { exportSpine4, serializeSpine4Atlas, type Spine4Options } from './spine4';

type Key = Record<string, unknown> & { time?: number; curve?: number[] | 'stepped' };
type Timelines = Record<string, Record<string, Key[]>>;
type ExportOptions = Omit<Spine4Options, 'version' | 'versionString'> & { armature?: string; version?: SpineVersion };

export type SpineAssetExport = { version: SpineVersion; atlas: string; original: boolean } & (
  { extension: 'json'; json: Record<string, unknown> } | { extension: 'skel'; bytes: Uint8Array }
);

function legacyCurve(keys: Key[], values: (key: Key) => number[], progress = false): void {
  keys.forEach((key, i) => {
    const next = keys[i + 1];
    if (!Array.isArray(key.curve) || !next) return;
    const segment = key.curve;
    const [x1, , x2] = segment;
    const t = key.time ?? 0;
    const span = (next.time ?? 0) - t;
    const from = values(key), to = values(next);
    const channel = from.findIndex((value, j) => Math.abs(to[j] - value) > 1e-7);
    const k = Math.max(channel, 0);
    const delta = to[k] - from[k];
    const normalized = progress ? [segment[1], segment[3]]
      : channel === -1 || !delta ? [0, 1] : [(segment[k * 4 + 1] - from[k]) / delta, (segment[k * 4 + 3] - from[k]) / delta];
    Object.assign(key, { curve: span ? (x1 - t) / span : 0, c2: normalized[0], c3: span ? (x2 - t) / span : 1, c4: normalized[1] });
  });
}

function toSpine38(json: Record<string, unknown>): void {
  for (const bone of json.bones as Array<Record<string, unknown>>) {
    if (bone.inherit !== undefined) bone.transform = bone.inherit;
    delete bone.inherit;
  }
  const animations = json.animations as Record<string, Record<string, unknown>>;
  for (const animation of Object.values(animations)) {
    for (const tracks of Object.values(animation.bones as Timelines | undefined ?? {})) {
      if (tracks.rotate) {
        legacyCurve(tracks.rotate, (key) => [Number(key.value ?? 0)]);
        for (const key of tracks.rotate) { key.angle = key.value; delete key.value; }
      }
      for (const type of ['translate', 'scale']) if (tracks[type]) {
        legacyCurve(tracks[type], (key) => [Number(key.x), Number(key.y)]);
      }
      if (tracks.sheary) {
        legacyCurve(tracks.sheary, (key) => [Number(key.value)]);
        tracks.shear = tracks.sheary;
        for (const key of tracks.shear) { key.y = key.value; delete key.value; }
        delete tracks.sheary;
      }
    }
    for (const tracks of Object.values(animation.slots as Timelines | undefined ?? {})) if (tracks.rgba) {
      tracks.color = tracks.rgba;
      legacyCurve(tracks.color, (key) => String(key.color).match(/../g)!.map((channel) => parseInt(channel, 16) / 255));
      delete tracks.rgba;
    }
    for (const keys of Object.values(animation.ik as Record<string, Key[]> | undefined ?? {})) legacyCurve(keys, (key) => [Number(key.mix)]);
    const attachments = animation.attachments as Record<string, Record<string, Timelines>> | undefined;
    if (attachments) {
      animation.deform = Object.fromEntries(Object.entries(attachments).map(([skin, slots]) => [skin,
        Object.fromEntries(Object.entries(slots).map(([slot, entries]) => [slot, Object.fromEntries(
          Object.entries(entries).map(([name, tracks]) => {
            legacyCurve(tracks.deform, () => [], true);
            return [name, tracks.deform];
          }),
        )])),
      ]));
      delete animation.attachments;
    }
  }
}

function atlasForVersion(texture: DbTextureAtlasData, version: SpineVersion): string {
  const hasRotated = texture.SubTexture.some((r) => Boolean(r.rotate));
  if (version !== '3.8') {
    if (!hasRotated) return serializeSpine4Atlas(texture);
    const lines = [texture.imagePath, `size:${texture.width ?? 0},${texture.height ?? 0}`, 'filter:Linear,Linear'];
    for (const r of texture.SubTexture) {
      lines.push(r.name);
      lines.push(`bounds:${r.x},${r.y},${r.width},${r.height}`);
      if (r.rotate) lines.push(`rotate:${r.rotate}`);
    }
    return `${lines.join('\n')}\n`;
  }
  if (!hasRotated) {
    return serializeSpineAtlas({
      width: texture.width ?? 0, height: texture.height ?? 0,
      placements: texture.SubTexture.map((region) => ({
        ...region, frameX: -(region.frameX ?? 0),
        frameY: (region.frameHeight ?? region.height) - region.height + (region.frameY ?? 0),
      })),
    }, texture.imagePath);
  }
  const lines = ['', texture.imagePath, `size: ${texture.width ?? 0},${texture.height ?? 0}`, 'format: RGBA8888', 'filter: Linear,Linear', 'repeat: none'];
  for (const r of texture.SubTexture) {
    lines.push(r.name);
    lines.push(`  rotate: ${r.rotate === 90 ? 'true' : (r.rotate ? String(r.rotate) : 'false')}`);
    lines.push(`  xy: ${r.x}, ${r.y}`);
    lines.push(`  size: ${r.width}, ${r.height}`);
    lines.push(`  orig: ${r.frameWidth ?? r.width}, ${r.frameHeight ?? r.height}`);
    lines.push(`  offset: 0, 0`);
    lines.push('  index: -1');
  }
  return `${lines.join('\n')}\n`;
}

function originalAtlas(armature: DbArmatureData, texture: DbTextureAtlasData, version: SpineVersion): string {
  const regions = new Map(texture.SubTexture.map((region) => [region.name, region]));
  const subtextures = armature.spineSource!.regions.map(({ path, alias }) => {
    const region = regions.get(alias ?? path);
    if (!region) throw new Error(`找不到 Spine 图集切片 ${path}`);
    return { ...region, name: path };
  });
  return atlasForVersion({ ...texture, SubTexture: subtextures }, version);
}

export function exportSpineAsset(doc: DbSkeletonData, options: ExportOptions = {}): SpineAssetExport {
  const armature = doc.armature.find((a) => a.name === options.armature) ?? doc.armature[0];
  if (!armature) throw new Error('工程没有可导出的元件');
  const source = armature.spineSource;
  assertCurrentSpineProjection(armature);
  const version = options.version ?? source?.version ?? '4.2';
  const unchanged = source && source.revision === spineProjectionRevision(armature);
  if (source && unchanged && version === source.version) {
    const input = decodeSpineSource(source);
    const atlas = options.texture ? originalAtlas(armature, options.texture, version) : '';
    return input instanceof Uint8Array
      ? { version, atlas, original: !source.edited, extension: 'skel', bytes: input }
      : { version, atlas, original: !source.edited, extension: 'json', json: input as Record<string, unknown> };
  }
  if (source?.features.length) throw new Error(`此元件的 Spine 专有数据需要以源版本 ${source.version} 导出，且需保留导入时的骨架数据。`);
  if (version === '4.0') throw new Error('Spine 4.0 仅支持按源文件导出，请选择 4.1 或 4.2');
  const exportArmature = source?.baked === false ? structuredClone(armature) : armature;
  if (exportArmature !== armature) ensureSpineAnimationsBaked(exportArmature);
  const patches = { '3.8': '3.8.99', '4.3': '4.3.13' } as const;
  const result = exportSpine4({ ...doc, armature: [exportArmature] }, {
    ...options, armature: armature.name, version: version === '4.1' ? '4.1' : '4.2',
    versionString: version === '3.8' || version === '4.3' ? patches[version] : undefined,
  });
  if (version === '3.8') toSpine38(result.json);
  if (version === '4.3' && Array.isArray(result.json.ik)) {
    result.json.constraints = result.json.ik.map(({ order, ...ik }) => ({ type: 'ik', ...ik }));
    delete result.json.ik;
  }
  return { ...result, version, atlas: options.texture ? atlasForVersion(options.texture, version) : '', original: false, extension: 'json' };
}
