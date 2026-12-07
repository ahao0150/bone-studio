import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { beginAtlasHistory, currentAtlasVersion, recordAtlasVersion } from '../../core/atlasHistory';
import { suggestBootMouths } from '../../core/bootOcclusion';
import { addFrontPanelSlot, frontPanelTexture, renderFrontPanelAtlas, suggestPanelEdge } from '../../core/frontPanel';
import { extractSpineRegion } from '../../core/import/spineAtlasImage';
import { parseTextureAtlas, type TextureRegion } from '../../core/parse/texture';
import { cropRaster, type RasterImage } from '../../core/raster';
import { assertWritable } from '../../core/readonlyGuard';
import type { Player } from '../../core/player';
import type { ImageRenderItem } from '../../core/runtime/skeleton';
import type { DbDisplayData, DbTextureAtlasData } from '../../core/types';
import { decodeImageFileInBrowser, encodePngInBrowser } from '../pngBrowser';

function findSource(player: Player, name: string) {
  const atlas = player.atlas;
  const skin = player.skeleton.currentSkin();
  const index = player.skeleton.slots.find((slot) => slot.name === name)?.displayIndex ?? -1;
  const display = player.skeleton.skinSlots.get(name)?.display[index];
  if (!display || !skin || !atlas || (display.type != null && display.type !== 'image' && display.type !== 0)) return null;
  const region = atlas.byName.get(display.path || display.name || '');
  if (!region || region.width <= 0 || region.height <= 0) return null;
  return { atlas, skin, display, region, armature: player.skeleton.armature };
}

interface Params {
  player: Player | null;
  playerRef: MutableRefObject<Player | null>;
  editModeRef: MutableRefObject<'armature' | 'animation'>;
  atlasUrl: string | null;
  textureData: DbTextureAtlasData | null;
  hiddenSlots: Set<string>;
  replaceActiveAtlasUrl: (url: string, texture: DbTextureAtlasData) => void;
  pushHistory: () => void;
  setSelectedSlot: Dispatch<SetStateAction<string | null>>;
  setSelectedSlots: Dispatch<SetStateAction<Set<string>>>;
  setSelectedBone: Dispatch<SetStateAction<string | null>>;
  setSelectedBones: Dispatch<SetStateAction<Set<string>>>;
  setModelVersion: Dispatch<SetStateAction<number>>;
  refresh: () => void;
  flash: (message: string) => void;
  onError: (message: string) => void;
}

function intersects(first: Float32Array, second: Float32Array): boolean {
  return [0, 1].every((offset) => {
    const left = [...first].filter((_, i) => i % 2 === offset);
    const right = [...second].filter((_, i) => i % 2 === offset);
    return Math.min(...left) < Math.max(...right) && Math.min(...right) < Math.max(...left);
  });
}

