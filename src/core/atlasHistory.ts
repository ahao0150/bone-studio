import type { TextureAtlas } from './parse/texture';
import type { Player } from './player';
import type { DbTextureAtlasData } from './types';

interface AtlasVersion {
  atlas: TextureAtlas;
  texture: DbTextureAtlasData;
  png: Promise<Blob | null>;
}

const histories = new WeakMap<Player, AtlasVersion[]>();

/** 首次提取前片时开始记录图集。已有快照对应当时的原始图集。 */
export function beginAtlasHistory(player: Player, atlas: TextureAtlas, texture: DbTextureAtlasData, png: Blob): void {
  if (!histories.has(player)) histories.set(player, [{ atlas, texture, png: Promise.resolve(png) }]);
  else recordAtlasVersion(player, atlas, texture, png);
}

export function recordAtlasVersion(player: Player, atlas: TextureAtlas, texture: DbTextureAtlasData, source: Blob | string): void {
  const versions = histories.get(player);
  if (!versions || versions.some((entry) => entry.atlas === atlas)) return;
  const png = typeof source === 'string'
    ? fetch(source).then((response) => response.ok ? response.blob() : null).catch(() => null)
    : Promise.resolve(source);
  versions.push({ atlas, texture, png });
}

export function atlasHistoryIndex(player: Player): number | undefined {
  const index = histories.get(player)?.findIndex((entry) => entry.atlas === player.atlas) ?? -1;
  return index > 0 ? index : undefined;
}

export function restoreAtlasVersion(player: Player, index: number | undefined): void {
  const version = histories.get(player)?.[index ?? 0];
  if (version) player.atlases[0] = version.atlas;
}

export function currentAtlasVersion(player: Player | null): AtlasVersion | undefined {
  if (!player) return undefined;
  return histories.get(player)?.find((entry) => entry.atlas === player.atlas);
}