export function useFrontPanel(params: Params) {
  const { player, playerRef, editModeRef, atlasUrl, textureData, replaceActiveAtlasUrl, onError } = params;
  const [target, setTarget] = useState<{ player: Player; name: string } | null>(null);
  const [session, setSession] = useState<Awaited<ReturnType<typeof loadFrontPanel>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const committing = useRef(false);
  const activeAtlas = player?.atlas;
  useEffect(() => {
    const version = currentAtlasVersion(player);
    if (!version || version.texture === textureData) return;
    let cancelled = false;
    void version.png.then((blob) => {
      if (!cancelled && blob && playerRef.current === player && player?.atlas === version.atlas) {
        replaceActiveAtlasUrl(URL.createObjectURL(blob), version.texture);
      }
    });
    return () => { cancelled = true; };
  }, [activeAtlas, player, playerRef, replaceActiveAtlasUrl, textureData]);

  useEffect(() => {
    if (!target || target.player !== player || !atlasUrl || !textureData) return;
    let cancelled = false;
    void loadFrontPanel(target.player, target.name, atlasUrl, textureData, params.hiddenSlots)
      .then((loaded) => { if (!cancelled) setSession(loaded); })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { cancelled = true; };
  }, [atlasUrl, player, target, textureData, params.hiddenSlots]);

  function close() {
    if (committing.current) return;
    setTarget(null);
    setSession(null);
    setError(null);
  }

  function open(name: string) {
    const current = playerRef.current;
    if (!current || editModeRef.current !== 'armature' || !assertWritable('extractFrontPanel')) return;
    const front = current.skeleton.armature.slot.find((slot) => slot.name === name)?.frontPanel;
    const source = front?.bootTarget ? front.sourceSlot : name;
    if (!atlasUrl || !textureData || !findSource(current, source)) {
      onError('提取前片需要有贴图的普通图片插槽');
      return;
    }
    setSession(null);
    setError(null);
    setTarget({ player: current, name: source });
  }

  async function confirm(masked: RasterImage, above: string, boot?: { plan: BootCutPlan; image: RasterImage }) {
    const current = playerRef.current;
    if (!target || !session || !current || current !== target.player || committing.current) return;
    committing.current = true;
    setBusy(true);
    setError(null);
    try {
      const texture = boot?.plan.texture ?? session.texture;
      const pieces = [{ region: session.region, image: masked }];
      if (boot) pieces.push({ region: boot.plan.region, image: boot.image });
      const png = await encodePngInBrowser(renderFrontPanelAtlas(session.page, texture, pieces));
      const source = findSource(current, target.name);
      if (current !== playerRef.current || editModeRef.current !== 'armature' || !assertWritable('extractFrontPanel')
        || !source || source.armature !== session.source.armature || source.skin !== session.source.skin
        || source.display !== session.source.display || source.atlas !== session.source.atlas) {
        throw new Error('源插槽已变化，请重新打开前片编辑器');
      }
      const leg = boot && findSource(current, above);
      if (boot && (!leg || leg.display !== boot.plan.target.display || leg.skin !== source.skin
        || source.armature.slot.find((slot) => slot.name === above)?.parent !== source.armature.slot.find((slot) => slot.name === target.name)?.parent)) {
        throw new Error('腿部插槽已变化，请重新打开靴口遮挡');
      }
      const atlas = parseTextureAtlas(texture);
      beginAtlasHistory(current, source.atlas, session.baseTexture, session.basePng);
      params.pushHistory();
      const previous = boot && findBootFront(source, target.name, above);
      let name: string;
      if (previous) {
        name = previous.name;
        previous.display[0] = { ...structuredClone(source.display), name: session.region.name, path: session.region.name };
      } else {
        name = addFrontPanelSlot(current, source.skin, target.name, source.display, session.region.name, above || null);
      }
      if (boot && leg) {
        const link = source.armature.slot.find((slot) => slot.name === name)?.frontPanel;
        if (link) {
          link.bootTarget = above;
          link.sourceRegion = source.display.path ?? source.display.name;
        }
        leg.display.path = boot.plan.region.name;
        leg.display.bootClip = { sourceRegion: boot.plan.target.original.name };
      }
      recordAtlasVersion(current, atlas, texture, png);
      current.atlases[0] = atlas;
      replaceActiveAtlasUrl(URL.createObjectURL(png), texture);
      current.rebuildSkeleton();
      params.setSelectedBone(null);
      params.setSelectedBones(new Set());
      params.setSelectedSlot(name);
      params.setSelectedSlots(new Set([name]));
      params.setModelVersion((version) => version + 1);
      params.refresh();
      params.flash(boot ? '已创建靴口前片并应用止溢裁剪' : '已创建前片插槽');
      setTarget(null);
      setSession(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      committing.current = false;
      setBusy(false);
    }
  }
  return { name: target?.player === player ? target?.name ?? null : null, session, busy, error, open, close, confirm };
}

function readPanelRaster(page: RasterImage, region: TextureRegion): RasterImage {
  return region.rotate
    ? extractSpineRegion(page, { ...region, frameWidth: region.width, frameHeight: region.height })
    : cropRaster(page, region.x, region.y, region.width, region.height);
}

function freePanelName(texture: DbTextureAtlasData, stem: string): string {
  const used = new Set(texture.SubTexture.map(({ name }) => name));
  let name = stem;
  for (let index = 2; used.has(name); index++) name = stem + '_' + index;
  return name;
}

function findBootFront(source: NonNullable<ReturnType<typeof findSource>>, boot: string, leg: string) {
  const link = source.armature.slot.find((slot) => slot.frontPanel?.sourceSlot === boot && slot.frontPanel.bootTarget === leg);
  const entry = link && source.skin.slot.find((slot) => slot.name === link.name);
  return entry?.display.length === 1 ? entry : null;
}

interface BootCutTarget {
  item: ImageRenderItem;
  display: DbDisplayData;
  original: TextureRegion;
}

interface BootCutPlan {
  target: BootCutTarget;
  image: RasterImage;
  region: TextureRegion;
  texture: DbTextureAtlasData;
  replaceSlot?: string;
}

export function planBootCut(session: NonNullable<FrontPanelActions['session']>, slot: string): BootCutPlan | null {
  const target = session.bootTargets.find(({ item }) => item.slot === slot);
  if (!target) return null;
  const { width, height } = session.texture;
  const name = freePanelName(session.texture, target.original.name + '_boot_clip');
  const texture = frontPanelTexture({ width: width!, height: height! }, session.texture, target.original, name);
  return { target, image: readPanelRaster(session.page, target.original), texture, region: parseTextureAtlas(texture).byName.get(name)!,
    replaceSlot: findBootFront(session.source, session.art.slot, slot)?.name };
}

async function loadFrontPanel(player: Player, name: string, atlasUrl: string, baseTexture: DbTextureAtlasData, hidden: Set<string>) {
  const source = findSource(player, name);
  const items = player.renderItems().filter((item) => item.slot === name || !hidden.has(item.slot));
  const art = items.find((item) => item.slot === name && item.kind === 'image');
  if (!source || !art || art.kind !== 'image') throw new Error('当前插槽没有可裁剪的图片');
  const response = await fetch(atlasUrl);
  if (!response.ok) throw new Error('无法读取原始图集');
  const basePng = await response.blob();
  const page = await decodeImageFileInBrowser(basePng);
  const { region } = source;
  const image = readPanelRaster(page, region);
  const slots = source.armature.slot.map((slot) => slot.name);
  const targets = slots.filter((slot) => slot !== name);
  const overlaps = items.filter((item) => item.slot !== name && intersects(art.positions, item.positions));
  const limbs = overlaps.filter((item) => /leg|foot|thigh|calf|shin|腿|脚|足/i.test(item.slot + ' ' + item.region.name));
  const above = limbs.at(-1)?.slot ?? overlaps[0]?.slot ?? slots[slots.indexOf(name) + 1] ?? '';
  const sourceParent = source.armature.slot.find((slot) => slot.name === name)?.parent;
  const bootTargets: BootCutTarget[] = overlaps.flatMap((item) => {
    const slot = source.armature.slot.find((entry) => entry.name === item.slot);
    if (item.kind !== 'image' || !sourceParent || slot?.parent !== sourceParent
      || slot.frontPanel || /前片(?:_\d+|_x)?$/u.test(slot.name)) return [];
    const target = findSource(player, item.slot);
    if (!target) return [];
    const original = source.atlas.byName.get(target.display.bootClip?.sourceRegion ?? item.region.name);
    if (!original || original.width !== item.region.width || original.height !== item.region.height) return [];
    return [{ item, display: target.display, original }];
  });
  const previousBootTarget = source.armature.slot.find((slot) => slot.frontPanel?.sourceSlot === name
    && bootTargets.some(({ item }) => item.slot === slot.frontPanel?.bootTarget))?.frontPanel?.bootTarget;
  const frontName = freePanelName(baseTexture, region.name + '_front');
  const texture = frontPanelTexture(page, baseTexture, region, frontName);
  return {
    page, image, source, art, items, targets, above, basePng, baseTexture, texture, bootTargets, previousBootTarget,
    mouths: bootTargets.length ? suggestBootMouths(image) : [],
    edge: suggestPanelEdge(image), region: parseTextureAtlas(texture).byName.get(frontName)!,
  };
}

export type FrontPanelActions = ReturnType<typeof useFrontPanel>;
